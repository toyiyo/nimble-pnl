-- Access tests for the sales posting functions. Invented data only.
-- Criteria: docs/accounting/packages/02-sales.md
BEGIN;
SELECT plan(42);
SET LOCAL role TO postgres;

INSERT INTO auth.users (id, email) VALUES
  ('82300000-0000-0000-0000-000000000001', 'sales3-owner@example.com'),
  ('82300000-0000-0000-0000-000000000002', 'sales3-outsider@example.com'),
  ('82300000-0000-0000-0000-000000000003', 'sales3-staff@example.com');
INSERT INTO restaurants (id, name, timezone) VALUES
  ('82300000-0000-0000-0000-0000000000a1', 'Sales Test A3', 'America/Chicago'),
  ('82300000-0000-0000-0000-0000000000b1', 'Sales Test B3', 'America/Chicago');
INSERT INTO user_restaurants (user_id, restaurant_id, role) VALUES
  ('82300000-0000-0000-0000-000000000001', '82300000-0000-0000-0000-0000000000a1', 'owner'), ('82300000-0000-0000-0000-000000000002', '82300000-0000-0000-0000-0000000000b1', 'owner'), ('82300000-0000-0000-0000-000000000003', '82300000-0000-0000-0000-0000000000a1', 'staff')
ON CONFLICT (user_id, restaurant_id) DO UPDATE SET role = EXCLUDED.role;
DELETE FROM chart_of_accounts WHERE restaurant_id IN ('82300000-0000-0000-0000-0000000000a1', '82300000-0000-0000-0000-0000000000b1');
-- The account codes are not the usual codes. The code must not read them.
INSERT INTO chart_of_accounts (id, restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance) VALUES
  ('82300000-0000-0000-0000-000000000010', '82300000-0000-0000-0000-0000000000a1', '1000', 'Test Bank Cash', 'asset', 'cash', 'debit'),
  ('82300000-0000-0000-0000-000000000011', '82300000-0000-0000-0000-0000000000a1', 'A11', 'Card Payments Receivable', 'asset', 'accounts_receivable', 'debit'),
  ('82300000-0000-0000-0000-000000000012', '82300000-0000-0000-0000-0000000000a1', 'A12', 'Undeposited Funds', 'asset', 'cash', 'debit'),
  ('82300000-0000-0000-0000-000000000013', '82300000-0000-0000-0000-0000000000a1', 'A13', 'Delivery Partner Receivable', 'asset', 'accounts_receivable', 'debit'),
  ('82300000-0000-0000-0000-000000000021', '82300000-0000-0000-0000-0000000000a1', 'L21', 'Sales Tax Payable', 'liability', 'other_liabilities', 'credit'),
  ('82300000-0000-0000-0000-000000000022', '82300000-0000-0000-0000-0000000000a1', 'L22', 'Tips Payable', 'liability', 'payroll_liabilities', 'credit'),
  ('82300000-0000-0000-0000-000000000023', '82300000-0000-0000-0000-0000000000a1', 'L23', 'Gift Card Liability', 'liability', 'deferred_revenue', 'credit'),
  ('82300000-0000-0000-0000-000000000040', '82300000-0000-0000-0000-0000000000a1', 'R40', 'Food Sales', 'revenue', 'food_sales', 'credit'),
  ('82300000-0000-0000-0000-000000000041', '82300000-0000-0000-0000-0000000000a1', 'R41', 'Beverage Sales', 'revenue', 'beverage_sales', 'credit'),
  ('82300000-0000-0000-0000-000000000042', '82300000-0000-0000-0000-0000000000a1', 'R42', 'Discounts Given', 'revenue', 'other_income', 'debit'),
  ('82300000-0000-0000-0000-000000000043', '82300000-0000-0000-0000-0000000000a1', 'R43', 'Refunds & Returns', 'revenue', 'other_income', 'debit'),
  ('82300000-0000-0000-0000-000000000044', '82300000-0000-0000-0000-0000000000a1', 'R44', 'Gift Card Redemptions', 'revenue', 'other_income', 'credit'),
  ('82300000-0000-0000-0000-000000000061', '82300000-0000-0000-0000-0000000000a1', 'E61', 'Credit Card Fees', 'expense', 'other_expenses', 'debit'),
  ('82300000-0000-0000-0000-000000000062', '82300000-0000-0000-0000-0000000000a1', 'E62', 'Cash Over / Short', 'expense', 'other_expenses', 'debit');
INSERT INTO ledger_account_roles (restaurant_id, role, qualifier, account_id) VALUES
  ('82300000-0000-0000-0000-0000000000a1', 'sales', '', '82300000-0000-0000-0000-000000000040'),
  ('82300000-0000-0000-0000-0000000000a1', 'sales', 'Drinks', '82300000-0000-0000-0000-000000000041'),
  ('82300000-0000-0000-0000-0000000000a1', 'discounts', '', '82300000-0000-0000-0000-000000000042'),
  ('82300000-0000-0000-0000-0000000000a1', 'refunds', '', '82300000-0000-0000-0000-000000000043'),
  ('82300000-0000-0000-0000-0000000000a1', 'sales_tax_payable', '', '82300000-0000-0000-0000-000000000021'),
  ('82300000-0000-0000-0000-0000000000a1', 'tips_payable', '', '82300000-0000-0000-0000-000000000022'),
  ('82300000-0000-0000-0000-0000000000a1', 'gift_card_liability', '', '82300000-0000-0000-0000-000000000023'),
  ('82300000-0000-0000-0000-0000000000a1', 'card_receivable', '', '82300000-0000-0000-0000-000000000011'),
  ('82300000-0000-0000-0000-0000000000a1', 'cash_receivable', '', '82300000-0000-0000-0000-000000000012'),
  ('82300000-0000-0000-0000-0000000000a1', 'delivery_receivable', '', '82300000-0000-0000-0000-000000000013'),
  ('82300000-0000-0000-0000-0000000000a1', 'card_fees', '', '82300000-0000-0000-0000-000000000061'),
  ('82300000-0000-0000-0000-0000000000a1', 'cash_over_short', '', '82300000-0000-0000-0000-000000000062');
SELECT set_config('request.jwt.claims', '{"sub":"82300000-0000-0000-0000-000000000002","role":"authenticated"}', true);
SELECT throws_ok($$SELECT * FROM save_sales_posting_settings('82300000-0000-0000-0000-0000000000a1', '2026-03-01', 5)$$, '42501', NULL, 'a user of a different restaurant cannot call save_sales_posting_settings');
SELECT throws_ok($$SELECT * FROM post_pos_sales_days('82300000-0000-0000-0000-0000000000a1', '2026-03-02', '2026-03-02')$$, '42501', NULL, 'a user of a different restaurant cannot call post_pos_sales_days');
SELECT throws_ok($$SELECT * FROM approve_pos_sales_day('82300000-0000-0000-0000-0000000000a1', '2026-03-02', 'toast', 0)$$, '42501', NULL, 'a user of a different restaurant cannot call approve_pos_sales_day');
SELECT throws_ok($$SELECT * FROM save_sales_posting_account('82300000-0000-0000-0000-0000000000a1', 'sales', '', '82300000-0000-0000-0000-000000000040')$$, '42501', NULL, 'a user of a different restaurant cannot call save_sales_posting_account');
SELECT throws_ok($$SELECT * FROM save_pos_tender_kind('82300000-0000-0000-0000-0000000000a1', 'toast', 'OTHER', 'cash')$$, '42501', NULL, 'a user of a different restaurant cannot call save_pos_tender_kind');
SELECT throws_ok($$SELECT * FROM add_sales_posting_account('82300000-0000-0000-0000-0000000000a1', 'sales', 'fee')$$, '42501', NULL, 'a user of a different restaurant cannot call add_sales_posting_account');
SELECT throws_ok($$SELECT * FROM retire_gift_card_redemption_account('82300000-0000-0000-0000-0000000000a1', true)$$, '42501', NULL, 'a user of a different restaurant cannot call retire_gift_card_redemption_account');
SELECT throws_ok($$SELECT * FROM suggest_sales_posting_accounts('82300000-0000-0000-0000-0000000000a1')$$, '42501', NULL, 'a user of a different restaurant cannot call suggest_sales_posting_accounts');
SELECT throws_ok($$SELECT * FROM get_pos_tender_names('82300000-0000-0000-0000-0000000000a1')$$, '42501', NULL, 'a user of a different restaurant cannot call get_pos_tender_names');
SELECT throws_ok($$SELECT * FROM get_deposits_categorized_as_sales('82300000-0000-0000-0000-0000000000a1')$$, '42501', NULL, 'a user of a different restaurant cannot call get_deposits_categorized_as_sales');
SELECT throws_ok($$SELECT * FROM post_card_deposits('82300000-0000-0000-0000-0000000000a1', ARRAY[]::uuid[])$$, '42501', NULL, 'a user of a different restaurant cannot call post_card_deposits');
SELECT set_config('request.jwt.claims', '{"sub":"82300000-0000-0000-0000-000000000003","role":"authenticated"}', true);
SELECT throws_ok($$SELECT * FROM save_sales_posting_settings('82300000-0000-0000-0000-0000000000a1', '2026-03-01', 5)$$, '42501', NULL, 'a staff member cannot call save_sales_posting_settings');
SELECT throws_ok($$SELECT * FROM post_pos_sales_days('82300000-0000-0000-0000-0000000000a1', '2026-03-02', '2026-03-02')$$, '42501', NULL, 'a staff member cannot call post_pos_sales_days');
SELECT throws_ok($$SELECT * FROM approve_pos_sales_day('82300000-0000-0000-0000-0000000000a1', '2026-03-02', 'toast', 0)$$, '42501', NULL, 'a staff member cannot call approve_pos_sales_day');
SELECT throws_ok($$SELECT * FROM save_sales_posting_account('82300000-0000-0000-0000-0000000000a1', 'sales', '', '82300000-0000-0000-0000-000000000040')$$, '42501', NULL, 'a staff member cannot call save_sales_posting_account');
SELECT throws_ok($$SELECT * FROM save_pos_tender_kind('82300000-0000-0000-0000-0000000000a1', 'toast', 'OTHER', 'cash')$$, '42501', NULL, 'a staff member cannot call save_pos_tender_kind');
SELECT throws_ok($$SELECT * FROM add_sales_posting_account('82300000-0000-0000-0000-0000000000a1', 'sales', 'fee')$$, '42501', NULL, 'a staff member cannot call add_sales_posting_account');
SELECT throws_ok($$SELECT * FROM retire_gift_card_redemption_account('82300000-0000-0000-0000-0000000000a1', true)$$, '42501', NULL, 'a staff member cannot call retire_gift_card_redemption_account');
SELECT throws_ok($$SELECT * FROM suggest_sales_posting_accounts('82300000-0000-0000-0000-0000000000a1')$$, '42501', NULL, 'a staff member cannot call suggest_sales_posting_accounts');
SELECT throws_ok($$SELECT * FROM get_pos_tender_names('82300000-0000-0000-0000-0000000000a1')$$, '42501', NULL, 'a staff member cannot call get_pos_tender_names');
SELECT throws_ok($$SELECT * FROM get_deposits_categorized_as_sales('82300000-0000-0000-0000-0000000000a1')$$, '42501', NULL, 'a staff member cannot call get_deposits_categorized_as_sales');
SELECT throws_ok($$SELECT * FROM post_card_deposits('82300000-0000-0000-0000-0000000000a1', ARRAY[]::uuid[])$$, '42501', NULL, 'a staff member cannot call post_card_deposits');
SELECT set_config('request.jwt.claims', '{"role":"anon"}', true);
SELECT throws_ok($$SELECT * FROM save_sales_posting_settings('82300000-0000-0000-0000-0000000000a1', '2026-03-01', 5)$$, '42501', NULL, 'an anonymous caller cannot call save_sales_posting_settings');
SELECT throws_ok($$SELECT * FROM post_pos_sales_days('82300000-0000-0000-0000-0000000000a1', '2026-03-02', '2026-03-02')$$, '42501', NULL, 'an anonymous caller cannot call post_pos_sales_days');
SELECT throws_ok($$SELECT * FROM approve_pos_sales_day('82300000-0000-0000-0000-0000000000a1', '2026-03-02', 'toast', 0)$$, '42501', NULL, 'an anonymous caller cannot call approve_pos_sales_day');
SELECT throws_ok($$SELECT * FROM save_sales_posting_account('82300000-0000-0000-0000-0000000000a1', 'sales', '', '82300000-0000-0000-0000-000000000040')$$, '42501', NULL, 'an anonymous caller cannot call save_sales_posting_account');
SELECT throws_ok($$SELECT * FROM save_pos_tender_kind('82300000-0000-0000-0000-0000000000a1', 'toast', 'OTHER', 'cash')$$, '42501', NULL, 'an anonymous caller cannot call save_pos_tender_kind');
SELECT throws_ok($$SELECT * FROM add_sales_posting_account('82300000-0000-0000-0000-0000000000a1', 'sales', 'fee')$$, '42501', NULL, 'an anonymous caller cannot call add_sales_posting_account');
SELECT throws_ok($$SELECT * FROM retire_gift_card_redemption_account('82300000-0000-0000-0000-0000000000a1', true)$$, '42501', NULL, 'an anonymous caller cannot call retire_gift_card_redemption_account');
SELECT throws_ok($$SELECT * FROM suggest_sales_posting_accounts('82300000-0000-0000-0000-0000000000a1')$$, '42501', NULL, 'an anonymous caller cannot call suggest_sales_posting_accounts');
SELECT throws_ok($$SELECT * FROM get_pos_tender_names('82300000-0000-0000-0000-0000000000a1')$$, '42501', NULL, 'an anonymous caller cannot call get_pos_tender_names');
SELECT throws_ok($$SELECT * FROM get_deposits_categorized_as_sales('82300000-0000-0000-0000-0000000000a1')$$, '42501', NULL, 'an anonymous caller cannot call get_deposits_categorized_as_sales');
SELECT throws_ok($$SELECT * FROM post_card_deposits('82300000-0000-0000-0000-0000000000a1', ARRAY[]::uuid[])$$, '42501', NULL, 'an anonymous caller cannot call post_card_deposits');

SELECT is((SELECT count(*)::int FROM pg_proc WHERE pronamespace = 'public'::regnamespace
  AND proname IN ('_post_pos_sales_day', 'post_due_pos_sales_days', 'pos_sales_day_facts', 'pos_sales_day_tenders', 'build_pos_sales_day_lines', 'card_deposit_lines', '_post_card_deposit', 'post_due_card_deposits')), 8, 'the internal functions exist');
SELECT is((SELECT count(*)::int FROM pg_proc WHERE pronamespace = 'public'::regnamespace
  AND proname IN ('_post_pos_sales_day', 'post_due_pos_sales_days', 'pos_sales_day_facts', 'pos_sales_day_tenders', 'build_pos_sales_day_lines', 'card_deposit_lines', '_post_card_deposit', 'post_due_card_deposits')
  AND (has_function_privilege('authenticated', oid, 'execute') OR has_function_privilege('anon', oid, 'execute'))), 0, 'clients cannot call the internal functions');
SELECT is((SELECT count(*)::int FROM pg_class WHERE relname IN ('sales_posting_settings', 'pos_tender_kinds', 'pos_sales_day_changes', 'pos_sales_days', 'card_deposit_postings') AND relrowsecurity), 5, 'each table has row security');
INSERT INTO auth.users (id, email) VALUES ('82300000-0000-0000-0000-000000000005', 'sales3-accountant@example.com');
INSERT INTO user_restaurants (user_id, restaurant_id, role) VALUES ('82300000-0000-0000-0000-000000000005', '82300000-0000-0000-0000-0000000000a1', 'collaborator_accountant') ON CONFLICT (user_id, restaurant_id) DO UPDATE SET role = 'collaborator_accountant';
SELECT set_config('request.jwt.claims', '{"sub":"82300000-0000-0000-0000-000000000005","role":"authenticated"}', true);
SELECT throws_ok($$SELECT retire_gift_card_redemption_account('82300000-0000-0000-0000-0000000000a1')$$, '42501', NULL, 'only the owner can retire the gift card redemption account');
INSERT INTO sales_posting_settings (restaurant_id, start_date) VALUES ('82300000-0000-0000-0000-0000000000a1', '2026-03-01');
INSERT INTO pos_sales_days (restaurant_id, sale_date, pos_source, status) VALUES ('82300000-0000-0000-0000-0000000000a1', '2026-03-02', 'toast', 'waiting_difference');
SELECT set_config('request.jwt.claims', '{"sub":"82300000-0000-0000-0000-000000000001","role":"authenticated"}', true);
SET LOCAL role TO authenticated;
SELECT is((SELECT count(*)::int FROM pos_sales_days), 1, 'the owner reads the days');
SELECT throws_ok($$INSERT INTO pos_sales_days (restaurant_id, sale_date, pos_source, status) VALUES ('82300000-0000-0000-0000-0000000000a1', '2026-03-03', 'toast', 'posted')$$, '42501', NULL, 'a client cannot write a day');
SELECT throws_ok($$SELECT * FROM pos_sales_day_changes$$, '42501', NULL, 'a client cannot read the queue');
SELECT set_config('request.jwt.claims', '{"sub":"82300000-0000-0000-0000-000000000002","role":"authenticated"}', true);
SELECT is((SELECT count(*)::int FROM pos_sales_days), 0, 'a user of a different restaurant reads no days');
SELECT is((SELECT count(*)::int FROM sales_posting_settings), 0, 'a user of a different restaurant reads no settings');

SELECT * FROM finish();
ROLLBACK;
