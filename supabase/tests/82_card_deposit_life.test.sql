-- The life of a card deposit after it posts: outage, bank rule, similar days, late refund, reconcile.
-- Model: specs/tla/ledger-card-deposit. Invented data only.
BEGIN;
SELECT plan(26);
SET LOCAL role TO postgres;

INSERT INTO auth.users (id, email) VALUES
  ('82a00000-0000-0000-0000-000000000001', 'sales10-owner@example.com'),
  ('82a00000-0000-0000-0000-000000000002', 'sales10-outsider@example.com'),
  ('82a00000-0000-0000-0000-000000000003', 'sales10-staff@example.com');
INSERT INTO restaurants (id, name, timezone) VALUES
  ('82a00000-0000-0000-0000-0000000000a1', 'Sales Test A10', 'America/Chicago'),
  ('82a00000-0000-0000-0000-0000000000b1', 'Sales Test B10', 'America/Chicago');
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
CREATE FUNCTION pg_temp.st(d date) RETURNS text LANGUAGE sql AS $$
  SELECT status FROM pos_sales_days WHERE restaurant_id = '82a00000-0000-0000-0000-0000000000a1' AND sale_date = d $$;
-- The debit and the credit of one account in the active entry of a day.
CREATE FUNCTION pg_temp.dr(d date, a text) RETURNS numeric LANGUAGE sql AS $$
  SELECT COALESCE(sum(l.debit_amount), 0) FROM pg_temp.active(d) e JOIN journal_entry_lines l ON l.journal_entry_id = e.id
  WHERE l.account_id = ('82a00000-0000-0000-0000-0000000000' || a)::uuid $$;
CREATE FUNCTION pg_temp.cr(d date, a text) RETURNS numeric LANGUAGE sql AS $$
  SELECT COALESCE(sum(l.credit_amount), 0) FROM pg_temp.active(d) e JOIN journal_entry_lines l ON l.journal_entry_id = e.id
  WHERE l.account_id = ('82a00000-0000-0000-0000-0000000000' || a)::uuid $$;
CREATE FUNCTION pg_temp.age() RETURNS void LANGUAGE sql AS $$
  UPDATE pos_sales_day_changes SET created_at = now() - interval '1 hour' WHERE restaurant_id = '82a00000-0000-0000-0000-0000000000a1' $$;
CREATE FUNCTION pg_temp.marks(d date) RETURNS int LANGUAGE sql AS $$
  SELECT count(*)::int FROM pos_sales_day_changes WHERE restaurant_id = '82a00000-0000-0000-0000-0000000000a1' AND sale_date = d $$;

INSERT INTO connected_banks (id, restaurant_id, stripe_financial_account_id, institution_name, status, data_current_through) VALUES
  ('82a00000-0000-0000-0000-0000000000c1', '82a00000-0000-0000-0000-0000000000a1', 'fa_sales_10', 'Test Bank', 'connected', now());
INSERT INTO deposit_match_rules (id, restaurant_id, pos_source, rail, connected_bank_id, settlement, lag_days_min, lag_days_max, fee_pct_min, fee_pct_max, source_config) VALUES
  ('82a00000-0000-0000-0000-0000000000d1', '82a00000-0000-0000-0000-0000000000a1', 'toast', 'card', '82a00000-0000-0000-0000-0000000000c1', 'net', 1, 3, 1, 4, '{"card_payment_type":"CREDIT"}');
CREATE FUNCTION pg_temp.dep(n text, d timestamptz, amt numeric, cat uuid DEFAULT NULL) RETURNS void LANGUAGE sql AS $$
  INSERT INTO bank_transactions (id, restaurant_id, connected_bank_id, stripe_transaction_id, transaction_date, description, amount, category_id, is_categorized)
  VALUES (('82a00000-0000-0000-0000-0000000000' || n)::uuid, '82a00000-0000-0000-0000-0000000000a1', '82a00000-0000-0000-0000-0000000000c1', 'txn10_' || n, d, 'TOAST DEP', amt, cat, cat IS NOT NULL) $$;
CREATE FUNCTION pg_temp.bal(a text) RETURNS numeric LANGUAGE sql AS $$
  SELECT COALESCE(sum(l.debit_amount - l.credit_amount), 0) FROM journal_entry_lines l WHERE l.account_id = ('82a00000-0000-0000-0000-0000000000' || a)::uuid $$;
SELECT set_config('request.jwt.claims', '{"sub":"82a00000-0000-0000-0000-000000000001","role":"authenticated"}', true);

CREATE FUNCTION pg_temp.entry(n text) RETURNS uuid LANGUAGE sql AS $$
  SELECT id FROM journal_entries WHERE reference_type = 'bank_transaction' AND reference_id = ('82a00000-0000-0000-0000-0000000000' || n)::uuid
    AND reversed_by_entry_id IS NULL AND reverses_entry_id IS NULL $$;
CREATE FUNCTION pg_temp.links(n text) RETURNS text LANGUAGE sql AS $$
  SELECT string_agg(to_char(i.business_date, 'MM-DD') || ' ' || l.state, ',') FROM deposit_match_links l JOIN deposit_match_items i ON i.id = l.item_id
  WHERE l.bank_transaction_id = ('82a00000-0000-0000-0000-0000000000' || n)::uuid $$;
CREATE FUNCTION pg_temp.cat(n text) RETURNS text LANGUAGE sql AS $$
  SELECT right(category_id::text, 2) FROM bank_transactions WHERE id = ('82a00000-0000-0000-0000-0000000000' || n)::uuid $$;
CREATE FUNCTION pg_temp.refresh(d1 date, d2 date DEFAULT NULL) RETURNS void LANGUAGE sql AS $$
  SELECT refresh_deposit_matches('82a00000-0000-0000-0000-0000000000a1', d1, COALESCE(d2, d1)) $$;
CREATE FUNCTION pg_temp.day(d date, n text, amt numeric) RETURNS void LANGUAGE sql AS $$
  SELECT pg_temp.sale(d, 's' || n, 'Pretzel', amt); SELECT pg_temp.pay(d, 'p' || n, 'CREDIT', amt); SELECT pg_temp.post(d) $$;
SELECT save_sales_posting_settings('82a00000-0000-0000-0000-0000000000a1', '2026-03-01', 5);
CREATE TEMP TABLE kept (n text, id uuid);

-- 1. A bank outage does not reverse a correct deposit
SELECT pg_temp.day('2026-03-09', 'e1', 200);
SELECT pg_temp.dep('e1', '2026-03-10 12:00+00', 194);
SELECT pg_temp.refresh('2026-03-09');
SELECT set_config('request.jwt.claims', '', true);
SELECT is(post_due_card_deposits(), 1, 'the deposit posts');
INSERT INTO kept VALUES ('e1', pg_temp.entry('e1'));
UPDATE connected_banks SET status = 'disconnected' WHERE id = '82a00000-0000-0000-0000-0000000000c1';
SELECT pg_temp.refresh('2026-03-09');
SELECT is(pg_temp.links('e1'), '03-09 confirmed', 'the refresh keeps the match of a bank that is offline');
UPDATE connected_banks SET status = 'connected' WHERE id = '82a00000-0000-0000-0000-0000000000c1';
SELECT post_due_card_deposits();
SELECT is(pg_temp.entry('e1'), (SELECT id FROM kept WHERE n = 'e1'), 'after the reconnect the same entry is active');
DELETE FROM deposit_match_links WHERE bank_transaction_id = '82a00000-0000-0000-0000-0000000000e1';
SELECT post_due_card_deposits();
SELECT is(pg_temp.entry('e1'), (SELECT id FROM kept WHERE n = 'e1'), 'an absent link alone reverses nothing');
SELECT is(pg_temp.bal('11'), 0.00, 'the money to collect stays clear');
-- A day from the outage that is older than 14 days
UPDATE connected_banks SET status = 'disconnected' WHERE id = '82a00000-0000-0000-0000-0000000000c1';
SELECT set_config('request.jwt.claims', '{"sub":"82a00000-0000-0000-0000-000000000001","role":"authenticated"}', true);
SELECT pg_temp.day(CURRENT_DATE - 40, 'eo', 700);
SELECT pg_temp.refresh(CURRENT_DATE - 40);
SELECT pg_temp.dep('b0', (deposit_match_business_days_after(CURRENT_DATE - 40, 1) + time '12:00') AT TIME ZONE 'UTC', 679);
SELECT set_config('request.jwt.claims', '', true);
UPDATE connected_banks SET status = 'connected', data_current_through = now() WHERE id = '82a00000-0000-0000-0000-0000000000c1';
SELECT refresh_due_deposit_matches();
SELECT is(pg_temp.links('b0'), to_char(CURRENT_DATE - 40, 'MM-DD') || ' confirmed', 'after a reconnect the cron refresh goes back to the days of the outage');
SELECT post_due_card_deposits();

-- 2. A bank rule waits for the match
SELECT set_config('request.jwt.claims', '{"sub":"82a00000-0000-0000-0000-000000000001","role":"authenticated"}', true);
INSERT INTO categorization_rules (id, restaurant_id, rule_name, applies_to, description_pattern, description_match_type, category_id, priority, is_active, auto_apply)
VALUES ('82a00000-0000-0000-0000-00000000ff01', '82a00000-0000-0000-0000-0000000000a1', 'Toast money', 'bank_transactions', 'toast', 'contains', '82a00000-0000-0000-0000-000000000040', 9, true, true);
SELECT pg_temp.day('2026-03-16', 'e2', 300);
SELECT pg_temp.dep('e2', '2026-03-17 12:00+00', 291);
SELECT set_config('request.jwt.claims', '', true);
SELECT apply_rules_to_bank_transactions_internal('82a00000-0000-0000-0000-0000000000a1', 100, true);
SELECT is(pg_temp.cat('e2'), NULL, 'a rule does not take a new deposit before the match runs');
SELECT throws_ok($$SELECT ledger_set_bank_category('82a00000-0000-0000-0000-0000000000e2', '82a00000-0000-0000-0000-000000000040', 'x', 'ai', true)$$, 'LG042', NULL, 'the AI cannot take it');
SELECT pg_temp.refresh('2026-03-16');
SELECT apply_rules_to_bank_transactions_internal('82a00000-0000-0000-0000-0000000000a1', 100, true);
SELECT post_due_card_deposits();
SELECT is(pg_temp.cat('e2'), '11', 'the deposit clears the money to collect');
SELECT pg_temp.dep('b2', '2026-03-17 12:00+00', 5.55);
UPDATE bank_transactions SET created_at = now() - interval '2 days' WHERE id = '82a00000-0000-0000-0000-0000000000b2';
SELECT apply_rules_to_bank_transactions_internal('82a00000-0000-0000-0000-0000000000a1', 100, true);
SELECT is(pg_temp.cat('b2'), '40', 'a rule still takes a line that fits no open day');
-- The rule posted first, before the deposit rule was active
UPDATE deposit_match_rules SET active = false WHERE id = '82a00000-0000-0000-0000-0000000000d1';
SELECT set_config('request.jwt.claims', '{"sub":"82a00000-0000-0000-0000-000000000001","role":"authenticated"}', true);
SELECT pg_temp.day('2026-03-23', 'e3', 400);
SELECT pg_temp.dep('e3', '2026-03-24 12:00+00', 388);
SELECT set_config('request.jwt.claims', '', true);
SELECT apply_rules_to_bank_transactions_internal('82a00000-0000-0000-0000-0000000000a1', 100, true);
SELECT is(pg_temp.cat('e3'), '40', 'with no active deposit rule the bank rule posts');
UPDATE deposit_match_rules SET active = true WHERE id = '82a00000-0000-0000-0000-0000000000d1';
SELECT pg_temp.refresh('2026-03-23');
SELECT is(post_due_card_deposits(), 1, 'the cron job replaces the category of a rule');
SELECT is(pg_temp.cat('e3'), '11', 'the deposit is not a sale');
SELECT is((SELECT sum(l.credit_amount - l.debit_amount) FROM journal_entry_lines l JOIN journal_entries e ON e.id = l.journal_entry_id WHERE l.account_id = '82a00000-0000-0000-0000-000000000040' AND e.entry_date BETWEEN '2026-03-23' AND '2026-03-24'), 400.00, 'the sale counts one time');
UPDATE categorization_rules SET is_active = false WHERE id = '82a00000-0000-0000-0000-00000000ff01';

-- 3. A second day of almost the same size does not move the match of a posted deposit
SELECT set_config('request.jwt.claims', '{"sub":"82a00000-0000-0000-0000-000000000001","role":"authenticated"}', true);
SELECT pg_temp.day('2026-04-06', 'e4', 200);
SELECT pg_temp.dep('e4', '2026-04-07 12:00+00', 194);
SELECT pg_temp.refresh('2026-04-06');
SELECT set_config('request.jwt.claims', '', true);
SELECT post_due_card_deposits();
INSERT INTO kept VALUES ('e4', pg_temp.entry('e4'));
SELECT set_config('request.jwt.claims', '{"sub":"82a00000-0000-0000-0000-000000000001","role":"authenticated"}', true);
SELECT pg_temp.day('2026-04-07', 'e5', 201);
SELECT pg_temp.dep('e5', '2026-04-08 12:00+00', 195);
SELECT pg_temp.refresh('2026-04-06', '2026-04-07');
SELECT set_config('request.jwt.claims', '', true);
SELECT is(pg_temp.links('e4'), '04-06 confirmed', 'the posted deposit keeps its match');
SELECT is(pg_temp.links('e5'), '04-07 confirmed', 'the new deposit gets the other day');
SELECT is(post_due_card_deposits(), 1, 'only the new deposit posts');
SELECT is(pg_temp.entry('e4'), (SELECT id FROM kept WHERE n = 'e4'), 'the first entry is still active');

-- 4. A late refund with no date: a reconciled deposit never changes
SELECT set_config('request.jwt.claims', '{"sub":"82a00000-0000-0000-0000-000000000001","role":"authenticated"}', true);
UPDATE bank_transactions SET is_reconciled = true WHERE id = '82a00000-0000-0000-0000-0000000000e4';
SELECT pg_temp.sale('2026-04-06', 'pe4_refund', 'Refund - CREDIT', -10, 'refund');
SELECT pg_temp.sale('2026-04-07', 'pe5_refund', 'Refund - CREDIT', -10, 'refund');
SELECT pg_temp.post('2026-04-06');
SELECT pg_temp.post('2026-04-07');
SELECT pg_temp.refresh('2026-04-06', '2026-04-07');
SELECT set_config('request.jwt.claims', '', true);
SELECT post_due_card_deposits();
SELECT is(pg_temp.entry('e4'), (SELECT id FROM kept WHERE n = 'e4'), 'the cron job does not reverse a reconciled deposit');
SELECT is(pg_temp.entry('e5'), NULL, 'it reverses a deposit whose amounts no longer agree');
SELECT is(post_due_card_deposits(), 0, 'the next run has nothing to do');
SELECT set_config('request.jwt.claims', '{"sub":"82a00000-0000-0000-0000-000000000001","role":"authenticated"}', true);
SELECT is((SELECT status FROM post_card_deposits('82a00000-0000-0000-0000-0000000000a1', ARRAY['82a00000-0000-0000-0000-0000000000e4']::uuid[])), 'reconciled', 'a person cannot replace it');
SELECT is(pg_temp.entry('e4'), (SELECT id FROM kept WHERE n = 'e4'), 'the entry stays after the click');
SELECT results_eq($$SELECT right(bank_transaction_id::text, 2), reason, posted_amount, expected_amount FROM get_card_deposits_to_check('82a00000-0000-0000-0000-0000000000a1') ORDER BY 1$$,
  $$VALUES ('e4', 'reconciled', 200.00, 190.00), ('e5', 'amount_changed', NULL::numeric, 191.00)$$, 'the owner sees both deposits, with the reason and the amounts');

SELECT * FROM finish();
ROLLBACK;
