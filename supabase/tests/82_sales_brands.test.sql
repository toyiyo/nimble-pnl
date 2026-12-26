-- The daily sales entry with two brands: the real resolve_segment of package 9
-- and the real _post_pos_sales_day. Invented data only.
-- Criteria: docs/accounting/packages/02-sales.md (C19, C20)
BEGIN;
SELECT plan(14);
SET LOCAL role TO postgres;

INSERT INTO auth.users (id, email) VALUES ('82900000-0000-0000-0000-000000000001', 'sales9-owner@example.com');
INSERT INTO restaurants (id, name, timezone) VALUES
  ('82900000-0000-0000-0000-0000000000a1', 'Brand Sales Test', 'America/Chicago'),
  ('82900000-0000-0000-0000-0000000000b1', 'Setup Test', 'America/Chicago');
INSERT INTO user_restaurants (user_id, restaurant_id, role) VALUES
  ('82900000-0000-0000-0000-000000000001', '82900000-0000-0000-0000-0000000000a1', 'owner'),
  ('82900000-0000-0000-0000-000000000001', '82900000-0000-0000-0000-0000000000b1', 'owner')
ON CONFLICT (user_id, restaurant_id) DO UPDATE SET role = EXCLUDED.role;
DELETE FROM chart_of_accounts WHERE restaurant_id IN ('82900000-0000-0000-0000-0000000000a1', '82900000-0000-0000-0000-0000000000b1');
INSERT INTO chart_of_accounts (id, restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance) VALUES
  ('82900000-0000-0000-0000-000000000012', '82900000-0000-0000-0000-0000000000a1', 'A12', 'Undeposited Funds', 'asset', 'cash', 'debit'),
  ('82900000-0000-0000-0000-000000000021', '82900000-0000-0000-0000-0000000000a1', 'L21', 'Sales Tax Payable', 'liability', 'other_liabilities', 'credit'),
  ('82900000-0000-0000-0000-000000000022', '82900000-0000-0000-0000-0000000000a1', 'L22', 'Tips Payable', 'liability', 'payroll_liabilities', 'credit'),
  ('82900000-0000-0000-0000-000000000040', '82900000-0000-0000-0000-0000000000a1', 'R40', 'Food Sales', 'revenue', 'food_sales', 'credit'),
  ('82900000-0000-0000-0000-000000000042', '82900000-0000-0000-0000-0000000000a1', 'R42', 'Discounts Given', 'revenue', 'other_income', 'debit'),
  ('82900000-0000-0000-0000-000000000043', '82900000-0000-0000-0000-0000000000a1', 'R43', 'Refunds & Returns', 'revenue', 'other_income', 'debit');
INSERT INTO ledger_account_roles (restaurant_id, role, account_id)
SELECT '82900000-0000-0000-0000-0000000000a1', r, ('82900000-0000-0000-0000-0000000000' || a)::uuid
FROM (VALUES ('sales', '40'), ('discounts', '42'), ('refunds', '43'), ('sales_tax_payable', '21'), ('tips_payable', '22'), ('cash_receivable', '12')) v(r, a);
INSERT INTO pos_tender_kinds (restaurant_id, pos_source, tender_name, kind) VALUES ('82900000-0000-0000-0000-0000000000a1', 'toast', '', 'cash');

INSERT INTO ledger_segments (id, restaurant_id, name) VALUES
  ('82900000-0000-0000-0000-0000000000d1', '82900000-0000-0000-0000-0000000000a1', 'Test Noodles'),
  ('82900000-0000-0000-0000-0000000000d2', '82900000-0000-0000-0000-0000000000a1', 'Test Pretzels');
INSERT INTO ledger_segment_items (restaurant_id, match_type, match_value, segment_id) VALUES
  ('82900000-0000-0000-0000-0000000000a1', 'item', 'ramen bowl', '82900000-0000-0000-0000-0000000000d1'),
  ('82900000-0000-0000-0000-0000000000a1', 'item', 'rails noodles', '82900000-0000-0000-0000-0000000000d1'),
  ('82900000-0000-0000-0000-0000000000a1', 'item', 'noodle service', '82900000-0000-0000-0000-0000000000d1'),
  ('82900000-0000-0000-0000-0000000000a1', 'item', 'soft pretzel', '82900000-0000-0000-0000-0000000000d2');

INSERT INTO unified_sales (restaurant_id, pos_system, external_order_id, external_item_id, item_name, total_price, sale_date, item_type, adjustment_type)
SELECT '82900000-0000-0000-0000-0000000000a1', 'toast', 'o1', 'i' || n, nm, amt, '2026-03-02', typ, adj
FROM (VALUES
  (1, 'Ramen Bowl', 100, 'sale', NULL), (2, 'Soft Pretzel', 60, 'sale', NULL), (3, 'Water', 5, 'sale', NULL),
  (4, 'Discount - Ramen Bowl', -10, 'discount', 'discount'), (5, 'Discount - Soft Pretzel', -6, 'discount', 'discount'),
  (6, 'Refund - Soft Pretzel', -20, 'refund', NULL), (7, 'Rails Noodles', 8, 'sale', NULL),
  (8, 'Noodle Service', 4, 'service_charge', 'service_charge'),
  (9, 'Sales Tax', 9, 'tax', 'tax'), (10, 'Tip', 12, 'tip', 'tip')) v(n, nm, amt, typ, adj);

SELECT set_config('request.jwt.claims', '{"sub":"82900000-0000-0000-0000-000000000001","role":"authenticated"}', true);
SELECT save_sales_posting_settings('82900000-0000-0000-0000-0000000000a1', '2026-03-01', 0);
SELECT is((SELECT string_agg(status, ',') FROM post_pos_sales_days('82900000-0000-0000-0000-0000000000a1', '2026-03-02', '2026-03-02')), 'posted', 'a day with two brands posts');

-- The credit less the debit of one account for one brand. NULL is Shared.
CREATE FUNCTION pg_temp.net(acct text, brand text) RETURNS numeric LANGUAGE sql AS $$
  SELECT COALESCE(sum(l.credit_amount - l.debit_amount), 0)
  FROM journal_entries e JOIN journal_entry_lines l ON l.journal_entry_id = e.id
  WHERE e.restaurant_id = '82900000-0000-0000-0000-0000000000a1' AND e.reversed_by_entry_id IS NULL AND e.reverses_entry_id IS NULL
    AND l.account_id = ('82900000-0000-0000-0000-0000000000' || acct)::uuid
    AND l.segment_id IS NOT DISTINCT FROM ('82900000-0000-0000-0000-0000000000' || brand)::uuid $$;
SELECT is(pg_temp.net('40', 'd1'), 112.00, 'the first brand has its sale, delivery markup and service charge');
SELECT is(pg_temp.net('40', 'd2'), 60.00, 'the second brand has its sale');
SELECT is(pg_temp.net('40', NULL), 5.00, 'an item with no brand is Shared');
SELECT is(pg_temp.net('42', 'd1'), -10.00, 'a discount has the brand of its item');
SELECT is(pg_temp.net('42', 'd2'), -6.00, 'the discount of the second brand is a separate line');
SELECT is(pg_temp.net('43', 'd2'), -20.00, 'a refund has the brand of its item');
SELECT ok(NOT EXISTS (SELECT 1 FROM journal_entry_lines l JOIN journal_entries e ON e.id = l.journal_entry_id JOIN chart_of_accounts a ON a.id = l.account_id
  WHERE e.restaurant_id = '82900000-0000-0000-0000-0000000000a1' AND l.segment_id IS NOT NULL AND a.account_type IN ('asset', 'liability')), 'tax, tips and cash have no brand');
SELECT is((SELECT string_agg(COALESCE(segment_name, '-') || ' ' || direct_amount, ', ' ORDER BY column_order)
           FROM get_income_statement_by_segment('82900000-0000-0000-0000-0000000000a1', '2026-03-01', '2026-03-31')
           WHERE line_key = 'net_sales' AND segment_id IS NOT NULL), 'Test Noodles 102.00, Test Pretzels 34.00', 'the P&L for each brand shows its net sales');

-- A new brand of an item: the same day posts again with the new brand
UPDATE ledger_segment_items SET segment_id = '82900000-0000-0000-0000-0000000000d1' WHERE restaurant_id = '82900000-0000-0000-0000-0000000000a1' AND match_value = 'soft pretzel';
SELECT count(*) FROM post_pos_sales_days('82900000-0000-0000-0000-0000000000a1', '2026-03-02', '2026-03-02');
SELECT is(pg_temp.net('40', 'd1') || ':' || pg_temp.net('40', 'd2'), '172.00:0', 'Post now applies a new brand to an old day');

-- Payroll reads the tips role. The start of sales posting sets it.
SELECT save_sales_posting_settings('82900000-0000-0000-0000-0000000000b1', '2026-03-01', 0);
SELECT is((SELECT a.account_type::text FROM chart_of_accounts a WHERE a.id = get_ledger_account('82900000-0000-0000-0000-0000000000b1', 'tips_payable', '', false)),
  'liability', 'the start of sales posting sets the account for tips owed');
SELECT lives_ok($$SELECT payroll_account('82900000-0000-0000-0000-0000000000b1', 'tips_payable')$$, 'payroll finds the account for tips owed');
SELECT save_sales_posting_settings('82900000-0000-0000-0000-0000000000b1', '2026-03-01', 1);
SELECT is((SELECT count(*)::int FROM chart_of_accounts WHERE restaurant_id = '82900000-0000-0000-0000-0000000000b1'), 1, 'a second save adds no account');
SELECT is(get_ledger_account('82900000-0000-0000-0000-0000000000a1', 'tips_payable', '', false), '82900000-0000-0000-0000-000000000022'::uuid, 'the start keeps the account that the owner chose');

SELECT * FROM finish();
ROLLBACK;
