-- The fourth review: a rule that is off, an unpaid rest, a deposit with no day, and two registers. Invented data only.
BEGIN;
SELECT plan(26);
SET LOCAL role TO postgres;

INSERT INTO auth.users (id, email) VALUES
  ('82f20000-0000-0000-0000-000000000001', 'sales17-owner@example.com'),
  ('82f20000-0000-0000-0000-000000000002', 'sales17-outsider@example.com'),
  ('82f20000-0000-0000-0000-000000000003', 'sales17-staff@example.com');
INSERT INTO restaurants (id, name, timezone) VALUES
  ('82f20000-0000-0000-0000-0000000000a1', 'Sales Test A17', 'America/Chicago'),
  ('82f20000-0000-0000-0000-0000000000b1', 'Sales Test B17', 'America/Chicago');
INSERT INTO user_restaurants (user_id, restaurant_id, role) VALUES
  ('82f20000-0000-0000-0000-000000000001', '82f20000-0000-0000-0000-0000000000a1', 'owner'), ('82f20000-0000-0000-0000-000000000002', '82f20000-0000-0000-0000-0000000000b1', 'owner'), ('82f20000-0000-0000-0000-000000000003', '82f20000-0000-0000-0000-0000000000a1', 'staff')
ON CONFLICT (user_id, restaurant_id) DO UPDATE SET role = EXCLUDED.role;
DELETE FROM chart_of_accounts WHERE restaurant_id IN ('82f20000-0000-0000-0000-0000000000a1', '82f20000-0000-0000-0000-0000000000b1');
-- The account codes are not the usual codes. The code must not read them.
INSERT INTO chart_of_accounts (id, restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance) VALUES
  ('82f20000-0000-0000-0000-000000000010', '82f20000-0000-0000-0000-0000000000a1', '1000', 'Test Bank Cash', 'asset', 'cash', 'debit'),
  ('82f20000-0000-0000-0000-000000000011', '82f20000-0000-0000-0000-0000000000a1', 'A11', 'Card Payments Receivable', 'asset', 'accounts_receivable', 'debit'),
  ('82f20000-0000-0000-0000-000000000012', '82f20000-0000-0000-0000-0000000000a1', 'A12', 'Undeposited Funds', 'asset', 'cash', 'debit'),
  ('82f20000-0000-0000-0000-000000000013', '82f20000-0000-0000-0000-0000000000a1', 'A13', 'Delivery Partner Receivable', 'asset', 'accounts_receivable', 'debit'),
  ('82f20000-0000-0000-0000-000000000021', '82f20000-0000-0000-0000-0000000000a1', 'L21', 'Sales Tax Payable', 'liability', 'other_liabilities', 'credit'),
  ('82f20000-0000-0000-0000-000000000022', '82f20000-0000-0000-0000-0000000000a1', 'L22', 'Tips Payable', 'liability', 'payroll_liabilities', 'credit'),
  ('82f20000-0000-0000-0000-000000000023', '82f20000-0000-0000-0000-0000000000a1', 'L23', 'Gift Card Liability', 'liability', 'deferred_revenue', 'credit'),
  ('82f20000-0000-0000-0000-000000000040', '82f20000-0000-0000-0000-0000000000a1', 'R40', 'Food Sales', 'revenue', 'food_sales', 'credit'),
  ('82f20000-0000-0000-0000-000000000041', '82f20000-0000-0000-0000-0000000000a1', 'R41', 'Beverage Sales', 'revenue', 'beverage_sales', 'credit'),
  ('82f20000-0000-0000-0000-000000000042', '82f20000-0000-0000-0000-0000000000a1', 'R42', 'Discounts Given', 'revenue', 'other_income', 'debit'),
  ('82f20000-0000-0000-0000-000000000043', '82f20000-0000-0000-0000-0000000000a1', 'R43', 'Refunds & Returns', 'revenue', 'other_income', 'debit'),
  ('82f20000-0000-0000-0000-000000000044', '82f20000-0000-0000-0000-0000000000a1', 'R44', 'Gift Card Redemptions', 'revenue', 'other_income', 'credit'),
  ('82f20000-0000-0000-0000-000000000061', '82f20000-0000-0000-0000-0000000000a1', 'E61', 'Credit Card Fees', 'expense', 'other_expenses', 'debit'),
  ('82f20000-0000-0000-0000-000000000062', '82f20000-0000-0000-0000-0000000000a1', 'E62', 'Cash Over / Short', 'expense', 'other_expenses', 'debit');
INSERT INTO ledger_account_roles (restaurant_id, role, qualifier, account_id) VALUES
  ('82f20000-0000-0000-0000-0000000000a1', 'sales', '', '82f20000-0000-0000-0000-000000000040'),
  ('82f20000-0000-0000-0000-0000000000a1', 'sales', 'Drinks', '82f20000-0000-0000-0000-000000000041'),
  ('82f20000-0000-0000-0000-0000000000a1', 'discounts', '', '82f20000-0000-0000-0000-000000000042'),
  ('82f20000-0000-0000-0000-0000000000a1', 'refunds', '', '82f20000-0000-0000-0000-000000000043'),
  ('82f20000-0000-0000-0000-0000000000a1', 'sales_tax_payable', '', '82f20000-0000-0000-0000-000000000021'),
  ('82f20000-0000-0000-0000-0000000000a1', 'tips_payable', '', '82f20000-0000-0000-0000-000000000022'),
  ('82f20000-0000-0000-0000-0000000000a1', 'gift_card_liability', '', '82f20000-0000-0000-0000-000000000023'),
  ('82f20000-0000-0000-0000-0000000000a1', 'card_receivable', '', '82f20000-0000-0000-0000-000000000011'),
  ('82f20000-0000-0000-0000-0000000000a1', 'cash_receivable', '', '82f20000-0000-0000-0000-000000000012'),
  ('82f20000-0000-0000-0000-0000000000a1', 'delivery_receivable', '', '82f20000-0000-0000-0000-000000000013'),
  ('82f20000-0000-0000-0000-0000000000a1', 'card_fees', '', '82f20000-0000-0000-0000-000000000061'),
  ('82f20000-0000-0000-0000-0000000000a1', 'cash_over_short', '', '82f20000-0000-0000-0000-000000000062');

CREATE FUNCTION pg_temp.sale(d date, ext text, nm text, amt numeric, typ text DEFAULT 'sale', adj text DEFAULT NULL, cat uuid DEFAULT NULL, poscat text DEFAULT NULL, src text DEFAULT 'toast', parent uuid DEFAULT NULL)
RETURNS uuid LANGUAGE sql AS $$
  INSERT INTO unified_sales (restaurant_id, pos_system, external_order_id, external_item_id, item_name, quantity, unit_price, total_price, sale_date, item_type, adjustment_type, category_id, is_categorized, pos_category, parent_sale_id)
  VALUES ('82f20000-0000-0000-0000-0000000000a1', src, 'o-' || d, ext, nm, 1, amt, amt, d, typ, adj, cat, cat IS NOT NULL, poscat, parent) RETURNING id $$;
CREATE FUNCTION pg_temp.pay(d date, guid text, typ text, amt numeric, tip numeric DEFAULT 0, st text DEFAULT 'CAPTURED')
RETURNS void LANGUAGE sql AS $$
  INSERT INTO toast_payments (restaurant_id, toast_payment_guid, toast_order_guid, payment_type, amount, tip_amount, payment_date, payment_status, raw_json)
  VALUES ('82f20000-0000-0000-0000-0000000000a1', guid, 'o-' || d, typ, amt, tip, d, st, '{}') $$;
CREATE FUNCTION pg_temp.post(d date) RETURNS text LANGUAGE sql AS $$
  SELECT string_agg(status, ',') FROM post_pos_sales_days('82f20000-0000-0000-0000-0000000000a1', d, d) $$;
CREATE FUNCTION pg_temp.active(d date) RETURNS SETOF journal_entries LANGUAGE sql AS $$
  SELECT * FROM journal_entries WHERE restaurant_id = '82f20000-0000-0000-0000-0000000000a1' AND reference_type = 'pos_sales_day'
    AND reference_key LIKE d || ':%' AND reversed_by_entry_id IS NULL AND reverses_entry_id IS NULL $$;
CREATE FUNCTION pg_temp.st(d date) RETURNS text LANGUAGE sql AS $$
  SELECT status FROM pos_sales_days WHERE restaurant_id = '82f20000-0000-0000-0000-0000000000a1' AND sale_date = d $$;
-- The debit and the credit of one account in the active entry of a day.
CREATE FUNCTION pg_temp.dr(d date, a text) RETURNS numeric LANGUAGE sql AS $$
  SELECT COALESCE(sum(l.debit_amount), 0) FROM pg_temp.active(d) e JOIN journal_entry_lines l ON l.journal_entry_id = e.id
  WHERE l.account_id = ('82f20000-0000-0000-0000-0000000000' || a)::uuid $$;
CREATE FUNCTION pg_temp.cr(d date, a text) RETURNS numeric LANGUAGE sql AS $$
  SELECT COALESCE(sum(l.credit_amount), 0) FROM pg_temp.active(d) e JOIN journal_entry_lines l ON l.journal_entry_id = e.id
  WHERE l.account_id = ('82f20000-0000-0000-0000-0000000000' || a)::uuid $$;
CREATE FUNCTION pg_temp.age() RETURNS void LANGUAGE sql AS $$
  UPDATE pos_sales_day_changes SET created_at = now() - interval '1 hour' WHERE restaurant_id = '82f20000-0000-0000-0000-0000000000a1' $$;
CREATE FUNCTION pg_temp.marks(d date) RETURNS int LANGUAGE sql AS $$
  SELECT count(*)::int FROM pos_sales_day_changes WHERE restaurant_id = '82f20000-0000-0000-0000-0000000000a1' AND sale_date = d $$;

INSERT INTO connected_banks (id, restaurant_id, stripe_financial_account_id, institution_name, status, data_current_through) VALUES
  ('82f20000-0000-0000-0000-0000000000c1', '82f20000-0000-0000-0000-0000000000a1', 'fa_sales_17', 'Test Bank', 'connected', now());
INSERT INTO deposit_match_rules (id, restaurant_id, pos_source, rail, connected_bank_id, settlement, lag_days_min, lag_days_max, fee_pct_min, fee_pct_max, source_config) VALUES
  ('82f20000-0000-0000-0000-0000000000d1', '82f20000-0000-0000-0000-0000000000a1', 'toast', 'card', '82f20000-0000-0000-0000-0000000000c1', 'net', 1, 3, 1, 4, '{"card_payment_type":"CREDIT"}');
CREATE FUNCTION pg_temp.dep(n text, d timestamptz, amt numeric, cat uuid DEFAULT NULL) RETURNS void LANGUAGE sql AS $$
  INSERT INTO bank_transactions (id, restaurant_id, connected_bank_id, stripe_transaction_id, transaction_date, description, amount, category_id, is_categorized)
  VALUES (('82f20000-0000-0000-0000-0000000000' || n)::uuid, '82f20000-0000-0000-0000-0000000000a1', '82f20000-0000-0000-0000-0000000000c1', 'txn17_' || n, d, 'TOAST DEP', amt, cat, cat IS NOT NULL) $$;
CREATE FUNCTION pg_temp.bal(a text) RETURNS numeric LANGUAGE sql AS $$
  SELECT COALESCE(sum(l.debit_amount - l.credit_amount), 0) FROM journal_entry_lines l WHERE l.account_id = ('82f20000-0000-0000-0000-0000000000' || a)::uuid $$;
SELECT set_config('request.jwt.claims', '{"sub":"82f20000-0000-0000-0000-000000000001","role":"authenticated"}', true);

CREATE FUNCTION pg_temp.entry(n text) RETURNS uuid LANGUAGE sql AS $$
  SELECT id FROM journal_entries WHERE reference_type = 'bank_transaction' AND reference_id = ('82f20000-0000-0000-0000-0000000000' || n)::uuid
    AND reversed_by_entry_id IS NULL AND reverses_entry_id IS NULL $$;
CREATE FUNCTION pg_temp.links(n text) RETURNS text LANGUAGE sql AS $$
  SELECT string_agg(to_char(i.business_date, 'MM-DD') || ' ' || l.state, ',') FROM deposit_match_links l JOIN deposit_match_items i ON i.id = l.item_id
  WHERE l.bank_transaction_id = ('82f20000-0000-0000-0000-0000000000' || n)::uuid $$;
CREATE FUNCTION pg_temp.cat(n text) RETURNS text LANGUAGE sql AS $$
  SELECT right(category_id::text, 2) FROM bank_transactions WHERE id = ('82f20000-0000-0000-0000-0000000000' || n)::uuid $$;
CREATE FUNCTION pg_temp.refresh(d1 date, d2 date DEFAULT NULL) RETURNS void LANGUAGE sql AS $$
  SELECT refresh_deposit_matches('82f20000-0000-0000-0000-0000000000a1', d1, COALESCE(d2, d1)) $$;
CREATE FUNCTION pg_temp.day(d date, n text, amt numeric) RETURNS void LANGUAGE sql AS $$
  SELECT pg_temp.sale(d, 's' || n, 'Pretzel', amt); SELECT pg_temp.pay(d, 'p' || n, 'CREDIT', amt); SELECT pg_temp.post(d) $$;
CREATE FUNCTION pg_temp.as_user() RETURNS void LANGUAGE sql AS $$ SELECT set_config('request.jwt.claims', '{"sub":"82f20000-0000-0000-0000-000000000001","role":"authenticated"}', true) $$;
CREATE FUNCTION pg_temp.as_cron() RETURNS void LANGUAGE sql AS $$ SELECT set_config('request.jwt.claims', '', true) $$;
CREATE FUNCTION pg_temp.reason(n text) RETURNS text LANGUAGE sql AS $$
  SELECT reason FROM get_card_deposits_to_check('82f20000-0000-0000-0000-0000000000a1') WHERE bank_transaction_id = ('82f20000-0000-0000-0000-0000000000' || n)::uuid $$;
CREATE FUNCTION pg_temp.waits(n text) RETURNS boolean LANGUAGE sql AS $$ SELECT bank_line_waits_for_deposit(('82f20000-0000-0000-0000-0000000000' || n)::uuid) $$;
CREATE FUNCTION pg_temp.sweep() RETURNS void LANGUAGE sql AS $$ SELECT apply_rules_to_bank_transactions_internal('82f20000-0000-0000-0000-0000000000a1', 100, true) $$;
-- Post a day, its deposit and its match.
CREATE FUNCTION pg_temp.full_day(d date, n text, amt numeric, paid numeric) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_temp.day(d, n, amt);
  PERFORM pg_temp.dep(n, (deposit_match_business_days_after(d, 1) + time '12:00') AT TIME ZONE 'UTC', paid);
  PERFORM pg_temp.refresh(d);
END $$;
CREATE TEMP TABLE kept (n text, id uuid);
SELECT save_sales_posting_settings('82f20000-0000-0000-0000-0000000000a1', '2026-03-02', 5);
INSERT INTO chart_of_accounts (id, restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance) VALUES
  ('82f20000-0000-0000-0000-000000000014', '82f20000-0000-0000-0000-0000000000a1', 'A14', 'New Card Receivable', 'asset', 'accounts_receivable', 'debit');

INSERT INTO chart_of_accounts (id, restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance) VALUES
  ('82f20000-0000-0000-0000-000000000045', '82f20000-0000-0000-0000-0000000000a1', 'R45', 'Uncategorized Income', 'revenue', 'other_income', 'credit'),
  ('82f20000-0000-0000-0000-000000000015', '82f20000-0000-0000-0000-0000000000a1', 'A15', 'Second Bank', 'asset', 'cash', 'debit');
INSERT INTO connected_banks (id, restaurant_id, stripe_financial_account_id, institution_name, status, data_current_through, ledger_account_id) VALUES
  ('82f20000-0000-0000-0000-0000000000c2', '82f20000-0000-0000-0000-0000000000a1', 'fa_sales_17b', 'Second Bank', 'connected', now(), '82f20000-0000-0000-0000-000000000015');
CREATE FUNCTION pg_temp.keep(k text) RETURNS void LANGUAGE sql AS $$ INSERT INTO kept VALUES (k, pg_temp.entry(k)) $$;
CREATE FUNCTION pg_temp.same(k text) RETURNS boolean LANGUAGE sql AS $$ SELECT COALESCE(pg_temp.entry(k) = (SELECT id FROM kept WHERE n = k), false) $$;
CREATE FUNCTION pg_temp.job() RETURNS void LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_temp.as_cron(); PERFORM post_due_card_deposits(); PERFORM pg_temp.as_user(); END $$;
CREATE FUNCTION pg_temp.hourly() RETURNS void LANGUAGE plpgsql AS $$ BEGIN
  PERFORM pg_temp.as_cron(); PERFORM refresh_due_deposit_matches(); PERFORM post_due_card_deposits(); PERFORM pg_temp.as_user(); END $$;
CREATE FUNCTION pg_temp.act(n text) RETURNS text LANGUAGE sql AS $$
  SELECT x.reason || ' ' || (to_jsonb(x)->>'action') FROM get_card_deposits_to_check('82f20000-0000-0000-0000-0000000000a1') x WHERE x.bank_transaction_id = ('82f20000-0000-0000-0000-0000000000' || n)::uuid $$;
-- The card lines of the active entry: account and amount (credit less debit).
CREATE FUNCTION pg_temp.card(k text) RETURNS text LANGUAGE sql AS $$
  SELECT string_agg(right(l.account_id::text, 2) || ' ' || (l.credit_amount - l.debit_amount), ', ' ORDER BY l.account_id)
  FROM journal_entry_lines l WHERE l.journal_entry_id = pg_temp.entry(k) AND right(l.account_id::text, 2) IN ('11', '14') $$;

CREATE FUNCTION pg_temp.confirm(n text) RETURNS text LANGUAGE sql AS $$ SELECT confirm_card_deposit_match('82f20000-0000-0000-0000-0000000000a1', ('82f20000-0000-0000-0000-0000000000' || n)::uuid) $$;
-- The line of a pair that has the suggestion, and the other line.
CREATE FUNCTION pg_temp.pair(d date, a text, b text) RETURNS TABLE (hit text, other text) LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_temp.day(d, a, 500);
  PERFORM pg_temp.dep(a, d + 1 + time '12:00', 485); PERFORM pg_temp.dep(b, d + 1 + time '13:00', 486);
  UPDATE bank_transactions SET created_at = now() - interval '1 hour' WHERE restaurant_id = '82f20000-0000-0000-0000-0000000000a1';
  PERFORM pg_temp.refresh(d);
  RETURN QUERY SELECT CASE WHEN pg_temp.links(a) IS NULL THEN b ELSE a END, CASE WHEN pg_temp.links(a) IS NULL THEN a ELSE b END;
END $$;
CREATE FUNCTION pg_temp.old() RETURNS void LANGUAGE sql AS $$ UPDATE bank_transactions SET created_at = now() - interval '2 days' WHERE restaurant_id = '82f20000-0000-0000-0000-0000000000a1' $$;
CREATE FUNCTION pg_temp.rule_on(p boolean) RETURNS void LANGUAGE sql AS $$ UPDATE deposit_match_rules SET active = p WHERE restaurant_id = '82f20000-0000-0000-0000-0000000000a1' $$;
CREATE FUNCTION pg_temp.refund(d date, p text, amt numeric) RETURNS void LANGUAGE sql AS $$
  SELECT pg_temp.sale(d, 'p' || p || '_refund', 'Refund - CREDIT', -amt, 'refund'); SELECT pg_temp.post(d) $$;

-- 1. The owner turns the rule off, and then a refund arrives
SELECT pg_temp.full_day('2026-03-03', 'e1', 1000, 975); SELECT pg_temp.job();
SELECT is(pg_temp.card('e1'), '11 1000.00', '1: the deposit posts');
SELECT pg_temp.rule_on(false); SELECT pg_temp.refund('2026-03-03', 'e1', 50); SELECT pg_temp.hourly();
SELECT is(pg_temp.entry('e1'), NULL, '1: with the rule off, a refund still reverses the deposit');
SELECT is(pg_temp.reason('e1'), 'amount_changed', '1: the owner sees it');
SELECT pg_temp.hourly(); SELECT pg_temp.hourly();
SELECT is(pg_temp.entry('e1'), NULL, '1: the old amount of the match item does not post it again');
-- A small refund stays in the limits, so the deposit posts again with a smaller fee
SELECT pg_temp.rule_on(true); SELECT pg_temp.full_day('2026-03-09', 'e2', 1000, 975); SELECT pg_temp.job();
SELECT pg_temp.rule_on(false); SELECT pg_temp.refund('2026-03-09', 'e2', 10); SELECT pg_temp.hourly();
SELECT is(pg_temp.card('e2'), '11 990.00', '1: with the rule off, a small refund changes the fee');
-- 20 days later the rule is on again. The day is older than the 14 days of the job.
SELECT pg_temp.rule_on(true); SELECT pg_temp.hourly(); SELECT pg_temp.hourly();
SELECT is(pg_temp.card('e2') || ' ' || COALESCE(pg_temp.entry('e1')::text, 'none'), '11 990.00 none', '1: the rule is on again, and nothing changes');
SELECT is((SELECT sum(l.debit_amount - l.credit_amount) FROM journal_entry_lines l JOIN journal_entries e ON e.id = l.journal_entry_id
  WHERE right(l.account_id::text, 2) = '11' AND e.entry_date BETWEEN '2026-03-09' AND '2026-03-10'), 0.00, '1: no card money stays with no message');

-- 2. Two deposits pay one day. The bank deletes one line, and sends it again.
SELECT pg_temp.day('2026-03-16', 'e3', 200);
SELECT pg_temp.dep('e3', '2026-03-17 12:00+00', 97); SELECT pg_temp.dep('e4', '2026-03-17 13:00+00', 97); SELECT pg_temp.old();
SELECT pg_temp.refresh('2026-03-16');
INSERT INTO deposit_match_links (restaurant_id, item_id, bank_transaction_id, allocated_amount, method, state)
SELECT i.restaurant_id, i.id, b.id, 97, 'manual', 'confirmed' FROM deposit_match_items i, bank_transactions b
WHERE i.rule_id = '82f20000-0000-0000-0000-0000000000d1' AND i.business_date = '2026-03-16' AND b.id IN ('82f20000-0000-0000-0000-0000000000e3', '82f20000-0000-0000-0000-0000000000e4');
SELECT pg_temp.refresh('2026-03-16'); SELECT pg_temp.job(); SELECT pg_temp.keep('e3');
SELECT reverse_bank_transaction_entries('82f20000-0000-0000-0000-0000000000e4', 'deleted');
DELETE FROM bank_transactions WHERE id = '82f20000-0000-0000-0000-0000000000e4';
SELECT pg_temp.dep('e5', '2026-03-17 13:00+00', 97); SELECT pg_temp.dep('b9', '2026-03-17 14:00+00', 3); SELECT pg_temp.old(); SELECT pg_temp.hourly();
SELECT is(pg_temp.waits('e5') || ' ' || pg_temp.act('e5'), 'true fits_day confirm', '2: the new line fits the unpaid rest of the day');
SELECT is(pg_temp.waits('b9'), false, '2: the fee of a paid day is no unpaid rest');
SELECT is(pg_temp.confirm('e5') || ' ' || pg_temp.card('e5') || ' ' || pg_temp.same('e3'), 'posted 11 100.00 true', '2: it posts, and the other deposit does not change');
SELECT pg_temp.dep('b8', '2026-03-17 14:00+00', 97); SELECT pg_temp.old();
SELECT is(pg_temp.waits('b8'), false, '2: a third deposit does not fit the day');

-- 3. A line with the text of the rule, but with no sales day
SELECT pg_temp.dep('b1', '2026-04-15 12:00+00', 777); SELECT pg_temp.old(); SELECT pg_temp.refresh('2026-04-13');
SELECT is(pg_temp.waits('b1'), false, '3: a rule with no text does not hold a line that fits no day');
UPDATE deposit_match_rules SET descriptor_pattern = 'toast' WHERE restaurant_id = '82f20000-0000-0000-0000-0000000000a1';
SELECT is(pg_temp.act('b1'), 'fits_no_day category', '3: the owner sees a card deposit that fits no day');
INSERT INTO categorization_rules (restaurant_id, rule_name, applies_to, description_pattern, description_match_type, category_id, priority, is_active, auto_apply)
VALUES ('82f20000-0000-0000-0000-0000000000a1', 'Toast money', 'bank_transactions', 'toast', 'contains', '82f20000-0000-0000-0000-000000000040', 9, true, true);
SELECT pg_temp.as_cron(); SELECT pg_temp.sweep(); SELECT pg_temp.as_user();
SELECT is(pg_temp.cat('b1'), NULL, '3: a bank rule does not make it a sale');
SELECT lives_ok($$SELECT ledger_set_bank_category('82f20000-0000-0000-0000-0000000000b1', '82f20000-0000-0000-0000-000000000040', 'x', 'user', true)$$, '3: a person can choose the category');
SELECT is(pg_temp.reason('b1'), NULL, '3: then the line leaves the list');
UPDATE categorization_rules SET is_active = false WHERE restaurant_id = '82f20000-0000-0000-0000-0000000000a1';
UPDATE deposit_match_rules SET descriptor_pattern = NULL WHERE restaurant_id = '82f20000-0000-0000-0000-0000000000a1';

-- The rule goes off: the lines that waited are free for the bank rules
SELECT pg_temp.day('2026-04-20', 'b2', 300); SELECT pg_temp.dep('b2', '2026-04-21 12:00+00', 291); SELECT pg_temp.old();
UPDATE deposit_match_items SET computed_at = now() WHERE restaurant_id = '82f20000-0000-0000-0000-0000000000a1';
INSERT INTO deposit_match_items (restaurant_id, rule_id, business_date, expected_amount, source_row_count, status, computed_at) VALUES ('82f20000-0000-0000-0000-0000000000a1', '82f20000-0000-0000-0000-0000000000d1', '2026-04-20', 300, 1, 'pending', now())
ON CONFLICT (restaurant_id, rule_id, business_date) DO NOTHING;
UPDATE bank_transactions SET rules_evaluated_at = now() WHERE id = '82f20000-0000-0000-0000-0000000000b2';
SELECT is(pg_temp.waits('b2'), true, 'the line waits');
SELECT pg_temp.rule_on(false);
SELECT is((SELECT rules_evaluated_at FROM bank_transactions WHERE id = '82f20000-0000-0000-0000-0000000000b2'), '-infinity'::timestamptz, 'the rule is off, and the sweep reads the line again');
SELECT pg_temp.rule_on(true);

-- 4. The accountant
INSERT INTO auth.users (id, email) VALUES ('82f20000-0000-0000-0000-000000000005', 'sales17-accountant@example.com');
INSERT INTO user_restaurants (user_id, restaurant_id, role) VALUES ('82f20000-0000-0000-0000-000000000005', '82f20000-0000-0000-0000-0000000000a1', 'collaborator_accountant');
CREATE TEMP TABLE p1 AS SELECT * FROM pg_temp.pair('2026-04-28', 'b3', 'b4');
SELECT set_config('request.jwt.claims', '{"sub":"82f20000-0000-0000-0000-000000000005","role":"authenticated"}', true);
SELECT is(user_has_capability('82f20000-0000-0000-0000-0000000000a1', 'view:pos_sales'), false, '4: the accountant does not see the register sales');
SELECT lives_ok($$SELECT pg_temp.confirm((SELECT hit FROM p1))$$, '4: the accountant can confirm a match');
SELECT throws_ok($$SELECT pg_temp.refresh('2026-04-28')$$, '42501', NULL, '4: the accountant still cannot start a refresh');
SELECT pg_temp.as_user();
SELECT is(pg_temp.card((SELECT hit FROM p1)), '11 500.00', '4: the deposit posted');

-- 5. Two registers suggest the same deposit
INSERT INTO deposit_match_rules (id, restaurant_id, pos_source, rail, connected_bank_id, settlement, lag_days_min, lag_days_max, fee_pct_min, fee_pct_max, source_config) VALUES
  ('82f20000-0000-0000-0000-0000000000d2', '82f20000-0000-0000-0000-0000000000a1', 'revel', 'card', '82f20000-0000-0000-0000-0000000000c1', 'net', 1, 3, 1, 4, '{"card_payment_types":["card"]}');
SELECT pg_temp.day('2026-05-05', 'b5', 600); SELECT pg_temp.dep('b5', '2026-05-06 12:00+00', 585); SELECT pg_temp.old();
SELECT pg_temp.refresh('2026-05-05');
DELETE FROM deposit_match_links WHERE bank_transaction_id = '82f20000-0000-0000-0000-0000000000b5';
INSERT INTO deposit_match_items (id, restaurant_id, rule_id, business_date, expected_amount, status, computed_at) VALUES ('82f20000-0000-0000-0000-0000000000f2', '82f20000-0000-0000-0000-0000000000a1', '82f20000-0000-0000-0000-0000000000d2', '2026-05-05', 608, 'needs_review', now());
INSERT INTO deposit_match_links (restaurant_id, item_id, bank_transaction_id, allocated_amount, method, state)
SELECT i.restaurant_id, i.id, '82f20000-0000-0000-0000-0000000000b5', 585, 'auto', 'suggested' FROM deposit_match_items i WHERE i.restaurant_id = '82f20000-0000-0000-0000-0000000000a1' AND i.business_date = '2026-05-05';
SELECT is((SELECT reason || ' ' || expected_amount FROM get_card_deposits_to_check('82f20000-0000-0000-0000-0000000000a1') WHERE bank_transaction_id = '82f20000-0000-0000-0000-0000000000b5'), 'suggested 600.00', '5: the owner sees the day that the button confirms');
SELECT is(pg_temp.confirm('b5') || ' ' || pg_temp.links('b5'), 'posted 05-05 confirmed', '5: the confirm takes one match and deletes the other suggestion');
DELETE FROM deposit_match_rules WHERE id = '82f20000-0000-0000-0000-0000000000d2';

-- 6. A line that fits 2 days together, with no suggestion
SELECT pg_temp.day('2026-05-12', 'b6', 100); SELECT pg_temp.day('2026-05-13', 'b7', 300); SELECT pg_temp.dep('b6', '2026-05-14 12:00+00', 390); SELECT pg_temp.old();
SELECT pg_temp.refresh('2026-05-12', '2026-05-13');
DELETE FROM deposit_match_links WHERE bank_transaction_id = '82f20000-0000-0000-0000-0000000000b6';
SELECT is((SELECT reason || ' ' || (to_jsonb(x)->>'action') || ' ' || expected_amount FROM get_card_deposits_to_check('82f20000-0000-0000-0000-0000000000a1') x WHERE bank_transaction_id = '82f20000-0000-0000-0000-0000000000b6'), 'fits_days confirm 400.00', '6: the owner sees the 2 days, and can confirm them');
SELECT is(pg_temp.confirm('b6') || ' ' || pg_temp.card('b6') || ' ' || (SELECT count(*) FROM card_deposit_paid_days WHERE bank_transaction_id = '82f20000-0000-0000-0000-0000000000b6'), 'posted 11 400.00 2', '6: the deposit pays the 2 days');

SELECT * FROM finish();
ROLLBACK;
