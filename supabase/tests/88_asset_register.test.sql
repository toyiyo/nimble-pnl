-- Tests for the asset list on a date and for a disposal with no entry.
-- Criteria: docs/accounting/packages/08-loan-assets.md. Invented data only.
BEGIN;
SELECT plan(25);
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
  ('88000000-0000-0000-0000-000000000201', '88000000-0000-0000-0000-0000000000a1', 'Oven', 'Kitchen Equipment', '2026-01-15', 1200, 1, 1200, 0, 12, pg_temp.a('1530'), pg_temp.a('1531'), pg_temp.a('6100')),
  ('88000000-0000-0000-0000-000000000202', '88000000-0000-0000-0000-0000000000a1', 'Sign', 'Signage', '2026-03-15', 600, 1, 600, 0, 12, pg_temp.a('1530'), pg_temp.a('1531'), pg_temp.a('6100')),
  ('88000000-0000-0000-0000-000000000203', '88000000-0000-0000-0000-0000000000a1', 'Never in the books', 'Other', '2026-01-15', 50, 1, 50, 0, 12, NULL, NULL, NULL);
SELECT pg_temp.bank('88000000-0000-0000-0000-000000000101', '2026-01-15', -1200, 'OVEN');
SELECT record_asset_purchase('88000000-0000-0000-0000-000000000101', jsonb_build_array(jsonb_build_object('asset_id','88000000-0000-0000-0000-000000000201','amount',1200)));
SELECT * FROM run_monthly_entries('88000000-0000-0000-0000-0000000000a1', '2026-01-01', ARRAY['88000000-0000-0000-0000-000000000201']::uuid[]);
SELECT * FROM run_monthly_entries('88000000-0000-0000-0000-0000000000a1', '2026-02-01', ARRAY['88000000-0000-0000-0000-000000000201']::uuid[]);
CREATE FUNCTION pg_temp.reg(d date, nm text) RETURNS text LANGUAGE sql AS $$
  SELECT cost || '/' || accumulated_depreciation || '/' || net_value || '/' || is_disposed || '/' || needs_disposal_entry
  FROM get_asset_register('88000000-0000-0000-0000-0000000000a1', d) WHERE asset_name = nm $$;

-- the list on a date
SELECT is(pg_temp.reg('2026-01-31', 'Oven'), '1200.00/100.00/1100.00/false/false', 'the list has the values on the date');
SELECT is(pg_temp.reg('2026-02-28', 'Oven'), '1200.00/200.00/1000.00/false/false', 'a later date has more depreciation');
SELECT is(pg_temp.reg('2026-02-28', 'Sign'), NULL, 'an asset is not in the list before its purchase');

-- a disposal
UPDATE assets SET status='disposed', disposal_date='2026-03-10' WHERE id IN ('88000000-0000-0000-0000-000000000201', '88000000-0000-0000-0000-000000000203');
SELECT is(pg_temp.reg('2026-02-28', 'Oven'), '1200.00/200.00/1000.00/false/false', 'the disposal does not change an earlier date');
SELECT is(pg_temp.reg('2026-03-31', 'Oven'), '1200.00/200.00/1000.00/true/true', 'a disposed asset stays in the list and needs an entry');
SELECT is((SELECT status || '/' || count FROM ledger_close_check_depreciation('88000000-0000-0000-0000-0000000000a1', '2026-03-01', '2026-03-31')), 'open/3', 'the close check counts the two disposals and the open month');
SELECT ok((SELECT detail LIKE '%2 disposed assets have no journal entry.%' FROM ledger_close_check_depreciation('88000000-0000-0000-0000-0000000000a1', '2026-03-01', '2026-03-31')), 'the close check names the disposals');

-- the owner makes the entry and links it
SELECT set_config('test.je', post_journal_entry('88000000-0000-0000-0000-0000000000a1', '2026-03-10', 'Oven sold', jsonb_build_array(
  jsonb_build_object('account_id',pg_temp.a('1531'),'debit',200), jsonb_build_object('account_id',pg_temp.a('6050'),'debit',1000),
  jsonb_build_object('account_id',pg_temp.a('1530'),'credit',1200)), 'manual_entry', '88000000-0000-0000-0000-0000000000e1')::text, true);
SELECT set_config('test.other', post_journal_entry('88000000-0000-0000-0000-0000000000a1', '2026-03-10', 'Different', jsonb_build_array(
  jsonb_build_object('account_id',pg_temp.a('6050'),'debit',5), jsonb_build_object('account_id',pg_temp.a('1000'),'credit',5)), 'manual_entry', '88000000-0000-0000-0000-0000000000e2')::text, true);
SELECT is((SELECT string_agg(description, ',') FROM get_asset_disposal_entries('88000000-0000-0000-0000-000000000201')), 'Oven sold', 'the choice has the entries that credit the asset account');
SELECT throws_ok($$SELECT resolve_asset_disposal('88000000-0000-0000-0000-000000000201', current_setting('test.other')::uuid)$$, 'LG006', NULL, 'an entry that does not credit the asset account is refused');
SELECT throws_ok($$SELECT resolve_asset_disposal('88000000-0000-0000-0000-000000000201')$$, 'LG006', NULL, 'an asset with entries needs a disposal entry');
SELECT lives_ok($$SELECT resolve_asset_disposal('88000000-0000-0000-0000-000000000201', current_setting('test.je')::uuid)$$, 'the owner links the entry');
SELECT is(pg_temp.reg('2026-03-31', 'Oven'), '1200.00/200.00/1000.00/true/false', 'the warning ends');
SELECT lives_ok($$SELECT resolve_asset_disposal('88000000-0000-0000-0000-000000000203')$$, 'an asset that was never in the books needs no entry');
SELECT is((SELECT status || '/' || count FROM ledger_close_check_depreciation('88000000-0000-0000-0000-0000000000a1', '2026-03-01', '2026-03-31')), 'open/1', 'only the open month is left');
SELECT reverse_journal_entry(current_setting('test.je')::uuid, 'x');
SELECT is(pg_temp.reg('2026-03-31', 'Oven'), '1200.00/200.00/1000.00/true/true', 'a reversal of the entry shows the warning again');

-- access
SELECT pg_temp.login(2);
SELECT throws_ok($$SELECT * FROM get_asset_register('88000000-0000-0000-0000-0000000000a1')$$, '42501', NULL, 'a user of a different restaurant cannot read the list');
SELECT throws_ok($$SELECT resolve_asset_disposal('88000000-0000-0000-0000-000000000201', current_setting('test.je')::uuid)$$, '42501', NULL, 'a user of a different restaurant cannot link an entry');
SELECT throws_ok($$SELECT * FROM get_asset_disposal_entries('88000000-0000-0000-0000-000000000201')$$, '42501', NULL, 'a user of a different restaurant cannot read the entries');
SELECT pg_temp.login(3);
SELECT throws_ok($$SELECT resolve_asset_disposal('88000000-0000-0000-0000-000000000203')$$, '42501', NULL, 'a staff member cannot link an entry');

SELECT pg_temp.login(1);
-- the months before a disposal
INSERT INTO assets (id, restaurant_id, name, category, purchase_date, unit_cost, quantity, purchase_cost, salvage_value, useful_life_months,
  asset_account_id, accumulated_depreciation_account_id, depreciation_expense_account_id) VALUES
  ('88000000-0000-0000-0000-000000000210', '88000000-0000-0000-0000-0000000000a1', 'Mixer', 'Other', '2026-01-02', 400, 1, 400, 0, 4, pg_temp.a('1530'), pg_temp.a('1531'), pg_temp.a('6100'));
UPDATE assets SET status='disposed', disposal_date='2026-05-02' WHERE id='88000000-0000-0000-0000-000000000210';
SELECT is((SELECT string_agg(to_char(entry_month,'MM'), ',') FROM get_monthly_entries('88000000-0000-0000-0000-0000000000a1', '2026-08-01') WHERE item_name='Mixer'), '01,02,03,04', 'the months before the disposal are open');
SELECT is((SELECT string_agg(r.status, ',') FROM generate_series('2026-01-01'::timestamp, '2026-04-01', interval '1 month') m,
  LATERAL run_monthly_entries('88000000-0000-0000-0000-0000000000a1', m::date, ARRAY['88000000-0000-0000-0000-000000000210']::uuid[]) r), 'posted,posted,posted,posted', 'they post');
SELECT is((SELECT status || '/' || accumulated_depreciation FROM assets WHERE id='88000000-0000-0000-0000-000000000210'), 'disposed/400.00', 'the asset stays disposed after its last month');
UPDATE assets SET disposal_date='2026-03-31' WHERE id='88000000-0000-0000-0000-000000000202';
UPDATE assets SET status='disposed', disposal_date='2026-03-31' WHERE id='88000000-0000-0000-0000-000000000202';
SELECT is((SELECT string_agg(to_char(entry_month,'MM'), ',') FROM get_monthly_entries('88000000-0000-0000-0000-0000000000a1', '2026-08-01') WHERE item_name='Sign'), '03', 'a disposal on the last day includes that month');
-- an undo with a later date
SELECT undo_monthly_entry('asset', '88000000-0000-0000-0000-000000000210', '2026-04-01', 'x', '2026-06-15');
SELECT is(pg_temp.reg('2026-05-31', 'Mixer'), '400.00/400.00/0.00/true/true', 'before the undo date, the list agrees with the ledger');
SELECT is(pg_temp.reg('2026-06-30', 'Mixer'), '400.00/300.00/100.00/true/true', 'from the undo date, the month is gone');

SELECT * FROM finish();
ROLLBACK;
