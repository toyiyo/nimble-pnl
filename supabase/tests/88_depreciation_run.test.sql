-- Tests for the monthly depreciation run.
-- Criteria: docs/accounting/packages/08-loan-assets.md. Invented data only.
BEGIN;
SELECT plan(48);
SET LOCAL role TO postgres;
INSERT INTO auth.users (id, email) VALUES
  ('88000000-0000-0000-0000-000000000001', 'loan-owner@example.com'),
  ('88000000-0000-0000-0000-000000000002', 'loan-outsider@example.com'),
  ('88000000-0000-0000-0000-000000000003', 'loan-staff@example.com');
INSERT INTO restaurants (id, name, timezone) VALUES
  ('88000000-0000-0000-0000-0000000000a1', 'Loan Test A', 'UTC'),
  ('88000000-0000-0000-0000-0000000000b1', 'Loan Test B', 'UTC');
INSERT INTO user_restaurants (user_id, restaurant_id, role) VALUES
  ('88000000-0000-0000-0000-000000000001', '88000000-0000-0000-0000-0000000000a1', 'owner'),
  ('88000000-0000-0000-0000-000000000002', '88000000-0000-0000-0000-0000000000b1', 'owner'),
  ('88000000-0000-0000-0000-000000000003', '88000000-0000-0000-0000-0000000000a1', 'staff')
ON CONFLICT (user_id, restaurant_id) DO UPDATE SET role = EXCLUDED.role;
INSERT INTO chart_of_accounts (id, restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance, parent_account_id)
SELECT ('88000000-0000-0000-0000-00000000' || c.code)::uuid, '88000000-0000-0000-0000-0000000000a1', c.code, c.name,
       c.t::account_type_enum, c.s::account_subtype_enum, c.n,
       CASE WHEN c.p IS NOT NULL THEN ('88000000-0000-0000-0000-00000000' || c.p)::uuid END
FROM (VALUES
  ('1000', 'Cash', 'asset', 'cash', 'debit', NULL),
  ('1530', 'Test Equipment', 'asset', 'fixed_assets', 'debit', NULL),
  ('1531', 'Test Accumulated Depreciation', 'asset', 'accumulated_depreciation', 'credit', '1530'),
  ('1540', 'Test Buildout', 'asset', 'fixed_assets', 'debit', NULL),
  ('1600', 'Test Escrow', 'asset', 'other_assets', 'debit', NULL),
  ('1700', 'Test Startup Costs', 'asset', 'other_assets', 'debit', NULL),
  ('1701', 'Test Accumulated Amortization', 'asset', 'accumulated_depreciation', 'credit', '1700'),
  ('2500', 'Test Loan', 'liability', 'loan', 'credit', NULL),
  ('2650', 'Test Landlord Allowance', 'liability', 'deferred_revenue', 'credit', NULL),
  ('6020', 'Test Rent', 'expense', 'rent', 'debit', NULL),
  ('6050', 'Test Fees', 'expense', 'other_expenses', 'debit', NULL),
  ('6100', 'Test Depreciation', 'expense', 'depreciation', 'debit', NULL),
  ('6110', 'Test Amortization', 'expense', 'other_expenses', 'debit', NULL),
  ('9000', 'Test Interest', 'expense', 'other_expenses', 'debit', NULL)
) AS c(code, name, t, s, n, p);
INSERT INTO chart_of_accounts (id, restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance) VALUES
  ('88000000-0000-0000-0000-0000000b2500', '88000000-0000-0000-0000-0000000000b1', '2500', 'Other Loan', 'liability', 'loan', 'credit');
INSERT INTO connected_banks (id, restaurant_id, stripe_financial_account_id, institution_name) VALUES
  ('88000000-0000-0000-0000-0000000000c1', '88000000-0000-0000-0000-0000000000a1', 'fa_loan_1', 'Test Bank');

-- a(code): the account. bal(code): debits less credits. login(n): sign in.
CREATE FUNCTION pg_temp.a(code text) RETURNS uuid LANGUAGE sql AS $$ SELECT ('88000000-0000-0000-0000-00000000' || code)::uuid $$;
CREATE FUNCTION pg_temp.bal(code text) RETURNS numeric LANGUAGE sql AS $$
  SELECT COALESCE(sum(debit_amount - credit_amount), 0) FROM journal_entry_lines WHERE account_id = pg_temp.a(code) $$;
CREATE FUNCTION pg_temp.login(n int) RETURNS text LANGUAGE sql AS $$
  SELECT set_config('request.jwt.claims', CASE WHEN n = 0 THEN '{"role":"anon"}'
    ELSE format('{"sub":"88000000-0000-0000-0000-00000000000%s","role":"authenticated"}', n) END, true) $$;
CREATE FUNCTION pg_temp.bank(id text, d date, amt numeric, descr text) RETURNS void LANGUAGE sql AS $$
  INSERT INTO bank_transactions (id, restaurant_id, connected_bank_id, stripe_transaction_id, transaction_date, description, amount)
  VALUES (id::uuid, '88000000-0000-0000-0000-0000000000a1', '88000000-0000-0000-0000-0000000000c1', 'tx_' || id,
          d + time '12:00', descr, amt) $$;
SELECT pg_temp.login(1);

INSERT INTO assets (id, restaurant_id, name, category, purchase_date, unit_cost, quantity, purchase_cost, salvage_value, useful_life_months,
  asset_account_id, accumulated_depreciation_account_id, depreciation_expense_account_id) VALUES
  ('88000000-0000-0000-0000-000000000201', '88000000-0000-0000-0000-0000000000a1', 'Oven', 'Kitchen Equipment', '2026-01-15', 110, 1, 110, 10, 3, pg_temp.a('1530'), pg_temp.a('1531'), pg_temp.a('6100')),
  ('88000000-0000-0000-0000-000000000202', '88000000-0000-0000-0000-0000000000a1', 'Table', 'Furniture', '2026-01-10', 600, 2, 1200, 0, 12, pg_temp.a('1530'), pg_temp.a('1531'), pg_temp.a('6100')),
  ('88000000-0000-0000-0000-000000000203', '88000000-0000-0000-0000-0000000000a1', 'No accounts', 'Other', '2026-01-10', 100, 1, 100, 0, 10, NULL, NULL, NULL);
CREATE FUNCTION pg_temp.run(m date) RETURNS text LANGUAGE sql AS $$
  SELECT string_agg(item_name || ':' || status, ',' ORDER BY item_name) FROM run_monthly_entries('88000000-0000-0000-0000-0000000000a1', m) $$;
CREATE FUNCTION pg_temp.active(asset text) RETURNS text LANGUAGE sql AS $$
  SELECT string_agg(reference_key || '=' || total_debit, ' ' ORDER BY reference_key) FROM journal_entries
  WHERE reference_type='asset_depreciation' AND reference_id=asset::uuid AND reversed_by_entry_id IS NULL AND reverses_entry_id IS NULL $$;

SELECT is(pg_temp.run('2026-01-01'), 'No accounts:not_ready,Oven:posted,Table:posted', 'an asset with no accounts is listed and the others post');
SELECT is(pg_temp.run('2026-01-01'), 'No accounts:not_ready', 'a second run posts nothing');
SELECT is(pg_temp.run('2026-02-01'), 'No accounts:not_ready,Oven:posted,Table:posted', 'the same asset posts in a second month');
SELECT is(pg_temp.run('2026-03-01'), 'No accounts:not_ready,Oven:posted,Table:posted', 'the run posts month 3');
SELECT is(pg_temp.active('88000000-0000-0000-0000-000000000201'), '2026-01=33.33 2026-02=33.33 2026-03=33.34', 'the sum is the cost less the salvage value');
SELECT is((SELECT status::text FROM assets WHERE id='88000000-0000-0000-0000-000000000201'), 'fully_depreciated', 'the asset has no value left to post');
SELECT is(pg_temp.run('2026-04-01'), 'No accounts:not_ready,Table:posted', 'the life of the oven is over');
SELECT is(pg_temp.bal('1531'), -500.00, 'accumulated depreciation has the credit');
SELECT is(pg_temp.bal('6100'), 500.00, 'depreciation expense has the debit');
SELECT is((SELECT accumulated_depreciation FROM assets WHERE id='88000000-0000-0000-0000-000000000202'), 400.00, 'the equipment list shows the posted amount');

-- a reversal opens the month again
SELECT reverse_journal_entry((SELECT id FROM journal_entries WHERE reference_id='88000000-0000-0000-0000-000000000202' AND reference_key='2026-02' AND reverses_entry_id IS NULL), 'Test');
SELECT is((SELECT accumulated_depreciation FROM assets WHERE id='88000000-0000-0000-0000-000000000202'), 300.00, 'the equipment list follows the reversal');
SELECT is(pg_temp.run('2026-02-01'), 'No accounts:not_ready,Table:posted', 'the month can post again');
SELECT is(pg_temp.active('88000000-0000-0000-0000-000000000202'), '2026-01=100.00 2026-02=100.00 2026-03=100.00 2026-04=100.00', 'each month has one active entry');

-- a split does not post old months again
SELECT set_config('test.split', split_asset('88000000-0000-0000-0000-000000000202', 1, '88000000-0000-0000-0000-0000000000a1')::text, true);
SELECT is((SELECT count(*)::int FROM get_monthly_entries('88000000-0000-0000-0000-0000000000a1', '2026-04-01') WHERE item_id=current_setting('test.split')::uuid), 0, 'the new part has no old months');
SELECT is((SELECT string_agg(amount::text, ',') FROM get_monthly_entries('88000000-0000-0000-0000-0000000000a1', '2026-05-01') WHERE item_name LIKE 'Table%'), '50.00,50.00', 'each part gets one half');

-- an asset from before the books
INSERT INTO assets (id, restaurant_id, name, category, purchase_date, unit_cost, quantity, purchase_cost, salvage_value, useful_life_months,
  asset_account_id, accumulated_depreciation_account_id, depreciation_expense_account_id) VALUES
  ('88000000-0000-0000-0000-000000000204', '88000000-0000-0000-0000-0000000000a1', 'Old', 'Other', '2025-01-10', 2400, 1, 2400, 0, 24, pg_temp.a('1530'), pg_temp.a('1531'), pg_temp.a('6100'));
SELECT set_asset_depreciation_basis('88000000-0000-0000-0000-000000000204', '2026-01-01', 1200);
SELECT is((SELECT count(*) || '/' || sum(amount) FROM get_monthly_entries('88000000-0000-0000-0000-0000000000a1', '2026-12-01') WHERE item_id='88000000-0000-0000-0000-000000000204'), '12/1200.00', 'only the months after the opening balance are open');

-- accounts and access
SELECT throws_ok($$UPDATE assets SET asset_account_id=pg_temp.a('1531') WHERE id='88000000-0000-0000-0000-000000000201'$$, 'LG004', NULL, 'the asset account cannot be accumulated depreciation');
SELECT throws_ok($$UPDATE assets SET accumulated_depreciation_account_id=pg_temp.a('1530') WHERE id='88000000-0000-0000-0000-000000000201'$$, 'LG004', NULL, 'the accumulated account must have the correct type');
SELECT throws_ok($$DELETE FROM assets WHERE id='88000000-0000-0000-0000-000000000201'$$, 'LG006', NULL, 'an asset with entries cannot be deleted');
SELECT pg_temp.login(2);
SELECT throws_ok($$SELECT split_asset('88000000-0000-0000-0000-000000000202', 1, '88000000-0000-0000-0000-0000000000a1')$$, '42501', NULL, 'a user of a different restaurant cannot split an asset');
SELECT throws_ok($$SELECT set_asset_depreciation_basis('88000000-0000-0000-0000-000000000204', '2026-01-01', 0)$$, '42501', NULL, 'a user of a different restaurant cannot change the basis');

SELECT throws_ok($$SELECT * FROM calculate_asset_depreciation('88000000-0000-0000-0000-000000000202', '2026-05-01', '2026-05-31')$$, '42501', NULL, 'a user of a different restaurant cannot read an amount');
SELECT pg_temp.login(3);
SELECT throws_ok($$SELECT split_asset('88000000-0000-0000-0000-000000000202', 1, '88000000-0000-0000-0000-0000000000a1')$$, '42501', NULL, 'a staff member cannot split an asset');
-- a role with view rights only
INSERT INTO roles (id, restaurant_id, name, flavor) VALUES ('88000000-0000-0000-0000-0000000000aa', '88000000-0000-0000-0000-0000000000a1', 'Test Viewer', 'collaborator');
INSERT INTO role_areas (role_id, area_key, level) VALUES ('88000000-0000-0000-0000-0000000000aa', 'assets', 'view');
UPDATE user_restaurants SET role_id='88000000-0000-0000-0000-0000000000aa' WHERE user_id='88000000-0000-0000-0000-000000000003' AND restaurant_id='88000000-0000-0000-0000-0000000000a1';
SELECT lives_ok($$SELECT * FROM calculate_asset_depreciation('88000000-0000-0000-0000-000000000202', '2026-05-01', '2026-05-31')$$, 'a user with view rights can read an amount');
SELECT throws_ok($$SELECT split_asset('88000000-0000-0000-0000-000000000202', 1, '88000000-0000-0000-0000-0000000000a1')$$, '42501', NULL, 'a user with view rights only cannot split an asset');
SELECT throws_ok($$SELECT set_asset_depreciation_basis('88000000-0000-0000-0000-000000000204', '2026-01-01', 0)$$, '42501', NULL, 'a user with view rights only cannot change the basis');
SELECT throws_ok($$SELECT * FROM run_monthly_entries('88000000-0000-0000-0000-0000000000a1', '2026-05-01')$$, '42501', NULL, 'a user with view rights only cannot run the month');
SELECT pg_temp.login(0);
SELECT throws_ok($$SELECT split_asset('88000000-0000-0000-0000-000000000202', 1, '88000000-0000-0000-0000-0000000000a1')$$, '42501', NULL, 'an anonymous caller cannot split an asset');
SELECT is((SELECT string_agg(p.proname, ',') FROM pg_proc p WHERE p.pronamespace='public'::regnamespace AND p.proname LIKE '%asset%' AND p.proname <> '_assets_are'
  AND p.prorettype <> 'trigger'::regtype AND has_function_privilege('anon', p.oid, 'execute')), NULL, 'no asset function is open to an anonymous caller');

SELECT pg_temp.login(1);
CREATE FUNCTION pg_temp.new_asset(id text, nm text, cost numeric, qty int, life int) RETURNS void LANGUAGE sql AS $$
  INSERT INTO assets (id, restaurant_id, name, category, purchase_date, unit_cost, quantity, purchase_cost, salvage_value, useful_life_months,
    asset_account_id, accumulated_depreciation_account_id, depreciation_expense_account_id)
  VALUES (id::uuid, '88000000-0000-0000-0000-0000000000a1', nm, 'Other', '2026-01-10', cost, qty, cost*qty, 0, life, pg_temp.a('1530'), pg_temp.a('1531'), pg_temp.a('6100')) $$;
CREATE FUNCTION pg_temp.post(id text, m date) RETURNS text LANGUAGE sql AS $$ SELECT status FROM run_monthly_entries('88000000-0000-0000-0000-0000000000a1', m, ARRAY[id]::uuid[]) $$;
-- an edit after the first entry
SELECT pg_temp.new_asset('88000000-0000-0000-0000-000000000211', 'Edited', 1200, 1, 12);
SELECT pg_temp.post('88000000-0000-0000-0000-000000000211', '2026-01-01'), pg_temp.post('88000000-0000-0000-0000-000000000211', '2026-02-01');
SELECT throws_ok($$UPDATE assets SET useful_life_months=2 WHERE id='88000000-0000-0000-0000-000000000211'$$, 'LG006', NULL, 'a life with no month left for the remaining cost is refused');
SELECT throws_ok($$UPDATE assets SET unit_cost=150 WHERE id='88000000-0000-0000-0000-000000000211'$$, 'LG006', NULL, 'a cost below the posted depreciation is refused');
UPDATE assets SET useful_life_months=3 WHERE id='88000000-0000-0000-0000-000000000211';
SELECT is(pg_temp.post('88000000-0000-0000-0000-000000000211', '2026-03-01'), 'posted', 'a shorter life posts the rest');
SELECT is((SELECT status || '/' || accumulated_depreciation FROM assets WHERE id='88000000-0000-0000-0000-000000000211'), 'fully_depreciated/1200.00', 'the full cost is posted');
SELECT throws_ok($$UPDATE assets SET unit_cost=1500 WHERE id='88000000-0000-0000-0000-000000000211'$$, 'LG006', NULL, 'more cost needs more months');
UPDATE assets SET unit_cost=1500, useful_life_months=4 WHERE id='88000000-0000-0000-0000-000000000211';
SELECT is((SELECT status::text FROM assets WHERE id='88000000-0000-0000-0000-000000000211'), 'active', 'more cost and more life open the asset again');
-- undo
SELECT lives_ok($$SELECT undo_monthly_entry('asset', '88000000-0000-0000-0000-000000000211', '2026-03-01', 'Wrong life')$$, 'the user can undo a month of an asset');
SELECT is((SELECT accumulated_depreciation FROM assets WHERE id='88000000-0000-0000-0000-000000000211'), 200.00, 'the equipment list follows the undo');
-- a split: the purchase link, the first month and the old entries
SELECT pg_temp.new_asset('88000000-0000-0000-0000-000000000212', 'Pair', 6000, 2, 12);
SELECT pg_temp.bank('88000000-0000-0000-0000-000000000401', '2026-01-10', -12000, 'PAIR');
SELECT record_asset_purchase('88000000-0000-0000-0000-000000000401', jsonb_build_array(jsonb_build_object('asset_id','88000000-0000-0000-0000-000000000212','amount',12000)));
SELECT pg_temp.post('88000000-0000-0000-0000-000000000212', '2026-01-01');
SELECT set_config('test.pair', split_asset('88000000-0000-0000-0000-000000000212', 1, '88000000-0000-0000-0000-0000000000a1')::text, true);
SELECT is((SELECT string_agg(linked_amount::text, ',') FROM get_asset_ledger_status('88000000-0000-0000-0000-0000000000a1') WHERE asset_name LIKE 'Pair%'), '6000.00,6000.00', 'a split divides the purchase');
SELECT is((SELECT string_agg(accumulated_depreciation || '=' || cost, ',') FROM get_asset_register('88000000-0000-0000-0000-0000000000a1', '2026-01-31') WHERE asset_name LIKE 'Pair%'), '500.00=6000.00,500.00=6000.00', 'each part has its share of an earlier date');
SELECT lives_ok($$SELECT undo_monthly_entry('asset', '88000000-0000-0000-0000-000000000212', '2026-01-01', 'x')$$, 'a month from before a split has an undo');
SELECT is((SELECT string_agg(accumulated_depreciation::text, ',') FROM assets WHERE name LIKE 'Pair%'), '0.00,0.00', 'the undo changes both parts');
SELECT is((SELECT sum(amount) FROM get_monthly_entries('88000000-0000-0000-0000-0000000000a1', '2026-12-01') WHERE item_name LIKE 'Pair%'), 12000.00, 'the full cost can post again');
SELECT throws_ok($$DELETE FROM assets WHERE id=current_setting('test.pair')::uuid$$, 'LG006', NULL, 'the new part has cost in the books');
-- a line that already has the equipment account can link
SELECT pg_temp.new_asset('88000000-0000-0000-0000-000000000213', 'Late link', 500, 1, 12);
SELECT pg_temp.bank('88000000-0000-0000-0000-000000000402', '2026-01-10', -500, 'LATE LINK');
UPDATE bank_transactions SET is_categorized=true, category_id=pg_temp.a('1530') WHERE id='88000000-0000-0000-0000-000000000402';
SELECT is((SELECT count(*)::int FROM search_bank_lines('88000000-0000-0000-0000-0000000000a1', 'out', 'late', NULL, pg_temp.a('1530'))), 1, 'the search shows a line that has the account of the asset');
-- the posted months table
SET LOCAL role TO authenticated;
SELECT throws_ok($$INSERT INTO asset_depreciation_schedule (asset_id, restaurant_id, period_start_date, period_end_date, depreciation_amount, accumulated_after, net_book_value)
  VALUES ('88000000-0000-0000-0000-000000000213', '88000000-0000-0000-0000-0000000000a1', '2026-01-01', '2026-01-31', 1, 1, 1)$$, '42501', NULL, 'a client cannot write a posted month');
SET LOCAL role TO postgres;
SELECT throws_ok($$INSERT INTO asset_depreciation_schedule (asset_id, restaurant_id, period_start_date, period_end_date, depreciation_amount, accumulated_after, net_book_value)
  VALUES ('88000000-0000-0000-0000-000000000213', '88000000-0000-0000-0000-0000000000b1', '2026-01-01', '2026-01-31', 1, 1, 1)$$, '23503', NULL, 'a posted month and its asset have the same restaurant');

SELECT pg_temp.login(1);
-- a split with a share that is not a whole cent
SELECT pg_temp.new_asset('88000000-0000-0000-0000-000000000220', 'Dozen', 100.02, 12, 12);
SELECT pg_temp.post('88000000-0000-0000-0000-000000000220', '2026-01-01');
SELECT split_asset('88000000-0000-0000-0000-000000000220', 1, '88000000-0000-0000-0000-0000000000a1');
SELECT lives_ok($$SELECT undo_monthly_entry('asset', '88000000-0000-0000-0000-000000000220', '2026-01-01', 'x')$$, 'an undo works after a split with a rounded share');
SELECT is((SELECT sum(accumulated_depreciation) FROM assets WHERE name LIKE 'Dozen%'), 0.00, 'no cent is left');

SELECT * FROM finish();
ROLLBACK;
