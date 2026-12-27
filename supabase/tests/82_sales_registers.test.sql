-- Tests for the payment data of each register. Invented data only.
-- Criteria: docs/accounting/packages/02-sales.md
BEGIN;
SELECT plan(16);
SET LOCAL role TO postgres;
INSERT INTO auth.users (id, email) VALUES
  ('82500000-0000-0000-0000-000000000001', 'sales5-owner@example.com'),
  ('82500000-0000-0000-0000-000000000002', 'sales5-outsider@example.com'),
  ('82500000-0000-0000-0000-000000000003', 'sales5-staff@example.com');
INSERT INTO restaurants (id, name, timezone) VALUES
  ('82500000-0000-0000-0000-0000000000a1', 'Sales Test A5', 'America/Chicago'),
  ('82500000-0000-0000-0000-0000000000b1', 'Sales Test B5', 'America/Chicago');
INSERT INTO user_restaurants (user_id, restaurant_id, role) VALUES
  ('82500000-0000-0000-0000-000000000001', '82500000-0000-0000-0000-0000000000a1', 'owner'), ('82500000-0000-0000-0000-000000000002', '82500000-0000-0000-0000-0000000000b1', 'owner'), ('82500000-0000-0000-0000-000000000003', '82500000-0000-0000-0000-0000000000a1', 'staff')
ON CONFLICT (user_id, restaurant_id) DO UPDATE SET role = EXCLUDED.role;
DELETE FROM chart_of_accounts WHERE restaurant_id IN ('82500000-0000-0000-0000-0000000000a1', '82500000-0000-0000-0000-0000000000b1');
-- The account codes are not the usual codes. The code must not read them.
INSERT INTO chart_of_accounts (id, restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance) VALUES
  ('82500000-0000-0000-0000-000000000010', '82500000-0000-0000-0000-0000000000a1', '1000', 'Test Bank Cash', 'asset', 'cash', 'debit'),
  ('82500000-0000-0000-0000-000000000011', '82500000-0000-0000-0000-0000000000a1', 'A11', 'Card Payments Receivable', 'asset', 'accounts_receivable', 'debit'),
  ('82500000-0000-0000-0000-000000000012', '82500000-0000-0000-0000-0000000000a1', 'A12', 'Undeposited Funds', 'asset', 'cash', 'debit'),
  ('82500000-0000-0000-0000-000000000013', '82500000-0000-0000-0000-0000000000a1', 'A13', 'Delivery Partner Receivable', 'asset', 'accounts_receivable', 'debit'),
  ('82500000-0000-0000-0000-000000000021', '82500000-0000-0000-0000-0000000000a1', 'L21', 'Sales Tax Payable', 'liability', 'other_liabilities', 'credit'),
  ('82500000-0000-0000-0000-000000000022', '82500000-0000-0000-0000-0000000000a1', 'L22', 'Tips Payable', 'liability', 'payroll_liabilities', 'credit'),
  ('82500000-0000-0000-0000-000000000023', '82500000-0000-0000-0000-0000000000a1', 'L23', 'Gift Card Liability', 'liability', 'deferred_revenue', 'credit'),
  ('82500000-0000-0000-0000-000000000040', '82500000-0000-0000-0000-0000000000a1', 'R40', 'Food Sales', 'revenue', 'food_sales', 'credit'),
  ('82500000-0000-0000-0000-000000000041', '82500000-0000-0000-0000-0000000000a1', 'R41', 'Beverage Sales', 'revenue', 'beverage_sales', 'credit'),
  ('82500000-0000-0000-0000-000000000042', '82500000-0000-0000-0000-0000000000a1', 'R42', 'Discounts Given', 'revenue', 'other_income', 'debit'),
  ('82500000-0000-0000-0000-000000000043', '82500000-0000-0000-0000-0000000000a1', 'R43', 'Refunds & Returns', 'revenue', 'other_income', 'debit'),
  ('82500000-0000-0000-0000-000000000044', '82500000-0000-0000-0000-0000000000a1', 'R44', 'Gift Card Redemptions', 'revenue', 'other_income', 'credit'),
  ('82500000-0000-0000-0000-000000000061', '82500000-0000-0000-0000-0000000000a1', 'E61', 'Credit Card Fees', 'expense', 'other_expenses', 'debit'),
  ('82500000-0000-0000-0000-000000000062', '82500000-0000-0000-0000-0000000000a1', 'E62', 'Cash Over / Short', 'expense', 'other_expenses', 'debit');
INSERT INTO ledger_account_roles (restaurant_id, role, qualifier, account_id) VALUES
  ('82500000-0000-0000-0000-0000000000a1', 'sales', '', '82500000-0000-0000-0000-000000000040'),
  ('82500000-0000-0000-0000-0000000000a1', 'sales', 'Drinks', '82500000-0000-0000-0000-000000000041'),
  ('82500000-0000-0000-0000-0000000000a1', 'discounts', '', '82500000-0000-0000-0000-000000000042'),
  ('82500000-0000-0000-0000-0000000000a1', 'refunds', '', '82500000-0000-0000-0000-000000000043'),
  ('82500000-0000-0000-0000-0000000000a1', 'sales_tax_payable', '', '82500000-0000-0000-0000-000000000021'),
  ('82500000-0000-0000-0000-0000000000a1', 'tips_payable', '', '82500000-0000-0000-0000-000000000022'),
  ('82500000-0000-0000-0000-0000000000a1', 'gift_card_liability', '', '82500000-0000-0000-0000-000000000023'),
  ('82500000-0000-0000-0000-0000000000a1', 'card_receivable', '', '82500000-0000-0000-0000-000000000011'),
  ('82500000-0000-0000-0000-0000000000a1', 'cash_receivable', '', '82500000-0000-0000-0000-000000000012'),
  ('82500000-0000-0000-0000-0000000000a1', 'delivery_receivable', '', '82500000-0000-0000-0000-000000000013'),
  ('82500000-0000-0000-0000-0000000000a1', 'card_fees', '', '82500000-0000-0000-0000-000000000061'),
  ('82500000-0000-0000-0000-0000000000a1', 'cash_over_short', '', '82500000-0000-0000-0000-000000000062');

CREATE FUNCTION pg_temp.sale(d date, ext text, nm text, amt numeric, typ text DEFAULT 'sale', adj text DEFAULT NULL, cat uuid DEFAULT NULL, poscat text DEFAULT NULL, src text DEFAULT 'toast', parent uuid DEFAULT NULL)
RETURNS uuid LANGUAGE sql AS $$
  INSERT INTO unified_sales (restaurant_id, pos_system, external_order_id, external_item_id, item_name, quantity, unit_price, total_price, sale_date, item_type, adjustment_type, category_id, is_categorized, pos_category, parent_sale_id)
  VALUES ('82500000-0000-0000-0000-0000000000a1', src, 'o-' || d, ext, nm, 1, amt, amt, d, typ, adj, cat, cat IS NOT NULL, poscat, parent) RETURNING id $$;
CREATE FUNCTION pg_temp.pay(d date, guid text, typ text, amt numeric, tip numeric DEFAULT 0, st text DEFAULT 'CAPTURED')
RETURNS void LANGUAGE sql AS $$
  INSERT INTO toast_payments (restaurant_id, toast_payment_guid, toast_order_guid, payment_type, amount, tip_amount, payment_date, payment_status, raw_json)
  VALUES ('82500000-0000-0000-0000-0000000000a1', guid, 'o-' || d, typ, amt, tip, d, st, '{}') $$;
CREATE FUNCTION pg_temp.post(d date) RETURNS text LANGUAGE sql AS $$
  SELECT string_agg(status, ',') FROM post_pos_sales_days('82500000-0000-0000-0000-0000000000a1', d, d) $$;
CREATE FUNCTION pg_temp.active(d date) RETURNS SETOF journal_entries LANGUAGE sql AS $$
  SELECT * FROM journal_entries WHERE restaurant_id = '82500000-0000-0000-0000-0000000000a1' AND reference_type = 'pos_sales_day'
    AND reference_key LIKE d || ':%' AND reversed_by_entry_id IS NULL AND reverses_entry_id IS NULL $$;
-- The debit and the credit of one account in the active entry of a day.
CREATE FUNCTION pg_temp.dr(d date, a text) RETURNS numeric LANGUAGE sql AS $$
  SELECT COALESCE(sum(l.debit_amount), 0) FROM pg_temp.active(d) e JOIN journal_entry_lines l ON l.journal_entry_id = e.id
  WHERE l.account_id = ('82500000-0000-0000-0000-0000000000' || a)::uuid $$;
CREATE FUNCTION pg_temp.cr(d date, a text) RETURNS numeric LANGUAGE sql AS $$
  SELECT COALESCE(sum(l.credit_amount), 0) FROM pg_temp.active(d) e JOIN journal_entry_lines l ON l.journal_entry_id = e.id
  WHERE l.account_id = ('82500000-0000-0000-0000-0000000000' || a)::uuid $$;
SELECT set_config('request.jwt.claims', '{"sub":"82500000-0000-0000-0000-000000000001","role":"authenticated"}', true);
SELECT save_sales_posting_settings('82500000-0000-0000-0000-0000000000a1', '2026-06-01', 0);

-- Focus: the payment amount includes the tip. A void check does not count.
INSERT INTO focus_orders (restaurant_id, business_date, focus_check_id, is_voided, total) VALUES
  ('82500000-0000-0000-0000-0000000000a1', '2026-06-01', 'c1', false, 35), ('82500000-0000-0000-0000-0000000000a1', '2026-06-01', 'c2', true, 99);
INSERT INTO focus_payments (restaurant_id, business_date, focus_check_id, payment_key, name, amount, tip) VALUES
  ('82500000-0000-0000-0000-0000000000a1', '2026-06-01', 'c1', '1', 'Visa', 24, 4), ('82500000-0000-0000-0000-0000000000a1', '2026-06-01', 'c1', '2', '$10 Bill', 10, 0),
  ('82500000-0000-0000-0000-0000000000a1', '2026-06-01', 'c1', '3', 'Redeem Gift Crd', 5, 0), ('82500000-0000-0000-0000-0000000000a1', '2026-06-01', 'c2', '1', 'Visa', 99, 0);
SELECT pg_temp.sale('2026-06-01', 'f1', 'Pretzel', 35, src => 'focus');
SELECT pg_temp.sale('2026-06-01', 'f2', 'Tip - Visa', 4, 'tip', 'tip', src => 'focus');
SELECT pg_temp.sale('2026-06-01', 'f3', 'Void', -99, 'other', 'void', src => 'focus');
SELECT is(pg_temp.post('2026-06-01'), 'posted', 'Focus: the day balances to the cent');
SELECT is(pg_temp.dr('2026-06-01', '11'), 24.00, 'Focus: the tip is not added two times');
SELECT is(pg_temp.dr('2026-06-01', '12'), 10.00, 'Focus: a bill name is cash');
SELECT is(pg_temp.dr('2026-06-01', '23'), 5.00, 'Focus: a redeemed gift card reduces the liability');

-- Square: tips are separate, refunds come from their own table, and the
-- payment uses the business date of its order.
INSERT INTO square_orders (restaurant_id, order_id, location_id, state, service_date, created_at) VALUES
  ('82500000-0000-0000-0000-0000000000a1', 'sq1', 'loc', 'COMPLETED', '2026-06-02', '2026-06-03 04:30+00');
INSERT INTO square_payments (restaurant_id, payment_id, order_id, location_id, status, amount_money, tip_money, created_at, raw_json) VALUES
  ('82500000-0000-0000-0000-0000000000a1', 'sp1', 'sq1', 'loc', 'COMPLETED', 30, 6, '2026-06-03 05:30+00', '{"source_type":"CARD","card_details":{"card":{"card_brand":"VISA"}}}'),
  ('82500000-0000-0000-0000-0000000000a1', 'sp2', 'sq1', 'loc', 'COMPLETED', 10, 0, '2026-06-03 05:30+00', '{"source_type":"CARD","card_details":{"card":{"card_brand":"SQUARE_GIFT_CARD"}}}'),
  ('82500000-0000-0000-0000-0000000000a1', 'sp3', 'sq1', 'loc', 'FAILED', 77, 0, '2026-06-03 05:30+00', '{"source_type":"CARD"}');
INSERT INTO square_refunds (restaurant_id, refund_id, payment_id, order_id, amount_money, status, created_at, raw_json) VALUES
  ('82500000-0000-0000-0000-0000000000a1', 'sr1', 'sp1', 'sq1', 8, 'COMPLETED', '2026-06-02 20:00+00', '{}');
SELECT pg_temp.sale('2026-06-02', 's1', 'Pretzel', 40, src => 'square');
SELECT pg_temp.sale('2026-06-02', 's2', 'Tips', 6, 'tip', 'tip', src => 'square');
SELECT is(pg_temp.post('2026-06-02'), 'posted', 'Square: the day balances to the cent');
SELECT is(pg_temp.dr('2026-06-02', '11'), 28.00, 'Square: card payment plus tip less refund');
SELECT is(pg_temp.dr('2026-06-02', '43'), 8.00, 'Square: the refund counts, also with no sales row');
SELECT is(pg_temp.dr('2026-06-02', '23'), 10.00, 'Square: a gift card payment is not card money');

-- Revel: the subtotal already excludes the refund. The refund row is information.
INSERT INTO revel_payments (restaurant_id, revel_payment_id, revel_order_id, payment_type, amount, tip_amount, payment_date, payment_status) VALUES
  ('82500000-0000-0000-0000-0000000000a1', 'rp1', 'ro1', 'Visa', 50, 5, '2026-06-03', 'approved'),
  ('82500000-0000-0000-0000-0000000000a1', 'rp2', 'ro1', 'Visa', -20, 0, '2026-06-03', 'approved'),
  ('82500000-0000-0000-0000-0000000000a1', 'rp3', 'ro1', 'Visa', 44, 0, '2026-06-03', 'Declined');
SELECT pg_temp.sale('2026-06-03', 'r1', 'Pretzel', 50, src => 'revel');
SELECT pg_temp.sale('2026-06-03', 'r2', 'POS sales adjustment', -20, src => 'revel');
SELECT pg_temp.sale('2026-06-03', 'r3', 'Tip', 5, 'tip', 'tip', src => 'revel');
SELECT pg_temp.sale('2026-06-03', 'r4', 'Refund', -20, 'refund', src => 'revel');
SELECT pg_temp.sale('2026-06-03', 'r5', 'Returned item - Pretzel', -20, 'other', src => 'revel');
SELECT is(pg_temp.post('2026-06-03'), 'posted', 'Revel: the day balances to the cent');
SELECT is(pg_temp.dr('2026-06-03', '11'), 35.00, 'Revel: card money is net of the refund and of the declined payment');

-- Shift4: cents, and a refund row with the type sale.
INSERT INTO shift4_charges (restaurant_id, charge_id, merchant_id, amount, currency, status, refunded, captured, created_at_ts, created_time, service_date, tip_amount, raw_json) VALUES
  ('82500000-0000-0000-0000-0000000000a1', 'h1', 'm', 2300, 'USD', 'successful', false, true, 0, now(), '2026-06-04', 300, '{}'),
  ('82500000-0000-0000-0000-0000000000a1', 'h2', 'm', 9900, 'USD', 'failed', false, false, 0, now(), '2026-06-04', 0, '{}');
INSERT INTO shift4_refunds (restaurant_id, refund_id, charge_id, merchant_id, amount, currency, status, created_at_ts, created_time, service_date, raw_json) VALUES
  ('82500000-0000-0000-0000-0000000000a1', 'hr1', 'h1', 'm', 500, 'USD', 'successful', 0, now(), '2026-06-04', '{}');
SELECT pg_temp.sale('2026-06-04', 'h1_sale', 'Shift4 Sale', 20, src => 'shift4');
SELECT pg_temp.sale('2026-06-04', 'h1_tip', 'Tips', 3, 'tip', 'tip', src => 'shift4');
SELECT pg_temp.sale('2026-06-04', 'hr1', 'Refund', -5, src => 'shift4');
SELECT is(pg_temp.post('2026-06-04'), 'posted', 'Shift4: the day balances to the cent');
SELECT is(pg_temp.dr('2026-06-04', '43'), 5.00, 'Shift4: the refund is not a negative sale');

-- Two registers on one day give two entries.
SELECT pg_temp.sale('2026-06-05', 't1', 'Pretzel', 9);
SELECT pg_temp.pay('2026-06-05', 'tp1', 'CASH', 9);
SELECT pg_temp.sale('2026-06-05', 't2', 'Pretzel', 7, src => 'shift4');
INSERT INTO shift4_charges (restaurant_id, charge_id, merchant_id, amount, currency, status, refunded, captured, created_at_ts, created_time, service_date, tip_amount, raw_json) VALUES
  ('82500000-0000-0000-0000-0000000000a1', 'h5', 'm', 700, 'USD', 'successful', false, true, 0, now(), '2026-06-05', 0, '{}');
-- The owner selects both registers. Without a choice, two registers on one day wait.
SELECT save_sales_posting_source('82500000-0000-0000-0000-0000000000a1', s, true) FROM (SELECT DISTINCT pos_system AS s FROM unified_sales WHERE restaurant_id = '82500000-0000-0000-0000-0000000000a1') x;
SELECT is(pg_temp.post('2026-06-05'), 'posted,posted', 'each register has its own day');
SELECT is((SELECT count(*)::int FROM pg_temp.active('2026-06-05')), 2, 'two registers give two entries');

-- Names of payments
SELECT is((SELECT array_agg(default_pos_tender_kind(n) ORDER BY o) FROM unnest(ARRAY['CREDIT','CASH','GIFTCARD','DoorDash','Online Ordering','2','WALLET','Cash App']) WITH ORDINALITY x(n, o)),
  ARRAY['card','cash','gift_card','delivery',NULL,NULL,'card',NULL], 'a name with no clear kind needs the owner');
SELECT ok(is_gift_card_item('Gift Card') AND is_gift_card_item('$25 eGift Card') AND NOT is_gift_card_item('Gift Card Box') AND NOT is_gift_card_item('Gift Wrap'), 'gift card items');

SELECT * FROM finish();
ROLLBACK;
