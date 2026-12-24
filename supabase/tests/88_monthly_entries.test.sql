-- Tests for amortization, the landlord allowance and the monthly run.
-- Criteria: docs/accounting/packages/08-loan-assets.md. Invented data only.
BEGIN;
SELECT plan(49);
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

CREATE FUNCTION pg_temp.sched(id text, kind text, name text, total numeric, months int, start date, dr text, cr text) RETURNS uuid LANGUAGE sql AS $$
  SELECT save_amortization_schedule('88000000-0000-0000-0000-0000000000a1', jsonb_build_object('id',id,'kind',kind,'name',name,'total_amount',total,
    'months',months,'start_month',start,'debit_account_id',pg_temp.a(dr),'credit_account_id',pg_temp.a(cr))) $$;
CREATE FUNCTION pg_temp.keys(item text) RETURNS text LANGUAGE sql AS $$
  SELECT string_agg(reference_key || '@' || entry_date || '=' || total_debit, ' ' ORDER BY reference_key) FROM journal_entries
  WHERE restaurant_id='88000000-0000-0000-0000-0000000000a1' AND reference_type='amortization' AND reference_id=item::uuid AND reversed_by_entry_id IS NULL AND reverses_entry_id IS NULL $$;

-- the amount of a month
SELECT is(ledger_spread_amount(100, 3, 0, 0), 33.33, 'month 1 of 3');
SELECT is(ledger_spread_amount(100, 3, 2, 66.66), 33.34, 'the last month takes the difference');
SELECT is(ledger_spread_amount(100, 3, 3, 100), 0.00, 'no amount is left');
SELECT is(ledger_spread_amount(1, 150, 100, 1), 0.00, 'a rounded base never goes above the total');
SELECT is(ledger_spread_amount(120, 12, 6, 90), 5.00, 'after an edit, the remaining amount divides by the months left');
SELECT is((WITH RECURSIVE m(n, posted) AS (SELECT 0, 0::numeric UNION ALL
             SELECT n+1, posted + ledger_spread_amount(9999.99, 84, n, posted) FROM m WHERE n < 84)
           SELECT max(posted) FROM m), 9999.99, 'the sum of 84 months is exact');

-- schedules
SELECT lives_ok($$SELECT pg_temp.sched('88000000-0000-0000-0000-0000000000f1','loan_costs','Loan costs',100,3,'2026-01-01','6110','1701')$$, 'loan costs get a schedule');
SELECT lives_ok($$SELECT pg_temp.sched('88000000-0000-0000-0000-0000000000f2','landlord_allowance','Allowance',12000,120,'2026-01-01','2650','6020')$$, 'the landlord allowance uses the two accounts of the user');
SELECT lives_ok($$SELECT pg_temp.sched('88000000-0000-0000-0000-0000000000f3','franchise_fee','Franchise fee',600,60,'2026-01-01','6110','1701')$$, 'a franchise fee gets a schedule');
SELECT throws_ok($$SELECT pg_temp.sched('88000000-0000-0000-0000-0000000000f9','other','x',100,3,'2026-01-01','6110','6110')$$, 'LG001', NULL, 'the two accounts must differ');
SELECT throws_ok($$SELECT save_amortization_schedule('88000000-0000-0000-0000-0000000000a1', jsonb_build_object('kind','other','name','x','total_amount',100,'months',3,
  'start_month','2026-01-01','debit_account_id','88000000-0000-0000-0000-0000000b2500','credit_account_id',pg_temp.a('1701')))$$, 'LG004', NULL, 'an account of a different restaurant is refused');

-- the list
SELECT is((SELECT count(*)::int FROM get_monthly_entries('88000000-0000-0000-0000-0000000000a1', '2026-02-01')), 6, 'three items and two months are open');

-- January
SELECT is((SELECT string_agg(status, ',') FROM run_monthly_entries('88000000-0000-0000-0000-0000000000a1', '2026-01-01')), 'posted,posted,posted', 'the run posts each item');
SELECT is(pg_temp.keys('88000000-0000-0000-0000-0000000000f1'), '2026-01@2026-01-31=33.33', 'the entry has the month as its key and the last day as its date');
SELECT is((SELECT DISTINCT entry_kind FROM journal_entries WHERE restaurant_id='88000000-0000-0000-0000-0000000000a1' AND reference_type='amortization'), 'recurring', 'the entry kind is recurring');
SELECT is((SELECT count(*)::int FROM run_monthly_entries('88000000-0000-0000-0000-0000000000a1', '2026-01-01')), 0, 'a second run finds nothing');
SELECT is((SELECT status FROM run_monthly_entries('88000000-0000-0000-0000-0000000000a1', '2026-01-01', ARRAY['88000000-0000-0000-0000-0000000000f1']::uuid[])), 'already_posted', 'a run that names a posted item says so');
SELECT is((SELECT count(*)::int FROM journal_entries WHERE restaurant_id='88000000-0000-0000-0000-0000000000a1' AND reference_type='amortization'), 3, 'one entry for each item');
SELECT is(pg_temp.bal('2650') || '/' || pg_temp.bal('6020'), '100.00/-100.00', 'the allowance debits the deferred balance and credits the chosen account');

-- February: one bad item
UPDATE chart_of_accounts SET is_active=false WHERE id=pg_temp.a('2650');
SELECT is((SELECT string_agg(item_name || ':' || status, ',' ORDER BY item_name) FROM run_monthly_entries('88000000-0000-0000-0000-0000000000a1', '2026-02-01')),
  'Allowance:failed,Franchise fee:posted,Loan costs:posted', 'one failed item does not stop the others');
SELECT ok((SELECT message IS NOT NULL FROM run_monthly_entries('88000000-0000-0000-0000-0000000000a1', '2026-02-01')), 'the failed item has a message');
UPDATE chart_of_accounts SET is_active=true WHERE id=pg_temp.a('2650');
SELECT is((SELECT string_agg(item_name || ':' || status, ',') FROM run_monthly_entries('88000000-0000-0000-0000-0000000000a1', '2026-02-01')), 'Allowance:posted', 'a retry posts only the missing item');

-- March is closed
INSERT INTO fiscal_periods (restaurant_id, period_start, period_end, is_closed, closed_at) VALUES ('88000000-0000-0000-0000-0000000000a1', '2026-03-01', '2026-03-31', true, now());
SELECT is((SELECT string_agg(status, ',') FROM run_monthly_entries('88000000-0000-0000-0000-0000000000a1', '2026-03-01')), 'closed,closed,closed', 'a closed month lists the items');
SELECT is((SELECT count(*)::int FROM journal_entries WHERE restaurant_id='88000000-0000-0000-0000-0000000000a1' AND reference_type='amortization' AND reference_key='2026-03'), 0, 'a closed month gets no entry');
SELECT is((SELECT count(*)::int FROM get_monthly_entries('88000000-0000-0000-0000-0000000000a1', '2026-03-01') WHERE status='closed'), 3, 'the list shows the closed items');
SELECT is((SELECT string_agg(status, ',') FROM run_monthly_entries('88000000-0000-0000-0000-0000000000a1', '2026-04-01')), 'posted,posted', 'April posts its own month only');
SELECT is(pg_temp.keys('88000000-0000-0000-0000-0000000000f3'), '2026-01@2026-01-31=10.00 2026-02@2026-02-28=10.00 2026-04@2026-04-30=10.00', 'March did not move into April');
SELECT throws_ok($$SELECT * FROM run_monthly_entries('88000000-0000-0000-0000-0000000000a1', '2026-03-01', NULL, '2026-04-30')$$, 'LG001', NULL, 'a different date needs named items');
SELECT is((SELECT status FROM run_monthly_entries('88000000-0000-0000-0000-0000000000a1', '2026-03-01', ARRAY['88000000-0000-0000-0000-0000000000f1']::uuid[], '2026-04-30')), 'posted', 'the user can post March on a date in April');
SELECT is(pg_temp.keys('88000000-0000-0000-0000-0000000000f1'), '2026-01@2026-01-31=33.33 2026-02@2026-02-28=33.33 2026-03@2026-04-30=33.34', 'the key stays March and the sum is 100');

-- edit and stop
SELECT throws_ok($$SELECT pg_temp.sched('88000000-0000-0000-0000-0000000000f3','franchise_fee','Franchise fee',900,60,'2026-01-01','6110','1701')$$, 'LG006', NULL, 'a schedule with entries keeps its amount');
SELECT lives_ok($$SELECT stop_amortization_schedule('88000000-0000-0000-0000-0000000000f3', '2026-04-01')$$, 'the user can stop a schedule');
SELECT is((SELECT count(*)::int FROM get_monthly_entries('88000000-0000-0000-0000-0000000000a1', '2026-06-01') WHERE item_id='88000000-0000-0000-0000-0000000000f3' AND entry_month > '2026-04-01'), 0, 'a stopped schedule has no later months');

-- the cron job
SELECT pg_temp.sched('88000000-0000-0000-0000-0000000000f4','other','Recent',100,10,(date_trunc('month', now() AT TIME ZONE 'UTC') - interval '3 months')::date,'6110','1701');
-- The procedure commits after each month, so a test cannot call it. These are its two steps.
CREATE FUNCTION pg_temp.cron() RETURNS void LANGUAGE sql AS $$
  SELECT ledger_post_month(d.restaurant_id, d.entry_month) FROM ledger_auto_months_due() d WHERE d.restaurant_id='88000000-0000-0000-0000-0000000000a1' $$;
SELECT set_config('request.jwt.claims', '', true);
SELECT pg_temp.cron();
SELECT is(pg_temp.keys('88000000-0000-0000-0000-0000000000f4'), NULL, 'the cron job posts nothing before the user turns it on');
SELECT pg_temp.login(1);
SELECT set_monthly_entries_auto('88000000-0000-0000-0000-0000000000a1', (date_trunc('month', now() AT TIME ZONE 'UTC') - interval '2 months')::date);
SELECT set_config('request.jwt.claims', '', true);
SELECT pg_temp.cron();
SELECT pg_temp.cron();
SELECT is((SELECT string_agg(reference_key, ' ' ORDER BY reference_key) FROM journal_entries WHERE reference_id='88000000-0000-0000-0000-0000000000f4'),
  to_char(date_trunc('month', now() AT TIME ZONE 'UTC') - interval '2 months', 'YYYY-MM') || ' ' || to_char(date_trunc('month', now() AT TIME ZONE 'UTC') - interval '1 month', 'YYYY-MM'),
  'the cron job posts from the chosen month to the last complete month, one time');
SELECT is((SELECT count(*)::int FROM cron.job WHERE command LIKE '%run_all_monthly_entries%'), 1, 'one cron job exists');

-- access
SELECT pg_temp.login(2);
SELECT throws_ok($$SELECT * FROM run_monthly_entries('88000000-0000-0000-0000-0000000000a1', '2026-04-01')$$, '42501', NULL, 'a user of a different restaurant cannot run the month');
SELECT throws_ok($$SELECT * FROM get_monthly_entries('88000000-0000-0000-0000-0000000000a1', '2026-04-01')$$, '42501', NULL, 'a user of a different restaurant cannot read the list');
SELECT pg_temp.login(3);
SELECT throws_ok($$SELECT * FROM run_monthly_entries('88000000-0000-0000-0000-0000000000a1', '2026-04-01')$$, '42501', NULL, 'a staff member cannot run the month');
SELECT pg_temp.login(0);
SELECT throws_ok($$SELECT * FROM run_monthly_entries('88000000-0000-0000-0000-0000000000a1', '2026-04-01')$$, '42501', NULL, 'an anonymous caller cannot run the month');
SELECT ok(NOT has_function_privilege('authenticated', 'run_all_monthly_entries()'::regprocedure, 'execute')
  AND NOT has_function_privilege('authenticated', 'ledger_post_month(uuid,date,uuid[],date)', 'execute'), 'clients cannot start the cron job');

SELECT pg_temp.login(1);
SELECT is((SELECT count(*)::int FROM get_monthly_entry_summary('88000000-0000-0000-0000-0000000000a1') s WHERE s.entry_month='2026-03-01' AND s.closed_count > 0), 1, 'the summary has one row for a closed month');
SELECT is((SELECT count(DISTINCT entry_month)::int FROM get_monthly_entries('88000000-0000-0000-0000-0000000000a1', '2026-06-01', '2026-06-01')), 1, 'the list can show one month');
-- undo
SELECT is((SELECT last_posted_month FROM get_amortization_schedules('88000000-0000-0000-0000-0000000000a1') WHERE schedule_id='88000000-0000-0000-0000-0000000000f1'), '2026-03-01'::date, 'a schedule shows its last posted month');
SELECT lives_ok($$SELECT undo_monthly_entry('schedule', '88000000-0000-0000-0000-0000000000f2', '2026-04-01', 'Wrong amount')$$, 'the user can undo a month of a schedule');
SELECT is((SELECT count(*)::int FROM get_monthly_entries('88000000-0000-0000-0000-0000000000a1', '2026-04-01', '2026-04-01') WHERE item_id='88000000-0000-0000-0000-0000000000f2'), 1, 'the month is open again');
SELECT throws_ok($$SELECT undo_monthly_entry('schedule', '88000000-0000-0000-0000-0000000000f2', '2026-04-01', 'x')$$, 'LG006', NULL, 'a month with no entry has no undo');
SELECT pg_temp.login(2);
SELECT throws_ok($$SELECT undo_monthly_entry('schedule', '88000000-0000-0000-0000-0000000000f2', '2026-02-01', 'x')$$, '42501', NULL, 'a user of a different restaurant cannot undo a month');
-- a role with asset rights only does not see the schedules
INSERT INTO roles (id, restaurant_id, name, flavor) VALUES ('88000000-0000-0000-0000-0000000000aa', '88000000-0000-0000-0000-0000000000a1', 'Asset Viewer', 'collaborator');
INSERT INTO role_areas (role_id, area_key, level) VALUES ('88000000-0000-0000-0000-0000000000aa', 'assets', 'view');
UPDATE user_restaurants SET role_id='88000000-0000-0000-0000-0000000000aa' WHERE user_id='88000000-0000-0000-0000-000000000003';
SELECT pg_temp.login(3);
SELECT is((SELECT count(*)::int FROM get_monthly_entries('88000000-0000-0000-0000-0000000000a1')), 0, 'a user with no bank access does not see the schedules');

SELECT * FROM finish();
ROLLBACK;
