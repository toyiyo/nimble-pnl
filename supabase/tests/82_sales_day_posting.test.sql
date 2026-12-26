-- Tests for the daily sales entry. Invented data only.
-- Criteria: docs/accounting/packages/02-sales.md
BEGIN;
SELECT plan(73);
SET LOCAL role TO postgres;

INSERT INTO auth.users (id, email) VALUES
  ('82100000-0000-0000-0000-000000000001', 'sales1-owner@example.com'),
  ('82100000-0000-0000-0000-000000000002', 'sales1-outsider@example.com'),
  ('82100000-0000-0000-0000-000000000003', 'sales1-staff@example.com');
INSERT INTO restaurants (id, name, timezone) VALUES
  ('82100000-0000-0000-0000-0000000000a1', 'Sales Test A1', 'America/Chicago'),
  ('82100000-0000-0000-0000-0000000000b1', 'Sales Test B1', 'America/Chicago');
INSERT INTO user_restaurants (user_id, restaurant_id, role) VALUES
  ('82100000-0000-0000-0000-000000000001', '82100000-0000-0000-0000-0000000000a1', 'owner'), ('82100000-0000-0000-0000-000000000002', '82100000-0000-0000-0000-0000000000b1', 'owner'), ('82100000-0000-0000-0000-000000000003', '82100000-0000-0000-0000-0000000000a1', 'staff')
ON CONFLICT (user_id, restaurant_id) DO UPDATE SET role = EXCLUDED.role;
DELETE FROM chart_of_accounts WHERE restaurant_id IN ('82100000-0000-0000-0000-0000000000a1', '82100000-0000-0000-0000-0000000000b1');
-- The account codes are not the usual codes. The code must not read them.
INSERT INTO chart_of_accounts (id, restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance) VALUES
  ('82100000-0000-0000-0000-000000000010', '82100000-0000-0000-0000-0000000000a1', '1000', 'Test Bank Cash', 'asset', 'cash', 'debit'),
  ('82100000-0000-0000-0000-000000000011', '82100000-0000-0000-0000-0000000000a1', 'A11', 'Card Payments Receivable', 'asset', 'accounts_receivable', 'debit'),
  ('82100000-0000-0000-0000-000000000012', '82100000-0000-0000-0000-0000000000a1', 'A12', 'Undeposited Funds', 'asset', 'cash', 'debit'),
  ('82100000-0000-0000-0000-000000000013', '82100000-0000-0000-0000-0000000000a1', 'A13', 'Delivery Partner Receivable', 'asset', 'accounts_receivable', 'debit'),
  ('82100000-0000-0000-0000-000000000021', '82100000-0000-0000-0000-0000000000a1', 'L21', 'Sales Tax Payable', 'liability', 'other_liabilities', 'credit'),
  ('82100000-0000-0000-0000-000000000022', '82100000-0000-0000-0000-0000000000a1', 'L22', 'Tips Payable', 'liability', 'payroll_liabilities', 'credit'),
  ('82100000-0000-0000-0000-000000000023', '82100000-0000-0000-0000-0000000000a1', 'L23', 'Gift Card Liability', 'liability', 'deferred_revenue', 'credit'),
  ('82100000-0000-0000-0000-000000000040', '82100000-0000-0000-0000-0000000000a1', 'R40', 'Food Sales', 'revenue', 'food_sales', 'credit'),
  ('82100000-0000-0000-0000-000000000041', '82100000-0000-0000-0000-0000000000a1', 'R41', 'Beverage Sales', 'revenue', 'beverage_sales', 'credit'),
  ('82100000-0000-0000-0000-000000000042', '82100000-0000-0000-0000-0000000000a1', 'R42', 'Discounts Given', 'revenue', 'other_income', 'debit'),
  ('82100000-0000-0000-0000-000000000043', '82100000-0000-0000-0000-0000000000a1', 'R43', 'Refunds & Returns', 'revenue', 'other_income', 'debit'),
  ('82100000-0000-0000-0000-000000000044', '82100000-0000-0000-0000-0000000000a1', 'R44', 'Gift Card Redemptions', 'revenue', 'other_income', 'credit'),
  ('82100000-0000-0000-0000-000000000061', '82100000-0000-0000-0000-0000000000a1', 'E61', 'Credit Card Fees', 'expense', 'other_expenses', 'debit'),
  ('82100000-0000-0000-0000-000000000062', '82100000-0000-0000-0000-0000000000a1', 'E62', 'Cash Over / Short', 'expense', 'other_expenses', 'debit');
INSERT INTO ledger_account_roles (restaurant_id, role, qualifier, account_id) VALUES
  ('82100000-0000-0000-0000-0000000000a1', 'sales', '', '82100000-0000-0000-0000-000000000040'),
  ('82100000-0000-0000-0000-0000000000a1', 'sales', 'Drinks', '82100000-0000-0000-0000-000000000041'),
  ('82100000-0000-0000-0000-0000000000a1', 'discounts', '', '82100000-0000-0000-0000-000000000042'),
  ('82100000-0000-0000-0000-0000000000a1', 'refunds', '', '82100000-0000-0000-0000-000000000043'),
  ('82100000-0000-0000-0000-0000000000a1', 'sales_tax_payable', '', '82100000-0000-0000-0000-000000000021'),
  ('82100000-0000-0000-0000-0000000000a1', 'tips_payable', '', '82100000-0000-0000-0000-000000000022'),
  ('82100000-0000-0000-0000-0000000000a1', 'gift_card_liability', '', '82100000-0000-0000-0000-000000000023'),
  ('82100000-0000-0000-0000-0000000000a1', 'card_receivable', '', '82100000-0000-0000-0000-000000000011'),
  ('82100000-0000-0000-0000-0000000000a1', 'cash_receivable', '', '82100000-0000-0000-0000-000000000012'),
  ('82100000-0000-0000-0000-0000000000a1', 'delivery_receivable', '', '82100000-0000-0000-0000-000000000013'),
  ('82100000-0000-0000-0000-0000000000a1', 'card_fees', '', '82100000-0000-0000-0000-000000000061'),
  ('82100000-0000-0000-0000-0000000000a1', 'cash_over_short', '', '82100000-0000-0000-0000-000000000062');

CREATE FUNCTION pg_temp.sale(d date, ext text, nm text, amt numeric, typ text DEFAULT 'sale', adj text DEFAULT NULL, cat uuid DEFAULT NULL, poscat text DEFAULT NULL, src text DEFAULT 'toast', parent uuid DEFAULT NULL)
RETURNS uuid LANGUAGE sql AS $$
  INSERT INTO unified_sales (restaurant_id, pos_system, external_order_id, external_item_id, item_name, quantity, unit_price, total_price, sale_date, item_type, adjustment_type, category_id, is_categorized, pos_category, parent_sale_id)
  VALUES ('82100000-0000-0000-0000-0000000000a1', src, 'o-' || d, ext, nm, 1, amt, amt, d, typ, adj, cat, cat IS NOT NULL, poscat, parent) RETURNING id $$;
CREATE FUNCTION pg_temp.pay(d date, guid text, typ text, amt numeric, tip numeric DEFAULT 0, st text DEFAULT 'CAPTURED')
RETURNS void LANGUAGE sql AS $$
  INSERT INTO toast_payments (restaurant_id, toast_payment_guid, toast_order_guid, payment_type, amount, tip_amount, payment_date, payment_status, raw_json)
  VALUES ('82100000-0000-0000-0000-0000000000a1', guid, 'o-' || d, typ, amt, tip, d, st, '{}') $$;
CREATE FUNCTION pg_temp.post(d date) RETURNS text LANGUAGE sql AS $$
  SELECT string_agg(status, ',') FROM post_pos_sales_days('82100000-0000-0000-0000-0000000000a1', d, d) $$;
CREATE FUNCTION pg_temp.active(d date) RETURNS SETOF journal_entries LANGUAGE sql AS $$
  SELECT * FROM journal_entries WHERE restaurant_id = '82100000-0000-0000-0000-0000000000a1' AND reference_type = 'pos_sales_day'
    AND reference_key LIKE d || ':%' AND reversed_by_entry_id IS NULL AND reverses_entry_id IS NULL $$;
CREATE FUNCTION pg_temp.st(d date) RETURNS text LANGUAGE sql AS $$
  SELECT status FROM pos_sales_days WHERE restaurant_id = '82100000-0000-0000-0000-0000000000a1' AND sale_date = d $$;
-- The debit and the credit of one account in the active entry of a day.
CREATE FUNCTION pg_temp.dr(d date, a text) RETURNS numeric LANGUAGE sql AS $$
  SELECT COALESCE(sum(l.debit_amount), 0) FROM pg_temp.active(d) e JOIN journal_entry_lines l ON l.journal_entry_id = e.id
  WHERE l.account_id = ('82100000-0000-0000-0000-0000000000' || a)::uuid $$;
CREATE FUNCTION pg_temp.cr(d date, a text) RETURNS numeric LANGUAGE sql AS $$
  SELECT COALESCE(sum(l.credit_amount), 0) FROM pg_temp.active(d) e JOIN journal_entry_lines l ON l.journal_entry_id = e.id
  WHERE l.account_id = ('82100000-0000-0000-0000-0000000000' || a)::uuid $$;
CREATE FUNCTION pg_temp.age() RETURNS void LANGUAGE sql AS $$
  UPDATE pos_sales_day_changes SET created_at = now() - interval '1 hour' WHERE restaurant_id = '82100000-0000-0000-0000-0000000000a1' $$;
CREATE FUNCTION pg_temp.marks(d date) RETURNS int LANGUAGE sql AS $$
  SELECT count(*)::int FROM pos_sales_day_changes WHERE restaurant_id = '82100000-0000-0000-0000-0000000000a1' AND sale_date = d $$;
SELECT set_config('request.jwt.claims', '{"sub":"82100000-0000-0000-0000-000000000001","role":"authenticated"}', true);

-- One day with each kind of line. The payments and the sales agree.
SELECT pg_temp.sale('2026-03-02', 'i1', 'Pretzel', 100, cat => '82100000-0000-0000-0000-000000000040');
SELECT pg_temp.sale('2026-03-02', 'i2', 'Lemonade', 20, poscat => 'Drinks');
SELECT pg_temp.sale('2026-03-02', 'i3', 'Gift Card $50', 50, cat => '82100000-0000-0000-0000-000000000040');
SELECT pg_temp.sale('2026-03-02', 'i1_discount', 'Discount - Pretzel', -10, 'discount', 'discount');
SELECT pg_temp.sale('2026-03-02', 'o_tax', 'Sales Tax', 8.80, 'tax', 'tax');
SELECT pg_temp.sale('2026-03-02', 'p1_tip', 'Tip - CREDIT', 15, 'tip', 'tip');
SELECT pg_temp.sale('2026-03-02', 'p1_refund', 'Refund - CREDIT', -12, 'refund');
SELECT pg_temp.pay('2026-03-02', 'p1', 'CREDIT', 118.80, 15);
SELECT pg_temp.pay('2026-03-02', 'p2', 'CASH', 20);
SELECT pg_temp.pay('2026-03-02', 'p3', 'GIFTCARD', 30);
SELECT pg_temp.pay('2026-03-02', 'p4', 'CREDIT', 999, 9, 'DENIED');
SELECT save_sales_posting_settings('82100000-0000-0000-0000-0000000000a1', '2026-03-01', 5);

SELECT is(pg_temp.post('2026-03-02'), 'posted', 'the day posts');
SELECT is((SELECT count(*)::int FROM pg_temp.active('2026-03-02')), 1, 'the day has one active entry');
SELECT is((SELECT total_debit FROM pg_temp.active('2026-03-02')), 193.80, 'the debits are 193.80');
SELECT is((SELECT total_credit FROM pg_temp.active('2026-03-02')), 193.80, 'the credits are 193.80');
SELECT is((SELECT reference_key FROM pg_temp.active('2026-03-02')), '2026-03-02:toast', 'the key is the day and the source');
SELECT is((SELECT entry_date FROM pg_temp.active('2026-03-02')), '2026-03-02'::date, 'the entry uses the sales date');
SELECT is(pg_temp.dr('2026-03-02', '11'), 121.80, 'card money to collect: payment plus tip less refund, no denied payment');
SELECT is(pg_temp.dr('2026-03-02', '12'), 20.00, 'cash to deposit');
SELECT is(pg_temp.dr('2026-03-02', '23'), 30.00, 'a redeemed gift card reduces the liability');
SELECT is(pg_temp.cr('2026-03-02', '23'), 50.00, 'a sold gift card increases the liability, also when a rule says revenue');
SELECT is(pg_temp.dr('2026-03-02', '42'), 10.00, 'the discount');
SELECT is(pg_temp.dr('2026-03-02', '43'), 12.00, 'the refund');
SELECT is(pg_temp.cr('2026-03-02', '40'), 100.00, 'a sale with a category uses that account');
SELECT is(pg_temp.cr('2026-03-02', '41'), 20.00, 'a sale with no category uses the map of its type');
SELECT is(pg_temp.cr('2026-03-02', '21'), 8.80, 'the sales tax');
SELECT is(pg_temp.cr('2026-03-02', '22'), 15.00, 'the tips');
SELECT is((SELECT sum(l.credit_amount - l.debit_amount) FROM pg_temp.active('2026-03-02') e JOIN journal_entry_lines l ON l.journal_entry_id = e.id JOIN chart_of_accounts a ON a.id = l.account_id WHERE a.account_type = 'revenue'), 98.00, 'revenue has no tax, tips or gift cards sold');
SELECT is((SELECT difference FROM pos_sales_days WHERE restaurant_id = '82100000-0000-0000-0000-0000000000a1' AND sale_date = '2026-03-02'), 0.00, 'the difference is zero');

-- The same day again
SELECT is(pg_temp.post('2026-03-02'), 'posted', 'the same day posts again with no error');
SELECT is((SELECT count(*)::int FROM journal_entries WHERE restaurant_id = '82100000-0000-0000-0000-0000000000a1' AND reference_type = 'pos_sales_day'), 1, 'the second post adds no entry');

-- A late change
UPDATE unified_sales SET total_price = 110, unit_price = 110 WHERE restaurant_id = '82100000-0000-0000-0000-0000000000a1' AND external_item_id = 'i1';
UPDATE toast_payments SET amount = 30 WHERE restaurant_id = '82100000-0000-0000-0000-0000000000a1' AND toast_payment_guid = 'p2';
SELECT is(pg_temp.post('2026-03-02'), 'posted', 'a changed day posts');
SELECT is((SELECT count(*)::int FROM journal_entries WHERE restaurant_id = '82100000-0000-0000-0000-0000000000a1' AND reference_type = 'pos_sales_day'), 3, 'a change adds a reversal and a new entry');
SELECT is((SELECT count(*)::int FROM pg_temp.active('2026-03-02')), 1, 'one entry stays active');
SELECT is((SELECT sum(l.credit_amount - l.debit_amount) FROM journal_entry_lines l WHERE l.account_id = '82100000-0000-0000-0000-000000000040'), 110.00, 'the account balance shows the new sales only');

-- A small difference goes to over and short. A large one waits.
SELECT pg_temp.sale('2026-03-03', 'j1', 'Pretzel', 40);
SELECT pg_temp.pay('2026-03-03', 'q1', 'CASH', 37);
SELECT is(pg_temp.post('2026-03-03'), 'posted', 'a difference below the limit posts');
SELECT is(pg_temp.dr('2026-03-03', '62'), 3.00, 'the missing cash is in over and short');
SELECT is(pg_temp.cr('2026-03-03', '40'), 40.00, 'the difference is not in revenue');
SELECT is((SELECT difference FROM pos_sales_days WHERE restaurant_id = '82100000-0000-0000-0000-0000000000a1' AND sale_date = '2026-03-03'), -3.00, 'the day shows the difference');
SELECT pg_temp.sale('2026-03-04', 'k1', 'Pretzel', 40);
SELECT is(pg_temp.post('2026-03-04'), 'waiting_difference', 'a day with no payment data waits');
SELECT is((SELECT count(*)::int FROM pg_temp.active('2026-03-04')), 0, 'a waiting day has no entry');
SELECT throws_ok($$SELECT approve_pos_sales_day('82100000-0000-0000-0000-0000000000a1', '2026-03-04', 'toast', -39)$$, 'P0001', NULL, 'an approval for a different amount is refused');
SELECT is(approve_pos_sales_day('82100000-0000-0000-0000-0000000000a1', '2026-03-04', 'toast', -40)->>'status', 'posted', 'the approved day posts');
SELECT is(pg_temp.dr('2026-03-04', '62'), 40.00, 'the approved difference is in over and short');
UPDATE unified_sales SET total_price = 60, unit_price = 60 WHERE restaurant_id = '82100000-0000-0000-0000-0000000000a1' AND external_item_id = 'k1';
SELECT is(pg_temp.post('2026-03-04'), 'waiting_difference', 'a new difference needs a new approval');
SELECT is(pg_temp.dr('2026-03-04', '62'), 40.00, 'the old entry stays active while the day waits');

-- A register with no payment feed
SELECT pg_temp.sale('2026-03-05', 'm1', 'Pretzel', 25, src => 'manual');
INSERT INTO pos_tender_kinds (restaurant_id, pos_source, tender_name, kind) VALUES ('82100000-0000-0000-0000-0000000000a1', 'manual', '', 'cash');
SELECT is(pg_temp.post('2026-03-05'), 'posted', 'the default kind is used when the register sends no payments');
SELECT is(pg_temp.dr('2026-03-05', '12'), 25.00, 'the full day is cash');

-- Splits, voids and driver tips
SELECT pg_temp.sale('2026-03-06', 'n1', 'Combo', 30, parent => NULL) AS combo \gset
UPDATE unified_sales SET is_split = true WHERE id = :'combo';
SELECT pg_temp.sale('2026-03-06', 'n1_a', 'Combo - food', 18, cat => '82100000-0000-0000-0000-000000000040', parent => :'combo');
SELECT pg_temp.sale('2026-03-06', 'n1_b', 'Combo - drink', 12, cat => '82100000-0000-0000-0000-000000000041', parent => :'combo');
SELECT pg_temp.sale('2026-03-06', 'n2_void', 'Void - Pretzel', -9, 'discount', 'void');
SELECT pg_temp.sale('2026-03-06', 'n3', 'Driver Tip', 4);
SELECT pg_temp.pay('2026-03-06', 'r1', 'CASH', 34);
SELECT is(pg_temp.post('2026-03-06'), 'posted', 'a day with a split and a void balances');
SELECT is(pg_temp.cr('2026-03-06', '40') + pg_temp.cr('2026-03-06', '41'), 30.00, 'a split sale counts one time');
SELECT is(pg_temp.dr('2026-03-06', '42'), 0.00, 'a void is not a discount');
SELECT is(pg_temp.cr('2026-03-06', '22'), 4.00, 'a driver tip is not revenue');
UPDATE unified_sales SET total_price = 33, unit_price = 33 WHERE id = :'combo';
UPDATE toast_payments SET amount = 37 WHERE restaurant_id = '82100000-0000-0000-0000-0000000000a1' AND toast_payment_guid = 'r1';
SELECT is(pg_temp.post('2026-03-06'), 'posted', 'the day posts after the parent changes');
SELECT is(pg_temp.cr('2026-03-06', '40'), 33.00, 'old children do not replace a changed parent');

-- Missing accounts
SELECT pg_temp.sale('2026-03-07', 's1', 'Dispatch Fee', 6, 'other', 'fee');
SELECT pg_temp.pay('2026-03-07', 't1', 'OTHER', 6);
SELECT is(pg_temp.post('2026-03-07'), 'waiting_setup', 'a day with an unknown account waits');
SELECT ok((SELECT message FROM pos_sales_days WHERE restaurant_id = '82100000-0000-0000-0000-0000000000a1' AND sale_date = '2026-03-07') LIKE '%fee%OTHER%', 'the message names the role and the payment name');
SELECT is((SELECT account_id FROM jsonb_to_recordset((build_pos_sales_day_lines('82100000-0000-0000-0000-0000000000a1', '2026-03-02', 'toast')->'lines')) AS x(account_id uuid, kind text) WHERE kind = 'tax'), '82100000-0000-0000-0000-000000000021'::uuid, 'the builder gives the kind of each line');
UPDATE ledger_account_roles SET account_id = '82100000-0000-0000-0000-000000000040' WHERE restaurant_id = '82100000-0000-0000-0000-0000000000a1' AND role = 'tips_payable';
SELECT is(pg_temp.post('2026-03-06'), 'waiting_setup', 'a revenue account for tips is refused');

-- The builder accepts a brand
INSERT INTO ledger_segments (id, restaurant_id, name) VALUES ('82100000-0000-0000-0000-00000000005e', '82100000-0000-0000-0000-0000000000a1', 'Test Brand');
SELECT ok((SELECT bool_and(segment_id = '82100000-0000-0000-0000-00000000005e') FROM jsonb_to_recordset(build_pos_sales_day_lines('82100000-0000-0000-0000-0000000000a1', '2026-03-02', 'toast', '82100000-0000-0000-0000-00000000005e')->'lines') AS x(kind text, segment_id uuid) WHERE kind = 'sale'), 'the sales lines take the brand');
SELECT ok((SELECT bool_and(segment_id IS NULL) FROM jsonb_to_recordset(build_pos_sales_day_lines('82100000-0000-0000-0000-0000000000a1', '2026-03-02', 'toast')->'lines') AS x(segment_id uuid)), 'the default brand is NULL');

CREATE OR REPLACE FUNCTION public.resolve_segment(p_restaurant_id uuid, p_account_id uuid, p_transaction_id uuid DEFAULT NULL,
  p_rule_id uuid DEFAULT NULL, p_pos_system text DEFAULT NULL, p_item_name text DEFAULT NULL, p_pos_category text DEFAULT NULL)
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT s.id FROM ledger_segments s WHERE s.restaurant_id = p_restaurant_id AND p_item_name = 'Lemonade' $$;
SELECT is((SELECT sum(credit) FROM jsonb_to_recordset(build_pos_sales_day_lines('82100000-0000-0000-0000-0000000000a1', '2026-03-02', 'toast')->'lines') AS x(credit numeric, segment_id uuid) WHERE segment_id = '82100000-0000-0000-0000-00000000005e'), 20.00, 'the item map of package 9 puts one item in a brand');

-- Suggested accounts and the gift card redemption account
SELECT is((SELECT suggested_account_id FROM suggest_sales_posting_accounts('82100000-0000-0000-0000-0000000000a1') WHERE role = 'sales_tax_payable'), '82100000-0000-0000-0000-000000000021'::uuid, 'the suggestion finds the tax account by its name');
SELECT is((SELECT suggested_account_id FROM suggest_sales_posting_accounts('82100000-0000-0000-0000-0000000000a1') WHERE role = 'gift_card_liability'), '82100000-0000-0000-0000-000000000023'::uuid, 'the suggestion finds the gift card liability');
SELECT throws_ok($$SELECT save_sales_posting_account('82100000-0000-0000-0000-0000000000a1', 'sales', '', '82100000-0000-0000-0000-000000000044')$$, 'P0001', NULL, 'gift card redemptions cannot be a sales account');
SELECT throws_ok($$SELECT save_sales_posting_account('82100000-0000-0000-0000-0000000000a1', 'tips_payable', '', '82100000-0000-0000-0000-000000000040')$$, 'P0001', NULL, 'tips cannot use a revenue account');
SELECT lives_ok($$SELECT save_sales_posting_account('82100000-0000-0000-0000-0000000000a1', 'tips_payable', '', '82100000-0000-0000-0000-000000000022')$$, 'the owner sets an account');
SELECT is(retire_gift_card_redemption_account('82100000-0000-0000-0000-0000000000a1')->>'changed', 'false', 'the preview changes nothing');
SELECT is((SELECT is_active FROM chart_of_accounts WHERE id = '82100000-0000-0000-0000-000000000044'), true, 'the account is active after the preview');
SELECT is(retire_gift_card_redemption_account('82100000-0000-0000-0000-0000000000a1', true, retire_gift_card_redemption_account('82100000-0000-0000-0000-0000000000a1')->>'preview_token')->>'changed', 'true', 'the confirm argument makes the change');
SELECT is((SELECT is_active FROM chart_of_accounts WHERE id = '82100000-0000-0000-0000-000000000044'), false, 'the account is inactive');
SELECT pg_temp.sale('2026-03-08', 'u1', 'Reload', 15, cat => '82100000-0000-0000-0000-000000000044');
SELECT pg_temp.pay('2026-03-08', 'v1', 'CASH', 15);
SELECT is(pg_temp.post('2026-03-08'), 'posted', 'a sale in the old redemption account posts');
SELECT is(pg_temp.cr('2026-03-08', '23'), 15.00, 'it goes to the gift card liability');

-- The manual sale form writes a positive discount
SELECT pg_temp.sale('2026-03-09', 'w1', 'Pretzel', 100, src => 'manual');
SELECT pg_temp.sale('2026-03-09', 'w2', 'Discount', 10, 'discount', 'discount', src => 'manual');
SELECT is(pg_temp.post('2026-03-09'), 'posted', 'a manual day posts');
SELECT is(pg_temp.dr('2026-03-09', '42'), 10.00, 'a positive discount row is still a discount');
SELECT is(pg_temp.dr('2026-03-09', '12'), 90.00, 'the cash is the sales less the discount');

-- Child rows that no manager made
SELECT pg_temp.sale('2026-03-10', 'x1', 'Pretzel', 50) AS victim \gset
SELECT pg_temp.pay('2026-03-10', 'y1', 'CASH', 50);
SELECT pg_temp.sale('2026-03-10', 'x2', 'Other', 50, cat => '82100000-0000-0000-0000-000000000022', parent => :'victim');
SELECT is(pg_temp.post('2026-03-10'), 'posted', 'a day with a stray child posts');
SELECT is(pg_temp.cr('2026-03-10', '40'), 50.00, 'a child of a sale that is not split does not count');
UPDATE unified_sales SET is_split = true WHERE id = :'victim';
UPDATE unified_sales SET restaurant_id = '82100000-0000-0000-0000-0000000000b1' WHERE external_item_id = 'x2' AND parent_sale_id = :'victim';
SELECT is(pg_temp.post('2026-03-10'), 'posted', 'the day posts again');
SELECT is(pg_temp.cr('2026-03-10', '40'), 50.00, 'a child of a different restaurant does not count');

-- Make a missing account
DELETE FROM ledger_account_roles WHERE restaurant_id = '82100000-0000-0000-0000-0000000000a1' AND role = 'sales' AND qualifier = 'fee';
INSERT INTO chart_of_accounts (restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance) VALUES ('82100000-0000-0000-0000-0000000000a1', '2035', 'Old Loan', 'liability', 'loan', 'credit');
SELECT isnt(add_sales_posting_account('82100000-0000-0000-0000-0000000000a1', 'sales', 'fee'), NULL, 'the owner adds an account for a role');
SELECT is((SELECT a.account_code || ':' || a.account_type || ':' || a.normal_balance FROM ledger_account_roles r JOIN chart_of_accounts a ON a.id = r.account_id WHERE r.restaurant_id = '82100000-0000-0000-0000-0000000000a1' AND r.role = 'sales' AND r.qualifier = 'fee'), '2036:liability:credit', 'it takes the first free code and sets the role');
SELECT throws_ok($$SELECT add_sales_posting_account('82100000-0000-0000-0000-0000000000a1', 'wages')$$, 'P0001', NULL, 'a role of a different package is refused');
SELECT is(last_complete_sales_day('America/Chicago'), ((now() - interval '6 hours') AT TIME ZONE 'America/Chicago')::date - 1, 'a day is complete 6 hours after local midnight');
SELECT is(last_complete_sales_day('Asia/Tokyo'), ((now() - interval '6 hours') AT TIME ZONE 'Asia/Tokyo')::date - 1, 'the time zone of the restaurant counts');

SELECT * FROM finish();
ROLLBACK;
