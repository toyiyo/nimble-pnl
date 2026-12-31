-- The accounting home page: the state of each step and the open work.
-- Design: docs/superpowers/specs/2026-12-29-accounting-guide-design.md. Invented data only.
BEGIN;
SELECT plan(50);
SET LOCAL role TO postgres;

INSERT INTO auth.users (id, email)
SELECT ('92a00000-0000-0000-0000-00000000000' || n)::uuid, 'guide-' || n || '@example.com' FROM generate_series(1, 7) n;
INSERT INTO restaurants (id, name, timezone) VALUES
  ('92a00000-0000-0000-0000-0000000000a1', 'Guide Test A', 'America/Chicago'),
  ('92a00000-0000-0000-0000-0000000000b1', 'Guide Test B', 'America/Chicago');
INSERT INTO user_restaurants (user_id, restaurant_id, role) VALUES
  ('92a00000-0000-0000-0000-000000000001', '92a00000-0000-0000-0000-0000000000a1', 'owner'),
  ('92a00000-0000-0000-0000-000000000002', '92a00000-0000-0000-0000-0000000000b1', 'owner'),
  ('92a00000-0000-0000-0000-000000000003', '92a00000-0000-0000-0000-0000000000a1', 'staff'),
  ('92a00000-0000-0000-0000-000000000004', '92a00000-0000-0000-0000-0000000000a1', 'manager'),
  ('92a00000-0000-0000-0000-000000000005', '92a00000-0000-0000-0000-0000000000a1', 'collaborator_tax_preparer'),
  ('92a00000-0000-0000-0000-000000000006', '92a00000-0000-0000-0000-0000000000a1', 'chef')
ON CONFLICT (user_id, restaurant_id) DO UPDATE SET role = EXCLUDED.role;
-- User 7 has a custom role with the transactions area only.
INSERT INTO roles (id, restaurant_id, name, flavor, builtin) VALUES
  ('92a00000-0000-0000-0000-0000000000e1', '92a00000-0000-0000-0000-0000000000a1', 'Line checker', 'collaborator', false);
INSERT INTO role_areas (role_id, area_key, level) VALUES ('92a00000-0000-0000-0000-0000000000e1', 'transactions', 'view');
INSERT INTO user_restaurants (user_id, restaurant_id, role, role_id) VALUES
  ('92a00000-0000-0000-0000-000000000007', '92a00000-0000-0000-0000-0000000000a1', 'collaborator_custom', '92a00000-0000-0000-0000-0000000000e1')
ON CONFLICT (user_id, restaurant_id) DO UPDATE SET role = EXCLUDED.role, role_id = EXCLUDED.role_id;
DELETE FROM chart_of_accounts WHERE restaurant_id = '92a00000-0000-0000-0000-0000000000a1';

CREATE FUNCTION pg_temp.login(n int) RETURNS text LANGUAGE sql AS $$
  SELECT set_config('request.jwt.claims', jsonb_build_object(
    'sub', '92a00000-0000-0000-0000-00000000000' || n, 'role', 'authenticated')::text, true) $$;
CREATE FUNCTION pg_temp.step(k text) RETURNS boolean LANGUAGE sql AS $$
  SELECT (get_accounting_setup('92a00000-0000-0000-0000-0000000000a1') ->> k)::boolean $$;
CREATE FUNCTION pg_temp.open(k text) RETURNS text LANGUAGE sql AS $$
  SELECT get_accounting_attention('92a00000-0000-0000-0000-0000000000a1') ->> k $$;
CREATE FUNCTION pg_temp.id(n text) RETURNS uuid LANGUAGE sql AS $$
  SELECT ('92a00000-0000-0000-0000-00000000' || n)::uuid $$;
/** A day of the last complete month of the restaurant. */
CREATE FUNCTION pg_temp.last_month(d int) RETURNS date LANGUAGE sql AS $$
  SELECT (date_trunc('month', ledger_local_today('92a00000-0000-0000-0000-0000000000a1')) - interval '1 month')::date + d - 1 $$;

-- A new store: each step is open, and nothing waits.
SELECT pg_temp.login(1);
SELECT is((SELECT count(*)::int FROM jsonb_each(get_accounting_setup(pg_temp.id('00a1'))) WHERE value = 'false'), 12,
  'a new store has 11 open steps and no register sale');
SELECT is(get_accounting_attention(pg_temp.id('00a1')),
  '{"lines_to_review": 0, "loan_payments": 0, "sales_days": 0, "monthly_entries": 0, "statement_banks": 0, "open_month": null, "open_months": 0}'::jsonb,
  'a new store has no open work');

-- 1. The accounts
INSERT INTO chart_of_accounts (id, restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance, is_active) VALUES
  (pg_temp.id('ac01'), pg_temp.id('00a1'), '1000', 'Cash', 'asset', 'cash', 'debit', false);
SELECT is(pg_temp.step('has_accounts'), false, 'an inactive account does not complete the step');
INSERT INTO chart_of_accounts (id, restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance) VALUES
  (pg_temp.id('ac02'), pg_temp.id('00a1'), '1021', 'Test Checking', 'asset', 'cash', 'debit'),
  (pg_temp.id('ac03'), pg_temp.id('00a1'), '2500', 'Test Loan', 'liability', 'loan', 'credit'),
  (pg_temp.id('ac04'), pg_temp.id('00a1'), '6900', 'Test Interest', 'expense', 'other_expenses', 'debit'),
  (pg_temp.id('ac05'), pg_temp.id('00a1'), '3000', 'Test Equity', 'equity', 'owners_equity', 'credit'),
  (pg_temp.id('ac06'), pg_temp.id('00a1'), '1530', 'Test Equipment', 'asset', 'fixed_assets', 'debit'),
  (pg_temp.id('ac07'), pg_temp.id('00a1'), '1531', 'Test Accumulated', 'asset', 'accumulated_depreciation', 'credit'),
  (pg_temp.id('ac08'), pg_temp.id('00a1'), '6700', 'Test Depreciation', 'expense', 'depreciation', 'debit');
SELECT is(pg_temp.step('has_accounts'), true, 'an active account completes the accounts step');

-- 2. The banks
INSERT INTO connected_banks (id, restaurant_id, stripe_financial_account_id, institution_name, status, ledger_account_id)
VALUES (pg_temp.id('00c1'), pg_temp.id('00a1'), 'fa_92a_1', 'Test Bank', 'disconnected', pg_temp.id('ac02'));
SELECT is(pg_temp.step('has_bank'), false, 'a disconnected bank with no line does not complete the step');
UPDATE connected_banks SET status = 'connected' WHERE id = pg_temp.id('00c1');
SELECT is(pg_temp.step('has_bank'), true, 'a linked bank completes the bank step');

-- 3. The rules
INSERT INTO categorization_rules (id, restaurant_id, rule_name, applies_to, item_name_pattern, item_name_match_type, category_id)
VALUES (pg_temp.id('0071'), pg_temp.id('00a1'), 'Test register rule', 'pos_sales', 'pretzel', 'contains', pg_temp.id('ac04'));
SELECT is(pg_temp.step('has_rule'), false, 'a rule for register sales does not complete the step');
INSERT INTO categorization_rules (id, restaurant_id, rule_name, applies_to, description_pattern, description_match_type, category_id)
VALUES (pg_temp.id('0072'), pg_temp.id('00a1'), 'Test bank rule', 'bank_transactions', 'soap', 'contains', pg_temp.id('ac04'));
SELECT is(pg_temp.step('has_rule'), true, 'an active bank rule completes the rules step');
UPDATE categorization_rules SET is_active = false WHERE id = pg_temp.id('0072');
SELECT is(pg_temp.step('has_rule'), false, 'an inactive bank rule opens the step again');

-- 4. The opening balances, on the first day of the last month
SELECT is(pg_temp.step('has_opening'), false, 'no opening entry: the step is open');
SELECT post_opening_balances(pg_temp.id('00a1'), pg_temp.last_month(1), jsonb_build_array(
  jsonb_build_object('account_id', pg_temp.id('ac02'), 'debit', 1000, 'credit', 0),
  jsonb_build_object('account_id', pg_temp.id('ac05'), 'debit', 0, 'credit', 1000)));
SELECT is(pg_temp.step('has_opening'), true, 'an opening entry completes the step');
SELECT is(pg_temp.open('open_month'), pg_temp.last_month(1)::text, 'the last month is open');
SELECT is(pg_temp.open('open_months'), '1', 'one month is open');

-- 5. Sales posting
SELECT is(pg_temp.step('has_sales_posting'), false, 'sales posting is off');
INSERT INTO unified_sales (restaurant_id, pos_system, external_order_id, item_name, quantity, total_price, sale_date)
VALUES (pg_temp.id('00a1'), 'toast', 'order-92a', 'Pretzel', 1, 5, pg_temp.last_month(2));
SELECT is(pg_temp.step('has_sales'), true, 'a register sale shows');
INSERT INTO sales_posting_settings (restaurant_id, start_date) VALUES (pg_temp.id('00a1'), pg_temp.last_month(1));
SELECT is(pg_temp.step('has_sales_posting'), true, 'the start of sales posting completes the step');
INSERT INTO pos_sales_days (restaurant_id, sale_date, pos_source, status) VALUES
  (pg_temp.id('00a1'), pg_temp.last_month(2), 'toast', 'waiting_setup'),
  (pg_temp.id('00a1'), pg_temp.last_month(3), 'toast', 'error'),
  (pg_temp.id('00a1'), pg_temp.last_month(4), 'toast', 'posted'),
  (pg_temp.id('00a1'), pg_temp.last_month(5), 'toast', 'empty');
SELECT is(pg_temp.open('sales_days'), '2', 'a day that waits and a day with an error need a person');

-- 6. Payroll
INSERT INTO payroll_imports (id, restaurant_id, provider, run_type, period_start, period_end, check_date, totals, net_pay, paper_checks, taxes, deductions, status)
VALUES (pg_temp.id('0061'), pg_temp.id('00a1'), 'gusto', 'regular', pg_temp.last_month(1), pg_temp.last_month(7), pg_temp.last_month(10), '{}', 10, 0, 0, 0, 'reversed');
SELECT is(pg_temp.step('has_payroll'), false, 'a reversed payroll does not complete the step');
UPDATE payroll_imports SET status = 'posted' WHERE id = pg_temp.id('0061');
SELECT is(pg_temp.step('has_payroll'), true, 'a posted payroll completes the step');

-- 7. The loans
SELECT is(pg_temp.step('has_loan'), false, 'no loan: the step is open');
INSERT INTO loans (id, restaurant_id, lender, liability_account_id, interest_account_id, start_date, annual_rate_pct, payment_amount, opening_principal, opening_date)
VALUES (pg_temp.id('0051'), pg_temp.id('00a1'), 'Test Lender', pg_temp.id('ac03'), pg_temp.id('ac04'), '2025-01-01', 6, 500, 9000, pg_temp.last_month(1));
SELECT is(pg_temp.step('has_loan'), true, 'a loan completes the step');
INSERT INTO bank_transactions (id, restaurant_id, connected_bank_id, stripe_transaction_id, transaction_date, description, amount) VALUES
  (pg_temp.id('0101'), pg_temp.id('00a1'), pg_temp.id('00c1'), 'tx_92a_1', pg_temp.last_month(12) + time '18:00', 'TEST LENDER PAYMENT', -500),
  (pg_temp.id('0102'), pg_temp.id('00a1'), pg_temp.id('00c1'), 'tx_92a_2', pg_temp.last_month(13) + time '18:00', 'TEST SOAP SHOP', -20);
SELECT is(pg_temp.open('loan_payments'), '1', 'the payment to the lender waits for a split');
SELECT is(pg_temp.open('lines_to_review'), '2', 'two bank lines have no category');
UPDATE bank_transactions SET excluded_reason = 'personal' WHERE id = pg_temp.id('0102');
SELECT is(pg_temp.open('lines_to_review'), '1', 'an excluded line needs no review');

INSERT INTO loans (restaurant_id, lender, liability_account_id, interest_account_id, start_date, annual_rate_pct, payment_amount, opening_principal, opening_date)
VALUES (pg_temp.id('00a1'), 'Second Lender', pg_temp.id('ac03'), pg_temp.id('ac04'), '2025-01-01', 6, 500, 9000, pg_temp.last_month(1));
SELECT is(pg_temp.open('loan_payments'), '1', 'one line that fits two loans counts one time');

-- 8. The equipment
SELECT is(pg_temp.step('has_equipment'), false, 'no equipment: the step is open');
INSERT INTO assets (id, restaurant_id, name, category, purchase_date, purchase_cost, unit_cost, useful_life_months,
                    asset_account_id, accumulated_depreciation_account_id, depreciation_expense_account_id)
VALUES (pg_temp.id('0041'), pg_temp.id('00a1'), 'Test Oven', 'Kitchen Equipment', pg_temp.last_month(1), 1200, 1200, 12,
  pg_temp.id('ac06'), pg_temp.id('ac07'), pg_temp.id('ac08'));
SELECT is(pg_temp.step('has_equipment'), true, 'an asset completes the step');
SELECT is(pg_temp.open('monthly_entries'), '1', 'one month of depreciation waits');

-- 9. The brands
INSERT INTO ledger_segments (id, restaurant_id, name) VALUES (pg_temp.id('0031'), pg_temp.id('00a1'), 'Noodle bar');
SELECT is(pg_temp.step('has_brands'), false, 'one brand gives nothing to compare');
INSERT INTO ledger_segments (id, restaurant_id, name) VALUES (pg_temp.id('0032'), pg_temp.id('00a1'), 'Pretzel stand');
SELECT is(pg_temp.step('has_brands'), true, 'two brands complete the step');

-- 10. The reconciliation
SELECT is(pg_temp.open('statement_banks'), '1', 'one account has no statement for the last month');
INSERT INTO bank_reconciliations (id, restaurant_id, account_id, connected_bank_id, statement_date, end_balance)
VALUES (pg_temp.id('0021'), pg_temp.id('00a1'), pg_temp.id('ac02'), pg_temp.id('00c1'), date_trunc('month', pg_temp.last_month(1) + 31)::date - 1, 1000);
SELECT is(pg_temp.step('has_reconciliation'), false, 'a reconciliation in progress does not complete the step');
UPDATE bank_reconciliations SET status = 'completed' WHERE id = pg_temp.id('0021');
SELECT is(pg_temp.step('has_reconciliation'), true, 'a completed reconciliation completes the step');
SELECT is(pg_temp.open('statement_banks'), '0', 'the statement covers the last month');

-- 11. The month close
SELECT is(pg_temp.step('has_closed_month'), false, 'no closed month: the step is open');
INSERT INTO fiscal_periods (restaurant_id, period_start, period_end, is_closed, closed_at)
VALUES (pg_temp.id('00a1'), pg_temp.last_month(1), date_trunc('month', pg_temp.last_month(1) + 31)::date - 1, true, now());
SELECT is(pg_temp.step('has_closed_month'), true, 'a closed month completes the step');
SELECT is(pg_temp.open('open_months'), '0', 'no month waits for a close');

-- The roles
SELECT pg_temp.login(4);
SELECT is(pg_temp.step('has_payroll'), true, 'a manager reads the state of payroll');
SELECT pg_temp.login(7);
SELECT is(pg_temp.step('has_loan'), true, 'a custom role with transactions reads the steps of the books');
SELECT is(pg_temp.step('has_accounts'), NULL, 'a role with no right to the accounts gets no account state');
SELECT is(pg_temp.step('has_payroll'), NULL, 'a role with no payroll right gets no payroll state');
SELECT is(pg_temp.step('has_equipment'), NULL, 'a role with no assets right gets no equipment state');
SELECT is(pg_temp.open('monthly_entries'), NULL, 'a role with no assets right gets no count of monthly entries');
SELECT pg_temp.login(3);
SELECT throws_ok($$SELECT get_accounting_setup(pg_temp.id('00a1'))$$, '42501', NULL, 'staff cannot read the setup');
SELECT pg_temp.login(6);
SELECT throws_ok($$SELECT get_accounting_attention(pg_temp.id('00a1'))$$, '42501', NULL, 'a chef cannot read the open work');
SELECT pg_temp.login(5);
SELECT throws_ok($$SELECT get_accounting_setup(pg_temp.id('00a1'))$$, '42501', NULL, 'the tax preparer cannot read the setup');
SELECT throws_ok($$SELECT get_accounting_attention(pg_temp.id('00a1'))$$, '42501', NULL, 'the tax preparer cannot read the open work');

-- A second restaurant
SELECT pg_temp.login(2);
SELECT throws_ok($$SELECT get_accounting_setup(pg_temp.id('00a1'))$$, '42501', NULL, 'the owner of a different restaurant is refused');
SELECT is(get_accounting_setup(pg_temp.id('00b1')) ->> 'has_loan', 'false', 'the loan of a different restaurant does not count');
SELECT ok(NOT has_function_privilege('anon', 'get_accounting_setup(uuid)', 'EXECUTE')
      AND NOT has_function_privilege('anon', 'get_accounting_attention(uuid)', 'EXECUTE')
      AND NOT has_function_privilege('authenticated', 'accounting_guide_assert_access(uuid)', 'EXECUTE'),
  'a visitor cannot call the functions');

SELECT * FROM finish();
ROLLBACK;
