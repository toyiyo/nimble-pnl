-- Tests for driver tips, the delivery markup and the register total. Invented data only.
-- Criteria: docs/accounting/packages/02-sales.md
BEGIN;
SELECT plan(13);
SET LOCAL role TO postgres;

INSERT INTO auth.users (id, email) VALUES
  ('82a00000-0000-0000-0000-000000000001', 'sales6-owner@example.com'),
  ('82a00000-0000-0000-0000-000000000002', 'sales6-outsider@example.com'),
  ('82a00000-0000-0000-0000-000000000003', 'sales6-staff@example.com');
INSERT INTO restaurants (id, name, timezone) VALUES
  ('82a00000-0000-0000-0000-0000000000a1', 'Sales Test A6', 'America/Chicago'),
  ('82a00000-0000-0000-0000-0000000000b1', 'Sales Test B6', 'America/Chicago');
INSERT INTO user_restaurants (user_id, restaurant_id, role) VALUES
  ('82a00000-0000-0000-0000-000000000001', '82a00000-0000-0000-0000-0000000000a1', 'owner'), ('82a00000-0000-0000-0000-000000000002', '82a00000-0000-0000-0000-0000000000b1', 'owner'), ('82a00000-0000-0000-0000-000000000003', '82a00000-0000-0000-0000-0000000000a1', 'staff')
ON CONFLICT (user_id, restaurant_id) DO UPDATE SET role = EXCLUDED.role;
DELETE FROM chart_of_accounts WHERE restaurant_id IN ('82a00000-0000-0000-0000-0000000000a1', '82a00000-0000-0000-0000-0000000000b1');
-- The account codes are not the usual codes. The code must not read them.
INSERT INTO chart_of_accounts (id, restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance) VALUES
  ('82a00000-0000-0000-0000-000000000010', '82a00000-0000-0000-0000-0000000000a1', '1000', 'Test Bank Cash', 'asset', 'cash', 'debit'),
  ('82a00000-0000-0000-0000-000000000011', '82a00000-0000-0000-0000-0000000000a1', 'A11', 'Card Payments Receivable', 'asset', 'accounts_receivable', 'debit'),
  ('82a00000-0000-0000-0000-000000000012', '82a00000-0000-0000-0000-0000000000a1', 'A12', 'Undeposited Funds', 'asset', 'cash', 'debit'),
  ('82a00000-0000-0000-0000-000000000013', '82a00000-0000-0000-0000-0000000000a1', 'A13', 'Delivery Partner Receivable', 'asset', 'accounts_receivable', 'debit'),
  ('82a00000-0000-0000-0000-000000000021', '82a00000-0000-0000-0000-0000000000a1', 'L21', 'Sales Tax Payable', 'liability', 'other_liabilities', 'credit'),
  ('82a00000-0000-0000-0000-000000000022', '82a00000-0000-0000-0000-0000000000a1', 'L22', 'Tips Payable', 'liability', 'payroll_liabilities', 'credit'),
  ('82a00000-0000-0000-0000-000000000023', '82a00000-0000-0000-0000-0000000000a1', 'L23', 'Gift Card Liability', 'liability', 'deferred_revenue', 'credit'),
  ('82a00000-0000-0000-0000-000000000040', '82a00000-0000-0000-0000-0000000000a1', 'R40', 'Food Sales', 'revenue', 'food_sales', 'credit'),
  ('82a00000-0000-0000-0000-000000000041', '82a00000-0000-0000-0000-0000000000a1', 'R41', 'Beverage Sales', 'revenue', 'beverage_sales', 'credit'),
  ('82a00000-0000-0000-0000-000000000042', '82a00000-0000-0000-0000-0000000000a1', 'R42', 'Discounts Given', 'revenue', 'other_income', 'debit'),
  ('82a00000-0000-0000-0000-000000000043', '82a00000-0000-0000-0000-0000000000a1', 'R43', 'Refunds & Returns', 'revenue', 'other_income', 'debit'),
  ('82a00000-0000-0000-0000-000000000044', '82a00000-0000-0000-0000-0000000000a1', 'R44', 'Gift Card Redemptions', 'revenue', 'other_income', 'credit'),
  ('82a00000-0000-0000-0000-000000000061', '82a00000-0000-0000-0000-0000000000a1', 'E61', 'Credit Card Fees', 'expense', 'other_expenses', 'debit'),
  ('82a00000-0000-0000-0000-000000000062', '82a00000-0000-0000-0000-0000000000a1', 'E62', 'Cash Over / Short', 'expense', 'other_expenses', 'debit');
INSERT INTO ledger_account_roles (restaurant_id, role, qualifier, account_id) VALUES
  ('82a00000-0000-0000-0000-0000000000a1', 'sales', '', '82a00000-0000-0000-0000-000000000040'),
  ('82a00000-0000-0000-0000-0000000000a1', 'sales', 'Drinks', '82a00000-0000-0000-0000-000000000041'),
  ('82a00000-0000-0000-0000-0000000000a1', 'discounts', '', '82a00000-0000-0000-0000-000000000042'),
  ('82a00000-0000-0000-0000-0000000000a1', 'refunds', '', '82a00000-0000-0000-0000-000000000043'),
  ('82a00000-0000-0000-0000-0000000000a1', 'sales_tax_payable', '', '82a00000-0000-0000-0000-000000000021'),
  ('82a00000-0000-0000-0000-0000000000a1', 'tips_payable', '', '82a00000-0000-0000-0000-000000000022'),
  ('82a00000-0000-0000-0000-0000000000a1', 'gift_card_liability', '', '82a00000-0000-0000-0000-000000000023'),
  ('82a00000-0000-0000-0000-0000000000a1', 'card_receivable', '', '82a00000-0000-0000-0000-000000000011'),
  ('82a00000-0000-0000-0000-0000000000a1', 'cash_receivable', '', '82a00000-0000-0000-0000-000000000012'),
  ('82a00000-0000-0000-0000-0000000000a1', 'delivery_receivable', '', '82a00000-0000-0000-0000-000000000013'),
  ('82a00000-0000-0000-0000-0000000000a1', 'card_fees', '', '82a00000-0000-0000-0000-000000000061'),
  ('82a00000-0000-0000-0000-0000000000a1', 'cash_over_short', '', '82a00000-0000-0000-0000-000000000062');

CREATE FUNCTION pg_temp.sale(d date, ext text, nm text, amt numeric, typ text DEFAULT 'sale', adj text DEFAULT NULL, cat uuid DEFAULT NULL, poscat text DEFAULT NULL, src text DEFAULT 'toast', parent uuid DEFAULT NULL)
RETURNS uuid LANGUAGE sql AS $$
  INSERT INTO unified_sales (restaurant_id, pos_system, external_order_id, external_item_id, item_name, quantity, unit_price, total_price, sale_date, item_type, adjustment_type, category_id, is_categorized, pos_category, parent_sale_id)
  VALUES ('82a00000-0000-0000-0000-0000000000a1', src, 'o-' || d, ext, nm, 1, amt, amt, d, typ, adj, cat, cat IS NOT NULL, poscat, parent) RETURNING id $$;
CREATE FUNCTION pg_temp.pay(d date, guid text, typ text, amt numeric, tip numeric DEFAULT 0, st text DEFAULT 'CAPTURED')
RETURNS void LANGUAGE sql AS $$
  INSERT INTO toast_payments (restaurant_id, toast_payment_guid, toast_order_guid, payment_type, amount, tip_amount, payment_date, payment_status, raw_json)
  VALUES ('82a00000-0000-0000-0000-0000000000a1', guid, 'o-' || d, typ, amt, tip, d, st, '{}') $$;
CREATE FUNCTION pg_temp.post(d date) RETURNS text LANGUAGE sql AS $$
  SELECT string_agg(status, ',') FROM post_pos_sales_days('82a00000-0000-0000-0000-0000000000a1', d, d) $$;
CREATE FUNCTION pg_temp.active(d date) RETURNS SETOF journal_entries LANGUAGE sql AS $$
  SELECT * FROM journal_entries WHERE restaurant_id = '82a00000-0000-0000-0000-0000000000a1' AND reference_type = 'pos_sales_day'
    AND reference_key LIKE d || ':%' AND reversed_by_entry_id IS NULL AND reverses_entry_id IS NULL $$;
-- The debit and the credit of one account in the active entry of a day.
CREATE FUNCTION pg_temp.dr(d date, a text) RETURNS numeric LANGUAGE sql AS $$
  SELECT COALESCE(sum(l.debit_amount), 0) FROM pg_temp.active(d) e JOIN journal_entry_lines l ON l.journal_entry_id = e.id
  WHERE l.account_id = ('82a00000-0000-0000-0000-0000000000' || a)::uuid $$;
CREATE FUNCTION pg_temp.cr(d date, a text) RETURNS numeric LANGUAGE sql AS $$
  SELECT COALESCE(sum(l.credit_amount), 0) FROM pg_temp.active(d) e JOIN journal_entry_lines l ON l.journal_entry_id = e.id
  WHERE l.account_id = ('82a00000-0000-0000-0000-0000000000' || a)::uuid $$;
SELECT set_config('request.jwt.claims', '{"sub":"82a00000-0000-0000-0000-000000000001","role":"authenticated"}', true);
SELECT save_sales_posting_settings('82a00000-0000-0000-0000-0000000000a1', '2026-06-01', 0);


SELECT is(_focus_is_fee_item('Dispatch Tip - Driver'), true, 'the Focus import takes the driver tip out of the sales');
-- One day on Focus and one on Toast with the same lines
SELECT pg_temp.sale('2026-07-01', 'f1', 'Pretzel', 50, src => 'focus');
SELECT pg_temp.sale('2026-07-01', 'f2', 'Dispatch Tip - Driver', 5, 'other', 'fee', src => 'focus');
SELECT pg_temp.sale('2026-07-01', 'f3', 'RailsUpcharge', 3, 'other', 'fee', src => 'focus');
SELECT pg_temp.sale('2026-07-01', 'f4', 'Sales Tax', 4, 'tax', 'tax', src => 'focus');
INSERT INTO focus_orders (restaurant_id, business_date, focus_check_id, total, opened_at_local, closed_at_local) VALUES ('82a00000-0000-0000-0000-0000000000a1', '2026-07-01', 'c1', 62, '07/01/2026 10:00:00', '07/01/2026 10:05:00');
INSERT INTO focus_payments (restaurant_id, business_date, focus_check_id, payment_key, name, amount) VALUES ('82a00000-0000-0000-0000-0000000000a1', '2026-07-01', 'c1', '1', 'Visa', 62);
SELECT is(pg_temp.post('2026-07-01'), 'posted', 'the Focus day posts');
SELECT is(pg_temp.cr('2026-07-01', '22'), 5.00, 'the driver tip is owed, not revenue');
SELECT is(pg_temp.cr('2026-07-01', '40'), 53.00, 'the delivery markup uses the Sales account by default');
SELECT pg_temp.sale('2026-07-02', 't1', 'Rails Upcharge', 3, cat => '82a00000-0000-0000-0000-000000000040');
SELECT pg_temp.pay('2026-07-02', 'x1', 'CASH', 3);
INSERT INTO chart_of_accounts (id, restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance) VALUES ('82a00000-0000-0000-0000-000000000045', '82a00000-0000-0000-0000-0000000000a1', 'R45', 'Delivery Markup', 'revenue', 'other_income', 'credit');
SELECT save_sales_posting_account('82a00000-0000-0000-0000-0000000000a1', 'sales', 'delivery_markup', '82a00000-0000-0000-0000-000000000045');
SELECT is(pg_temp.post('2026-07-02'), 'posted', 'the Toast day posts');
SELECT is(pg_temp.cr('2026-07-02', '45'), 3.00, 'the markup of Toast uses the account of its own type');
SELECT is(pg_temp.post('2026-07-01'), 'posted', 'the Focus day posts again');
SELECT is(pg_temp.cr('2026-07-01', '45'), 3.00, 'the markup of Focus uses the same account');
SELECT ok(EXISTS (SELECT 1 FROM suggest_sales_posting_accounts('82a00000-0000-0000-0000-0000000000a1') WHERE qualifier = 'delivery_markup'), 'the owner can choose the account');
-- The control total of the register
SELECT is((SELECT register_total || ':' || our_total FROM pos_sales_days WHERE restaurant_id = '82a00000-0000-0000-0000-0000000000a1' AND sale_date = '2026-07-01'), '62.00:62.00', 'the day shows the register total and our total');
SELECT is((SELECT register_total FROM pos_sales_days WHERE restaurant_id = '82a00000-0000-0000-0000-0000000000a1' AND sale_date = '2026-07-02'), NULL, 'a day with no register total shows none');
UPDATE focus_orders SET total = 70 WHERE restaurant_id = '82a00000-0000-0000-0000-0000000000a1';
SELECT is(pg_temp.post('2026-07-01'), 'posted', 'a different register total does not stop the day');
SELECT is((SELECT register_total - our_total FROM pos_sales_days WHERE restaurant_id = '82a00000-0000-0000-0000-0000000000a1' AND sale_date = '2026-07-01'), 8.00, 'the day shows the difference with the register');

SELECT * FROM finish();
ROLLBACK;
