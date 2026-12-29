-- Tests for the change of a cash payment, and for a Toast order that is paid on a
-- different day. Invented data only. Criteria: docs/accounting/packages/02-sales.md
BEGIN;
SELECT plan(68);
SET LOCAL role TO postgres;
INSERT INTO auth.users (id, email) VALUES
  ('82f00000-0000-0000-0000-000000000001', 'sales15-owner@example.com'),
  ('82f00000-0000-0000-0000-000000000002', 'sales15-outsider@example.com'),
  ('82f00000-0000-0000-0000-000000000003', 'sales15-staff@example.com');
INSERT INTO restaurants (id, name, timezone) VALUES
  ('82f00000-0000-0000-0000-0000000000a1', 'Sales Test A15', 'America/Chicago'),
  ('82f00000-0000-0000-0000-0000000000b1', 'Sales Test B15', 'America/Chicago');
INSERT INTO user_restaurants (user_id, restaurant_id, role) VALUES
  ('82f00000-0000-0000-0000-000000000001', '82f00000-0000-0000-0000-0000000000a1', 'owner'), ('82f00000-0000-0000-0000-000000000002', '82f00000-0000-0000-0000-0000000000b1', 'owner'), ('82f00000-0000-0000-0000-000000000003', '82f00000-0000-0000-0000-0000000000a1', 'staff')
ON CONFLICT (user_id, restaurant_id) DO UPDATE SET role = EXCLUDED.role;
DELETE FROM chart_of_accounts WHERE restaurant_id IN ('82f00000-0000-0000-0000-0000000000a1', '82f00000-0000-0000-0000-0000000000b1');
-- The account codes are not the usual codes. The code must not read them.
INSERT INTO chart_of_accounts (id, restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance) VALUES
  ('82f00000-0000-0000-0000-000000000010', '82f00000-0000-0000-0000-0000000000a1', '1000', 'Test Bank Cash', 'asset', 'cash', 'debit'),
  ('82f00000-0000-0000-0000-000000000011', '82f00000-0000-0000-0000-0000000000a1', 'A11', 'Card Payments Receivable', 'asset', 'accounts_receivable', 'debit'),
  ('82f00000-0000-0000-0000-000000000012', '82f00000-0000-0000-0000-0000000000a1', 'A12', 'Undeposited Funds', 'asset', 'cash', 'debit'),
  ('82f00000-0000-0000-0000-000000000013', '82f00000-0000-0000-0000-0000000000a1', 'A13', 'Delivery Partner Receivable', 'asset', 'accounts_receivable', 'debit'),
  ('82f00000-0000-0000-0000-000000000021', '82f00000-0000-0000-0000-0000000000a1', 'L21', 'Sales Tax Payable', 'liability', 'other_liabilities', 'credit'),
  ('82f00000-0000-0000-0000-000000000022', '82f00000-0000-0000-0000-0000000000a1', 'L22', 'Tips Payable', 'liability', 'payroll_liabilities', 'credit'),
  ('82f00000-0000-0000-0000-000000000023', '82f00000-0000-0000-0000-0000000000a1', 'L23', 'Gift Card Liability', 'liability', 'deferred_revenue', 'credit'),
  ('82f00000-0000-0000-0000-000000000024', '82f00000-0000-0000-0000-0000000000a1', 'L24', 'Customer Deposits', 'liability', 'deferred_revenue', 'credit'),
  ('82f00000-0000-0000-0000-000000000014', '82f00000-0000-0000-0000-0000000000a1', 'A14', 'Customer Receivable', 'asset', 'accounts_receivable', 'debit'),
  ('82f00000-0000-0000-0000-000000000040', '82f00000-0000-0000-0000-0000000000a1', 'R40', 'Food Sales', 'revenue', 'food_sales', 'credit'),
  ('82f00000-0000-0000-0000-000000000041', '82f00000-0000-0000-0000-0000000000a1', 'R41', 'Beverage Sales', 'revenue', 'beverage_sales', 'credit'),
  ('82f00000-0000-0000-0000-000000000042', '82f00000-0000-0000-0000-0000000000a1', 'R42', 'Discounts Given', 'revenue', 'other_income', 'debit'),
  ('82f00000-0000-0000-0000-000000000043', '82f00000-0000-0000-0000-0000000000a1', 'R43', 'Refunds & Returns', 'revenue', 'other_income', 'debit'),
  ('82f00000-0000-0000-0000-000000000044', '82f00000-0000-0000-0000-0000000000a1', 'R44', 'Gift Card Redemptions', 'revenue', 'other_income', 'credit'),
  ('82f00000-0000-0000-0000-000000000061', '82f00000-0000-0000-0000-0000000000a1', 'E61', 'Credit Card Fees', 'expense', 'other_expenses', 'debit'),
  ('82f00000-0000-0000-0000-000000000062', '82f00000-0000-0000-0000-0000000000a1', 'E62', 'Cash Over / Short', 'expense', 'other_expenses', 'debit');
INSERT INTO ledger_account_roles (restaurant_id, role, qualifier, account_id) VALUES
  ('82f00000-0000-0000-0000-0000000000a1', 'sales', '', '82f00000-0000-0000-0000-000000000040'),
  ('82f00000-0000-0000-0000-0000000000a1', 'discounts', '', '82f00000-0000-0000-0000-000000000042'),
  ('82f00000-0000-0000-0000-0000000000a1', 'refunds', '', '82f00000-0000-0000-0000-000000000043'),
  ('82f00000-0000-0000-0000-0000000000a1', 'sales_tax_payable', '', '82f00000-0000-0000-0000-000000000021'),
  ('82f00000-0000-0000-0000-0000000000a1', 'tips_payable', '', '82f00000-0000-0000-0000-000000000022'),
  ('82f00000-0000-0000-0000-0000000000a1', 'gift_card_liability', '', '82f00000-0000-0000-0000-000000000023'),
  ('82f00000-0000-0000-0000-0000000000a1', 'card_receivable', '', '82f00000-0000-0000-0000-000000000011'),
  ('82f00000-0000-0000-0000-0000000000a1', 'cash_receivable', '', '82f00000-0000-0000-0000-000000000012'),
  ('82f00000-0000-0000-0000-0000000000a1', 'delivery_receivable', '', '82f00000-0000-0000-0000-000000000013'),
  ('82f00000-0000-0000-0000-0000000000a1', 'card_fees', '', '82f00000-0000-0000-0000-000000000061'),
  ('82f00000-0000-0000-0000-0000000000a1', 'cash_over_short', '', '82f00000-0000-0000-0000-000000000062');

CREATE FUNCTION pg_temp.sale(d date, ext text, nm text, amt numeric, typ text DEFAULT 'sale', src text DEFAULT 'toast')
RETURNS void LANGUAGE sql AS $$
  INSERT INTO unified_sales (restaurant_id, pos_system, external_order_id, external_item_id, item_name, quantity, unit_price, total_price, sale_date, item_type, adjustment_type)
  VALUES ('82f00000-0000-0000-0000-0000000000a1', src, 'x-' || ext, ext, nm, 1, amt, amt, d, typ, NULLIF(typ, 'sale')) $$;
-- One Focus check with its sale and tax. The total is the sale plus the tax.
CREATE FUNCTION pg_temp.chk(d date, c text, sale numeric, tax numeric DEFAULT 0) RETURNS void LANGUAGE sql AS $$
  INSERT INTO focus_orders (restaurant_id, business_date, focus_check_id, total, tax_amount) VALUES ('82f00000-0000-0000-0000-0000000000a1', d, c, sale + tax, tax);
  SELECT pg_temp.sale(d, d || c || '_i', 'Pretzel', sale, src => 'focus');
  SELECT pg_temp.sale(d, d || c || '_t', 'Sales Tax', tax, 'tax', 'focus') WHERE tax <> 0 $$;
CREATE FUNCTION pg_temp.fpay(d date, c text, k text, nm text, amt numeric, tip numeric DEFAULT 0) RETURNS void LANGUAGE sql AS $$
  INSERT INTO focus_payments (restaurant_id, business_date, focus_check_id, payment_key, name, amount, tip) VALUES ('82f00000-0000-0000-0000-0000000000a1', d, c, k, nm, amt, tip) $$;
CREATE FUNCTION pg_temp.ord(g text, d date, void boolean DEFAULT false) RETURNS void LANGUAGE sql AS $$
  INSERT INTO toast_orders (restaurant_id, toast_order_guid, toast_restaurant_guid, order_date, raw_json) VALUES ('82f00000-0000-0000-0000-0000000000a1', g, 'r', d, jsonb_build_object('voided', void)) $$;
CREATE FUNCTION pg_temp.pay(g text, guid text, d date, typ text, amt numeric, tip numeric DEFAULT 0, st text DEFAULT 'CAPTURED') RETURNS void LANGUAGE sql AS $$
  INSERT INTO toast_payments (restaurant_id, toast_payment_guid, toast_order_guid, payment_type, amount, tip_amount, payment_date, payment_status, raw_json)
  VALUES ('82f00000-0000-0000-0000-0000000000a1', guid, g, typ, amt, tip, d, st, '{}') $$;
CREATE FUNCTION pg_temp.st(d date) RETURNS text LANGUAGE sql AS $$
  SELECT status FROM pos_sales_days WHERE restaurant_id = '82f00000-0000-0000-0000-0000000000a1' AND sale_date = d $$;
CREATE FUNCTION pg_temp.diff(d date) RETURNS numeric LANGUAGE sql AS $$
  SELECT difference FROM pos_sales_days WHERE restaurant_id = '82f00000-0000-0000-0000-0000000000a1' AND sale_date = d $$;
CREATE FUNCTION pg_temp.bal(a text) RETURNS numeric LANGUAGE sql AS $$
  SELECT COALESCE(sum(l.debit_amount - l.credit_amount), 0) FROM journal_entry_lines l WHERE l.account_id = ('82f00000-0000-0000-0000-0000000000' || a)::uuid $$;
CREATE FUNCTION pg_temp.marks(d date) RETURNS boolean LANGUAGE sql AS $$
  SELECT EXISTS (SELECT 1 FROM pos_sales_day_changes WHERE restaurant_id = '82f00000-0000-0000-0000-0000000000a1' AND sale_date = d) $$;
CREATE FUNCTION pg_temp.clear() RETURNS void LANGUAGE sql AS $$
  DELETE FROM pos_sales_day_changes WHERE restaurant_id = '82f00000-0000-0000-0000-0000000000a1' $$;
CREATE FUNCTION pg_temp.post(d date) RETURNS text LANGUAGE sql AS $$
  SELECT string_agg(status, ',') FROM post_pos_sales_days('82f00000-0000-0000-0000-0000000000a1', d, d) $$;
CREATE FUNCTION pg_temp.active(d date) RETURNS SETOF journal_entries LANGUAGE sql AS $$
  SELECT * FROM journal_entries WHERE restaurant_id = '82f00000-0000-0000-0000-0000000000a1' AND reference_type = 'pos_sales_day'
    AND reference_key LIKE d || ':%' AND reversed_by_entry_id IS NULL AND reverses_entry_id IS NULL $$;
-- The debit and the credit of one account in the active entry of a day.
CREATE FUNCTION pg_temp.dr(d date, a text) RETURNS numeric LANGUAGE sql AS $$
  SELECT COALESCE(sum(l.debit_amount), 0) FROM pg_temp.active(d) e JOIN journal_entry_lines l ON l.journal_entry_id = e.id
  WHERE l.account_id = ('82f00000-0000-0000-0000-0000000000' || a)::uuid $$;
CREATE FUNCTION pg_temp.cr(d date, a text) RETURNS numeric LANGUAGE sql AS $$
  SELECT COALESCE(sum(l.credit_amount), 0) FROM pg_temp.active(d) e JOIN journal_entry_lines l ON l.journal_entry_id = e.id
  WHERE l.account_id = ('82f00000-0000-0000-0000-0000000000' || a)::uuid $$;
SELECT set_config('request.jwt.claims', '{"sub":"82f00000-0000-0000-0000-000000000001","role":"authenticated"}', true);
SELECT save_sales_posting_settings('82f00000-0000-0000-0000-0000000000a1', '2026-06-01', 0);

-- ---------------------------------------------------------------------------
-- Focus: the change goes back to the customer
-- ---------------------------------------------------------------------------
SELECT pg_temp.chk('2026-06-01', 'c1', 6.00, 0.50);
SELECT pg_temp.fpay('2026-06-01', 'c1', '1', '$10', 10);
SELECT is(pg_temp.post('2026-06-01'), 'posted', 'cash with change: the day posts');
SELECT is(pg_temp.diff('2026-06-01'), 0.00, 'cash with change: the difference is zero');
SELECT is(pg_temp.dr('2026-06-01', '12'), 6.50, 'cash to deposit is the check, not the bill that the customer gave');

SELECT is((SELECT array_agg(default_pos_tender_kind(n) ORDER BY o) FROM unnest(ARRAY['Next $1','Next $20','Tender Even','$5','Cash','Next Day Pay','Legal Tender Event']) WITH ORDINALITY x(n, o)),
  ARRAY['cash','cash','cash','cash','cash',NULL,NULL], 'the names of the cash buttons are cash');
SELECT pg_temp.chk('2026-06-02', 'c1', 6.25);
SELECT pg_temp.fpay('2026-06-02', 'c1', '1', 'Next $1', 7);
SELECT pg_temp.chk('2026-06-02', 'c2', 8.10);
SELECT pg_temp.fpay('2026-06-02', 'c2', '1', 'Tender Even', 8.10);
SELECT is(pg_temp.post('2026-06-02'), 'posted', 'the cash buttons need no choice of the owner');
SELECT is(pg_temp.dr('2026-06-02', '12'), 14.35, 'the change of each check is separate');

SELECT pg_temp.chk('2026-06-03', 'c1', 18.00);
SELECT pg_temp.fpay('2026-06-03', 'c1', '1', 'Redeem Gift Crd', 5);
SELECT pg_temp.fpay('2026-06-03', 'c1', '2', '$20', 20);
SELECT is(pg_temp.post('2026-06-03'), 'posted', 'gift card and cash: the day posts');
SELECT is(pg_temp.dr('2026-06-03', '23'), 5.00, 'gift card and cash: the gift card keeps its amount');
SELECT is(pg_temp.dr('2026-06-03', '12'), 13.00, 'gift card and cash: the change comes from the cash');

SELECT pg_temp.chk('2026-06-04', 'c1', 20.00);
SELECT pg_temp.sale('2026-06-04', 'c1_tip', 'Tip - Visa', 4, 'tip', 'focus');
SELECT pg_temp.fpay('2026-06-04', 'c1', '1', 'Visa', 14, 4);
SELECT pg_temp.fpay('2026-06-04', 'c1', '2', '$5', 5);
SELECT pg_temp.fpay('2026-06-04', 'c1', '3', '$10', 10);
SELECT is(pg_temp.post('2026-06-04'), 'posted', 'a card tip is not change');
SELECT is(pg_temp.dr('2026-06-04', '12'), 10.00, 'two bills on one check: one change');
SELECT is(pg_temp.dr('2026-06-04', '11'), 14.00, 'the card keeps its amount and its tip');

SELECT pg_temp.chk('2026-06-05', 'c1', 20.00);
SELECT pg_temp.fpay('2026-06-05', 'c1', '1', 'Visa', 25);
SELECT is(pg_temp.post('2026-06-05'), 'waiting_difference', 'a card over-payment waits');
SELECT is(pg_temp.diff('2026-06-05'), 5.00, 'a card over-payment shows in full');
SELECT pg_temp.chk('2026-06-06', 'c1', 20.00);
SELECT pg_temp.fpay('2026-06-06', 'c1', '1', 'Visa', 25);
SELECT pg_temp.fpay('2026-06-06', 'c1', '2', '$5', 5);
SELECT pg_temp.post('2026-06-06');
SELECT is(pg_temp.diff('2026-06-06'), 5.00, 'the change is never more than the cash of the check');

SELECT pg_temp.chk('2026-06-07', 'c1', 20.00);
SELECT pg_temp.fpay('2026-06-07', 'c1', '1', 'Cash', 17);
SELECT pg_temp.chk('2026-06-07', 'c2', 6.00);
SELECT pg_temp.fpay('2026-06-07', 'c2', '1', '$10', 10);
SELECT is(pg_temp.post('2026-06-07'), 'waiting_difference', 'a cash shortage waits');
SELECT is(pg_temp.diff('2026-06-07'), -3.00, 'the change of one check does not hide the shortage of a different check');

-- A cash refund, and a check with a total of zero
SELECT pg_temp.chk('2026-06-08', 'c1', 30.00);
SELECT pg_temp.fpay('2026-06-08', 'c1', '1', 'Cash', 30);
SELECT pg_temp.chk('2026-06-08', 'c2', -8.00);
SELECT pg_temp.fpay('2026-06-08', 'c2', '1', 'Cash', -8);
SELECT is(pg_temp.post('2026-06-08'), 'posted', 'a cash refund is not change');
SELECT is(pg_temp.dr('2026-06-08', '12'), 22.00, 'a cash refund reduces the cash to deposit');
INSERT INTO focus_orders (restaurant_id, business_date, focus_check_id, total) VALUES ('82f00000-0000-0000-0000-0000000000a1', '2026-06-09', 'c1', 0);
SELECT pg_temp.sale('2026-06-09', 'c1_i', 'Pretzel', 9, src => 'focus');
SELECT pg_temp.fpay('2026-06-09', 'c1', '1', 'Cash', 9);
SELECT is(pg_temp.post('2026-06-09'), 'posted', 'a check with no total, before the register correction: the cash is for its lines');
INSERT INTO focus_connections (restaurant_id, store_id, is_active, check_rule_from) VALUES ('82f00000-0000-0000-0000-0000000000a1', 'invented-1', true, '2026-06-10');
SELECT pg_temp.chk('2026-06-10', 'c1', 12.00);
SELECT pg_temp.fpay('2026-06-10', 'c1', '1', '$20', 20);
INSERT INTO focus_orders (restaurant_id, business_date, focus_check_id, total) VALUES ('82f00000-0000-0000-0000-0000000000a1', '2026-06-10', 'c2', 0);
SELECT pg_temp.fpay('2026-06-10', 'c2', '1', '$5', 5);
SELECT is(pg_temp.post('2026-06-10'), 'posted', 'a check with a total of zero, after the register correction: all the cash goes back');
SELECT is(pg_temp.dr('2026-06-10', '12'), 12.00, 'the check with a total of zero leaves no cash');

-- The owner can say that a cash name is a card. Then it gives no change.
SELECT save_pos_tender_kind('82f00000-0000-0000-0000-0000000000a1', 'focus', 'Tender Even', 'card');
SELECT pg_temp.chk('2026-06-11', 'c1', 8.00);
SELECT pg_temp.fpay('2026-06-11', 'c1', '1', 'Tender Even', 9);
SELECT pg_temp.post('2026-06-11');
SELECT is(pg_temp.diff('2026-06-11'), 1.00, 'the choice of the owner wins over the default');

-- The card deposit match reads the same card money as the entry
SELECT is((SELECT expected_amount FROM deposit_match_source_focus('82f00000-0000-0000-0000-0000000000a1', '2026-06-04', '2026-06-04', '{"card_tender_names":["Visa"]}')),
  pg_temp.dr('2026-06-04', '11'), 'Focus: the deposit match agrees with the card money of the entry');

-- ---------------------------------------------------------------------------
-- Toast: paid before the order day
-- ---------------------------------------------------------------------------
SELECT pg_temp.ord('p1', '2026-07-08');
SELECT pg_temp.pay('p1', 'pp1', '2026-07-03', 'CREDIT', 108, 10);
SELECT pg_temp.sale('2026-07-03', 'pp1_tip', 'Tip - CREDIT', 10, 'tip');
SELECT pg_temp.sale('2026-07-08', 'p1_i', 'Party tray', 100);
SELECT pg_temp.sale('2026-07-08', 'p1_t', 'Sales Tax', 8, 'tax');
SELECT is(pg_temp.post('2026-07-03'), 'waiting_setup', 'a prepaid order needs the account for customer deposits');
SELECT matches((SELECT message FROM pos_sales_days WHERE restaurant_id = '82f00000-0000-0000-0000-0000000000a1' AND sale_date = '2026-07-03'), 'account: customer_deposits', 'the message names the account');
SELECT results_eq($$SELECT role, allowed_types[1], suggested_account_id FROM suggest_sales_posting_accounts('82f00000-0000-0000-0000-0000000000a1') WHERE role LIKE 'customer_%' ORDER BY role$$,
  $$VALUES ('customer_deposits', 'liability', '82f00000-0000-0000-0000-000000000024'::uuid), ('customer_receivable', 'asset', '82f00000-0000-0000-0000-000000000014'::uuid)$$, 'the Accounts tab suggests the two accounts');
SELECT save_sales_posting_account('82f00000-0000-0000-0000-0000000000a1', 'customer_deposits', '', '82f00000-0000-0000-0000-000000000024');
SELECT save_sales_posting_account('82f00000-0000-0000-0000-0000000000a1', 'customer_receivable', '', '82f00000-0000-0000-0000-000000000014');
SELECT is(pg_temp.post('2026-07-03'), 'posted', 'prepaid: the payment day posts');
SELECT is(pg_temp.diff('2026-07-03'), 0.00, 'prepaid: the payment day has no difference');
SELECT is(pg_temp.dr('2026-07-03', '11'), 118.00, 'prepaid: the card money stays on the payment day');
SELECT is(pg_temp.cr('2026-07-03', '24'), 108.00, 'prepaid: the store owes the order to the customer');
SELECT is(pg_temp.cr('2026-07-03', '22'), 10.00, 'prepaid: the tip stays on the payment day');
SELECT is((SELECT expected_amount FROM deposit_match_source_toast('82f00000-0000-0000-0000-0000000000a1', '2026-07-03', '2026-07-03', '{"card_payment_type":"CREDIT"}')),
  pg_temp.dr('2026-07-03', '11'), 'prepaid: the deposit match agrees with the card money of the payment day');
SELECT is(pg_temp.post('2026-07-08'), 'posted', 'prepaid: the order day posts');
SELECT is(pg_temp.diff('2026-07-08'), 0.00, 'prepaid: the order day has no difference');
SELECT is(pg_temp.dr('2026-07-08', '24'), 108.00, 'prepaid: the order day uses the deposit');
SELECT is(pg_temp.dr('2026-07-08', '11'), 0.00, 'prepaid: the order day has no card money');
SELECT is(pg_temp.cr('2026-07-08', '40'), 100.00, 'prepaid: the sale is on the order day');
SELECT is(pg_temp.bal('24'), 0.00, 'prepaid: the customer deposits go back to zero');

-- Paid after the order day
SELECT pg_temp.ord('l1', '2026-07-10');
SELECT pg_temp.sale('2026-07-10', 'l1_i', 'Party tray', 50);
SELECT is(pg_temp.post('2026-07-10'), 'waiting_difference', 'an open order with no payment shows');
SELECT is(pg_temp.diff('2026-07-10'), -50.00, 'an open order with no payment is missing money');
SELECT pg_temp.clear();
SELECT pg_temp.pay('l1', 'lp1', '2026-07-12', 'CASH', 50);
SELECT ok(pg_temp.marks('2026-07-10') AND pg_temp.marks('2026-07-12'), 'a new payment makes both days due');
SELECT is(pg_temp.post('2026-07-10') || ',' || pg_temp.post('2026-07-12'), 'posted,posted', 'paid later: the two days post');
SELECT is(abs(pg_temp.diff('2026-07-10')) + abs(pg_temp.diff('2026-07-12')), 0.00, 'paid later: no difference on the two days');
SELECT is(pg_temp.dr('2026-07-10', '14'), 50.00, 'paid later: the customer owes the order');
SELECT is(pg_temp.bal('14'), 0.00, 'paid later: the payment clears the customer');

-- A payment with no money moves nothing. A void order moves nothing.
SELECT pg_temp.ord('n1', '2026-07-15');
SELECT pg_temp.sale('2026-07-15', 'n1_i', 'Party tray', 30);
SELECT pg_temp.pay('n1', 'np1', '2026-07-14', 'CREDIT', 30, 0, 'DENIED');
SELECT pg_temp.post('2026-07-15');
SELECT is(pg_temp.diff('2026-07-15'), -30.00, 'a denied payment is not a deposit');

SELECT pg_temp.ord('v1', '2026-07-20');
SELECT pg_temp.sale('2026-07-20', 'v1_i', 'Party tray', 70);
SELECT pg_temp.pay('v1', 'vp1', '2026-07-18', 'CREDIT', 70);
SELECT is(pg_temp.post('2026-07-18') || ',' || pg_temp.post('2026-07-20'), 'posted,posted', 'a prepaid order posts before its void');
SELECT pg_temp.clear();
UPDATE toast_orders SET synced_at = now(), raw_json = '{"voided": false, "note": 1}' WHERE restaurant_id = '82f00000-0000-0000-0000-0000000000a1' AND toast_order_guid = 'v1';
SELECT ok(NOT pg_temp.marks('2026-07-18') AND NOT pg_temp.marks('2026-07-20'), 'a sync of the same order makes no day due');
UPDATE toast_orders SET raw_json = '{"voided": true}' WHERE restaurant_id = '82f00000-0000-0000-0000-0000000000a1' AND toast_order_guid = 'v1';
SELECT ok(pg_temp.marks('2026-07-18') AND pg_temp.marks('2026-07-20'), 'a void makes both days due');
DELETE FROM unified_sales WHERE restaurant_id = '82f00000-0000-0000-0000-0000000000a1' AND external_item_id = 'v1_i';
SELECT pg_temp.post('2026-07-18'); SELECT pg_temp.post('2026-07-20');
SELECT is(pg_temp.st('2026-07-18') || ',' || pg_temp.st('2026-07-20'), 'waiting_difference,empty', 'after the void, the payment day waits for a person');
SELECT is(pg_temp.diff('2026-07-18'), 70.00, 'the money of a void order needs a person');
SELECT is(pg_temp.diff('2026-07-20'), 0.00, 'the day of the void order has no difference');

-- Toast moves the order to a different day
SELECT pg_temp.clear();
UPDATE toast_orders SET order_date = '2026-07-09' WHERE restaurant_id = '82f00000-0000-0000-0000-0000000000a1' AND toast_order_guid = 'p1';
SELECT ok(pg_temp.marks('2026-07-03') AND pg_temp.marks('2026-07-08') AND pg_temp.marks('2026-07-09'), 'a new order day makes the three days due');
SELECT pg_temp.clear();
UPDATE toast_payments SET synced_at = now() WHERE restaurant_id = '82f00000-0000-0000-0000-0000000000a1' AND toast_payment_guid = 'pp1';
SELECT ok(NOT pg_temp.marks('2026-07-03') AND NOT pg_temp.marks('2026-07-09'), 'a sync of the same payment makes no day due');
DELETE FROM toast_payments WHERE restaurant_id = '82f00000-0000-0000-0000-0000000000a1' AND toast_payment_guid = 'pp1';
SELECT ok(pg_temp.marks('2026-07-03') AND pg_temp.marks('2026-07-09'), 'a deleted payment makes both days due');
SELECT pg_temp.clear();
DELETE FROM toast_orders WHERE restaurant_id = '82f00000-0000-0000-0000-0000000000a1' AND toast_order_guid = 'l1';
SELECT ok(pg_temp.marks('2026-07-10') AND pg_temp.marks('2026-07-12'), 'a deleted order makes both days due');

-- ---------------------------------------------------------------------------
-- Toast: a gift card payment stays AUTHORIZED
-- ---------------------------------------------------------------------------
INSERT INTO toast_orders (restaurant_id, toast_order_guid, toast_restaurant_guid, order_date, raw_json) VALUES ('82f00000-0000-0000-0000-0000000000a1', 'g1', 'r', '2026-07-25', '{}');
INSERT INTO toast_order_items (restaurant_id, toast_order_id, toast_order_guid, toast_item_guid, item_name, quantity, unit_price, total_price, is_voided)
  SELECT restaurant_id, id, 'g1', 'gi1', 'Pretzel', 1, 25, 25, false FROM toast_orders WHERE restaurant_id = '82f00000-0000-0000-0000-0000000000a1' AND toast_order_guid = 'g1';
SELECT pg_temp.pay('g1', 'gp1', '2026-07-25', 'GIFTCARD', 25, 3, 'AUTHORIZED');
SELECT pg_temp.pay('g1', 'gp2', '2026-07-25', 'CREDIT', 99, 9, 'AUTHORIZED');
SELECT sync_toast_to_unified_sales('82f00000-0000-0000-0000-0000000000a1', '2026-07-25', '2026-07-25');
SELECT is((SELECT sum(total_price) FROM unified_sales WHERE restaurant_id = '82f00000-0000-0000-0000-0000000000a1' AND sale_date = '2026-07-25' AND adjustment_type = 'tip'), 3.00, 'the tip of a gift card counts, the tip of an open card does not');
SELECT is(pg_temp.post('2026-07-25'), 'posted', 'a gift card payment pays its order');
SELECT is(pg_temp.dr('2026-07-25', '23'), 28.00, 'the gift card liability goes down by the payment and its tip');
SELECT is(pg_temp.dr('2026-07-25', '11'), 0.00, 'a card that is only authorized is not card money');

-- The start of sales posting finds a payment day that has no sale. A closed month
-- also gets its side, so no entry is alone with no message.
SELECT pg_temp.ord('s1', '2026-05-20');
SELECT pg_temp.sale('2026-05-20', 's1_i', 'Party tray', 60);
SELECT pg_temp.pay('s1', 'sp1', '2026-05-15', 'CREDIT', 60);
SELECT pg_temp.clear();
SELECT save_sales_posting_settings('82f00000-0000-0000-0000-0000000000a1', '2026-05-01', 0);
SELECT ok(pg_temp.marks('2026-05-15') AND pg_temp.marks('2026-05-20'), 'an earlier start makes the payment day due, also with no sale on it');
SELECT is(pg_temp.post('2026-05-15') || ',' || pg_temp.post('2026-05-20'), 'posted,posted', 'the two days post');
SELECT is(pg_temp.dr('2026-05-15', '11'), 60.00, 'a day with only a prepaid order has its card money');

-- A refund check with a positive cash row: the feed is not clear, so it shows
SELECT pg_temp.chk('2026-06-12', 'c1', -8.00);
SELECT pg_temp.fpay('2026-06-12', 'c1', '1', 'Cash', 8);
SELECT pg_temp.post('2026-06-12');
SELECT is(pg_temp.diff('2026-06-12'), 16.00, 'a refund check gives no cash change');
SELECT ok((SELECT detail FROM ledger_close_checks('82f00000-0000-0000-0000-0000000000a1', ARRAY['2026-06-01']::date[]) WHERE check_key = 'clearing_accounts') !~ 'Customer Deposits'
  AND EXISTS (SELECT 1 FROM ledger_close_checks('82f00000-0000-0000-0000-0000000000a1', ARRAY['2026-07-01']::date[]) WHERE check_key = 'clearing_accounts' AND detail ~ 'Customer Deposits'), 'the month-end checklist shows an amount that stays in customer deposits');

-- The owner can choose the kind of a payment on a day with no sale
SELECT pg_temp.ord('name1', CURRENT_DATE + 2);
SELECT pg_temp.pay('name1', 'namep1', CURRENT_DATE - 2, 'MYSTERY', 5);
SELECT is((SELECT count(*)::int FROM get_pos_tender_names('82f00000-0000-0000-0000-0000000000a1') WHERE pos_source = 'toast' AND tender_name = 'MYSTERY'), 1,
  'the list of payment names has a payment of a day with no sale');

UPDATE toast_payments SET payment_status = 'DENIED' WHERE toast_payment_guid = 'namep1';
SELECT is((SELECT count(*)::int FROM get_pos_tender_names('82f00000-0000-0000-0000-0000000000a1') WHERE pos_source = 'toast' AND tender_name IN ('', 'MYSTERY')), 0,
  'a denied payment gives no payment name');

SELECT * FROM finish();
ROLLBACK;
