-- The second review of the card deposits: account change, start date, bank rules, register choice.
-- Models: specs/tla/ledger-card-deposit, specs/tla/ledger-sales-day (RegisterChoice). Invented data only.
BEGIN;
SELECT plan(45);
SET LOCAL role TO postgres;

INSERT INTO auth.users (id, email) VALUES
  ('82c00000-0000-0000-0000-000000000001', 'sales12-owner@example.com'),
  ('82c00000-0000-0000-0000-000000000002', 'sales12-outsider@example.com'),
  ('82c00000-0000-0000-0000-000000000003', 'sales12-staff@example.com');
INSERT INTO restaurants (id, name, timezone) VALUES
  ('82c00000-0000-0000-0000-0000000000a1', 'Sales Test A12', 'America/Chicago'),
  ('82c00000-0000-0000-0000-0000000000b1', 'Sales Test B12', 'America/Chicago');
INSERT INTO user_restaurants (user_id, restaurant_id, role) VALUES
  ('82c00000-0000-0000-0000-000000000001', '82c00000-0000-0000-0000-0000000000a1', 'owner'), ('82c00000-0000-0000-0000-000000000002', '82c00000-0000-0000-0000-0000000000b1', 'owner'), ('82c00000-0000-0000-0000-000000000003', '82c00000-0000-0000-0000-0000000000a1', 'staff')
ON CONFLICT (user_id, restaurant_id) DO UPDATE SET role = EXCLUDED.role;
DELETE FROM chart_of_accounts WHERE restaurant_id IN ('82c00000-0000-0000-0000-0000000000a1', '82c00000-0000-0000-0000-0000000000b1');
-- The account codes are not the usual codes. The code must not read them.
INSERT INTO chart_of_accounts (id, restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance) VALUES
  ('82c00000-0000-0000-0000-000000000010', '82c00000-0000-0000-0000-0000000000a1', '1000', 'Test Bank Cash', 'asset', 'cash', 'debit'),
  ('82c00000-0000-0000-0000-000000000011', '82c00000-0000-0000-0000-0000000000a1', 'A11', 'Card Payments Receivable', 'asset', 'accounts_receivable', 'debit'),
  ('82c00000-0000-0000-0000-000000000012', '82c00000-0000-0000-0000-0000000000a1', 'A12', 'Undeposited Funds', 'asset', 'cash', 'debit'),
  ('82c00000-0000-0000-0000-000000000013', '82c00000-0000-0000-0000-0000000000a1', 'A13', 'Delivery Partner Receivable', 'asset', 'accounts_receivable', 'debit'),
  ('82c00000-0000-0000-0000-000000000021', '82c00000-0000-0000-0000-0000000000a1', 'L21', 'Sales Tax Payable', 'liability', 'other_liabilities', 'credit'),
  ('82c00000-0000-0000-0000-000000000022', '82c00000-0000-0000-0000-0000000000a1', 'L22', 'Tips Payable', 'liability', 'payroll_liabilities', 'credit'),
  ('82c00000-0000-0000-0000-000000000023', '82c00000-0000-0000-0000-0000000000a1', 'L23', 'Gift Card Liability', 'liability', 'deferred_revenue', 'credit'),
  ('82c00000-0000-0000-0000-000000000040', '82c00000-0000-0000-0000-0000000000a1', 'R40', 'Food Sales', 'revenue', 'food_sales', 'credit'),
  ('82c00000-0000-0000-0000-000000000041', '82c00000-0000-0000-0000-0000000000a1', 'R41', 'Beverage Sales', 'revenue', 'beverage_sales', 'credit'),
  ('82c00000-0000-0000-0000-000000000042', '82c00000-0000-0000-0000-0000000000a1', 'R42', 'Discounts Given', 'revenue', 'other_income', 'debit'),
  ('82c00000-0000-0000-0000-000000000043', '82c00000-0000-0000-0000-0000000000a1', 'R43', 'Refunds & Returns', 'revenue', 'other_income', 'debit'),
  ('82c00000-0000-0000-0000-000000000044', '82c00000-0000-0000-0000-0000000000a1', 'R44', 'Gift Card Redemptions', 'revenue', 'other_income', 'credit'),
  ('82c00000-0000-0000-0000-000000000061', '82c00000-0000-0000-0000-0000000000a1', 'E61', 'Credit Card Fees', 'expense', 'other_expenses', 'debit'),
  ('82c00000-0000-0000-0000-000000000062', '82c00000-0000-0000-0000-0000000000a1', 'E62', 'Cash Over / Short', 'expense', 'other_expenses', 'debit');
INSERT INTO ledger_account_roles (restaurant_id, role, qualifier, account_id) VALUES
  ('82c00000-0000-0000-0000-0000000000a1', 'sales', '', '82c00000-0000-0000-0000-000000000040'),
  ('82c00000-0000-0000-0000-0000000000a1', 'sales', 'Drinks', '82c00000-0000-0000-0000-000000000041'),
  ('82c00000-0000-0000-0000-0000000000a1', 'discounts', '', '82c00000-0000-0000-0000-000000000042'),
  ('82c00000-0000-0000-0000-0000000000a1', 'refunds', '', '82c00000-0000-0000-0000-000000000043'),
  ('82c00000-0000-0000-0000-0000000000a1', 'sales_tax_payable', '', '82c00000-0000-0000-0000-000000000021'),
  ('82c00000-0000-0000-0000-0000000000a1', 'tips_payable', '', '82c00000-0000-0000-0000-000000000022'),
  ('82c00000-0000-0000-0000-0000000000a1', 'gift_card_liability', '', '82c00000-0000-0000-0000-000000000023'),
  ('82c00000-0000-0000-0000-0000000000a1', 'card_receivable', '', '82c00000-0000-0000-0000-000000000011'),
  ('82c00000-0000-0000-0000-0000000000a1', 'cash_receivable', '', '82c00000-0000-0000-0000-000000000012'),
  ('82c00000-0000-0000-0000-0000000000a1', 'delivery_receivable', '', '82c00000-0000-0000-0000-000000000013'),
  ('82c00000-0000-0000-0000-0000000000a1', 'card_fees', '', '82c00000-0000-0000-0000-000000000061'),
  ('82c00000-0000-0000-0000-0000000000a1', 'cash_over_short', '', '82c00000-0000-0000-0000-000000000062');

CREATE FUNCTION pg_temp.sale(d date, ext text, nm text, amt numeric, typ text DEFAULT 'sale', adj text DEFAULT NULL, cat uuid DEFAULT NULL, poscat text DEFAULT NULL, src text DEFAULT 'toast', parent uuid DEFAULT NULL)
RETURNS uuid LANGUAGE sql AS $$
  INSERT INTO unified_sales (restaurant_id, pos_system, external_order_id, external_item_id, item_name, quantity, unit_price, total_price, sale_date, item_type, adjustment_type, category_id, is_categorized, pos_category, parent_sale_id)
  VALUES ('82c00000-0000-0000-0000-0000000000a1', src, 'o-' || d, ext, nm, 1, amt, amt, d, typ, adj, cat, cat IS NOT NULL, poscat, parent) RETURNING id $$;
CREATE FUNCTION pg_temp.pay(d date, guid text, typ text, amt numeric, tip numeric DEFAULT 0, st text DEFAULT 'CAPTURED')
RETURNS void LANGUAGE sql AS $$
  INSERT INTO toast_payments (restaurant_id, toast_payment_guid, toast_order_guid, payment_type, amount, tip_amount, payment_date, payment_status, raw_json)
  VALUES ('82c00000-0000-0000-0000-0000000000a1', guid, 'o-' || d, typ, amt, tip, d, st, '{}') $$;
CREATE FUNCTION pg_temp.post(d date) RETURNS text LANGUAGE sql AS $$
  SELECT string_agg(status, ',') FROM post_pos_sales_days('82c00000-0000-0000-0000-0000000000a1', d, d) $$;
CREATE FUNCTION pg_temp.active(d date) RETURNS SETOF journal_entries LANGUAGE sql AS $$
  SELECT * FROM journal_entries WHERE restaurant_id = '82c00000-0000-0000-0000-0000000000a1' AND reference_type = 'pos_sales_day'
    AND reference_key LIKE d || ':%' AND reversed_by_entry_id IS NULL AND reverses_entry_id IS NULL $$;
CREATE FUNCTION pg_temp.st(d date) RETURNS text LANGUAGE sql AS $$
  SELECT status FROM pos_sales_days WHERE restaurant_id = '82c00000-0000-0000-0000-0000000000a1' AND sale_date = d $$;
-- The debit and the credit of one account in the active entry of a day.
CREATE FUNCTION pg_temp.dr(d date, a text) RETURNS numeric LANGUAGE sql AS $$
  SELECT COALESCE(sum(l.debit_amount), 0) FROM pg_temp.active(d) e JOIN journal_entry_lines l ON l.journal_entry_id = e.id
  WHERE l.account_id = ('82c00000-0000-0000-0000-0000000000' || a)::uuid $$;
CREATE FUNCTION pg_temp.cr(d date, a text) RETURNS numeric LANGUAGE sql AS $$
  SELECT COALESCE(sum(l.credit_amount), 0) FROM pg_temp.active(d) e JOIN journal_entry_lines l ON l.journal_entry_id = e.id
  WHERE l.account_id = ('82c00000-0000-0000-0000-0000000000' || a)::uuid $$;
CREATE FUNCTION pg_temp.age() RETURNS void LANGUAGE sql AS $$
  UPDATE pos_sales_day_changes SET created_at = now() - interval '1 hour' WHERE restaurant_id = '82c00000-0000-0000-0000-0000000000a1' $$;
CREATE FUNCTION pg_temp.marks(d date) RETURNS int LANGUAGE sql AS $$
  SELECT count(*)::int FROM pos_sales_day_changes WHERE restaurant_id = '82c00000-0000-0000-0000-0000000000a1' AND sale_date = d $$;

INSERT INTO connected_banks (id, restaurant_id, stripe_financial_account_id, institution_name, status, data_current_through) VALUES
  ('82c00000-0000-0000-0000-0000000000c1', '82c00000-0000-0000-0000-0000000000a1', 'fa_sales_12', 'Test Bank', 'connected', now());
INSERT INTO deposit_match_rules (id, restaurant_id, pos_source, rail, connected_bank_id, settlement, lag_days_min, lag_days_max, fee_pct_min, fee_pct_max, source_config) VALUES
  ('82c00000-0000-0000-0000-0000000000d1', '82c00000-0000-0000-0000-0000000000a1', 'toast', 'card', '82c00000-0000-0000-0000-0000000000c1', 'net', 1, 3, 1, 4, '{"card_payment_type":"CREDIT"}');
CREATE FUNCTION pg_temp.dep(n text, d timestamptz, amt numeric, cat uuid DEFAULT NULL) RETURNS void LANGUAGE sql AS $$
  INSERT INTO bank_transactions (id, restaurant_id, connected_bank_id, stripe_transaction_id, transaction_date, description, amount, category_id, is_categorized)
  VALUES (('82c00000-0000-0000-0000-0000000000' || n)::uuid, '82c00000-0000-0000-0000-0000000000a1', '82c00000-0000-0000-0000-0000000000c1', 'txn12_' || n, d, 'TOAST DEP', amt, cat, cat IS NOT NULL) $$;
CREATE FUNCTION pg_temp.bal(a text) RETURNS numeric LANGUAGE sql AS $$
  SELECT COALESCE(sum(l.debit_amount - l.credit_amount), 0) FROM journal_entry_lines l WHERE l.account_id = ('82c00000-0000-0000-0000-0000000000' || a)::uuid $$;
SELECT set_config('request.jwt.claims', '{"sub":"82c00000-0000-0000-0000-000000000001","role":"authenticated"}', true);

CREATE FUNCTION pg_temp.entry(n text) RETURNS uuid LANGUAGE sql AS $$
  SELECT id FROM journal_entries WHERE reference_type = 'bank_transaction' AND reference_id = ('82c00000-0000-0000-0000-0000000000' || n)::uuid
    AND reversed_by_entry_id IS NULL AND reverses_entry_id IS NULL $$;
CREATE FUNCTION pg_temp.links(n text) RETURNS text LANGUAGE sql AS $$
  SELECT string_agg(to_char(i.business_date, 'MM-DD') || ' ' || l.state, ',') FROM deposit_match_links l JOIN deposit_match_items i ON i.id = l.item_id
  WHERE l.bank_transaction_id = ('82c00000-0000-0000-0000-0000000000' || n)::uuid $$;
CREATE FUNCTION pg_temp.cat(n text) RETURNS text LANGUAGE sql AS $$
  SELECT right(category_id::text, 2) FROM bank_transactions WHERE id = ('82c00000-0000-0000-0000-0000000000' || n)::uuid $$;
CREATE FUNCTION pg_temp.refresh(d1 date, d2 date DEFAULT NULL) RETURNS void LANGUAGE sql AS $$
  SELECT refresh_deposit_matches('82c00000-0000-0000-0000-0000000000a1', d1, COALESCE(d2, d1)) $$;
CREATE FUNCTION pg_temp.day(d date, n text, amt numeric) RETURNS void LANGUAGE sql AS $$
  SELECT pg_temp.sale(d, 's' || n, 'Pretzel', amt); SELECT pg_temp.pay(d, 'p' || n, 'CREDIT', amt); SELECT pg_temp.post(d) $$;
CREATE FUNCTION pg_temp.as_user() RETURNS void LANGUAGE sql AS $$ SELECT set_config('request.jwt.claims', '{"sub":"82c00000-0000-0000-0000-000000000001","role":"authenticated"}', true) $$;
CREATE FUNCTION pg_temp.as_cron() RETURNS void LANGUAGE sql AS $$ SELECT set_config('request.jwt.claims', '', true) $$;
CREATE FUNCTION pg_temp.reason(n text) RETURNS text LANGUAGE sql AS $$
  SELECT reason FROM get_card_deposits_to_check('82c00000-0000-0000-0000-0000000000a1') WHERE bank_transaction_id = ('82c00000-0000-0000-0000-0000000000' || n)::uuid $$;
CREATE FUNCTION pg_temp.waits(n text) RETURNS boolean LANGUAGE sql AS $$ SELECT bank_line_waits_for_deposit(('82c00000-0000-0000-0000-0000000000' || n)::uuid) $$;
CREATE FUNCTION pg_temp.sweep() RETURNS void LANGUAGE sql AS $$ SELECT apply_rules_to_bank_transactions_internal('82c00000-0000-0000-0000-0000000000a1', 100, true) $$;
-- Post a day, its deposit and its match.
CREATE FUNCTION pg_temp.full_day(d date, n text, amt numeric, paid numeric) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_temp.day(d, n, amt);
  PERFORM pg_temp.dep(n, (deposit_match_business_days_after(d, 1) + time '12:00') AT TIME ZONE 'UTC', paid);
  PERFORM pg_temp.refresh(d);
END $$;
CREATE TEMP TABLE kept (n text, id uuid);
SELECT save_sales_posting_settings('82c00000-0000-0000-0000-0000000000a1', '2026-03-02', 5);
INSERT INTO chart_of_accounts (id, restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance) VALUES
  ('82c00000-0000-0000-0000-000000000014', '82c00000-0000-0000-0000-0000000000a1', 'A14', 'New Card Receivable', 'asset', 'accounts_receivable', 'debit');

-- F2. A new account applies to new days
SELECT pg_temp.full_day('2026-03-04', 'e0', 100, 97);
SELECT pg_temp.full_day('2026-03-09', 'e1', 200, 194);
SELECT pg_temp.day('2026-03-11', 'e2', 300);
SELECT pg_temp.as_cron(); SELECT post_due_card_deposits();
INSERT INTO kept VALUES ('e1', pg_temp.entry('e1'));
UPDATE bank_transactions SET is_reconciled = true WHERE id = '82c00000-0000-0000-0000-0000000000e0';
SELECT pg_temp.as_user();
SELECT save_sales_posting_account('82c00000-0000-0000-0000-0000000000a1', 'card_receivable', '', '82c00000-0000-0000-0000-000000000014');
SELECT pg_temp.dep('e2', '2026-03-12 12:00+00', 291);
SELECT pg_temp.refresh('2026-03-04', '2026-03-11');
UPDATE deposit_match_items SET updated_at = now() WHERE restaurant_id = '82c00000-0000-0000-0000-0000000000a1';
SELECT pg_temp.as_cron(); SELECT post_due_card_deposits();
SELECT is(pg_temp.entry('e1'), (SELECT id FROM kept WHERE n = 'e1'), 'F2: a new account does not move a posted deposit');
SELECT is(pg_temp.bal('11') || ' ' || pg_temp.bal('14'), '0.00 0', 'F2: a deposit clears the account that its sales day used');
SELECT pg_temp.as_user();
SELECT pg_temp.sale('2026-03-09', 'late1', 'Pretzel', 2); SELECT pg_temp.pay('2026-03-09', 'plate1', 'CREDIT', 2); SELECT pg_temp.post('2026-03-09');
SELECT is(pg_temp.dr('2026-03-09', '11'), 202.00, 'F2: a day that posts again keeps its card account');
SELECT pg_temp.full_day('2026-03-16', 'e3', 100, 97);
SELECT pg_temp.as_cron(); SELECT post_due_card_deposits();
SELECT is(pg_temp.dr('2026-03-16', '14') || ' ' || pg_temp.bal('14'), '100.00 0.00', 'F2: a new day and its deposit use the new account');
SELECT pg_temp.as_user();
SELECT is(pg_temp.reason('e0'), NULL, 'F2: a reconciled deposit gets no message after an account change');

-- F3. Days before the start, and a suggested match
SELECT pg_temp.pay('2026-02-27', 'pb1', 'CREDIT', 100);
SELECT pg_temp.dep('b1', '2026-03-02 18:00+00', 97);
SELECT pg_temp.refresh('2026-02-27');
SELECT is(pg_temp.links('b1'), '02-27 confirmed', 'F3: the deposit has a day before the start');
SELECT is(pg_temp.waits('b1'), false, 'F3: it does not wait');
SELECT is(pg_temp.reason('b1'), 'before_start', 'F3: the owner sees it with the reason');
SELECT pg_temp.day('2026-03-23', 'b2', 500);
SELECT pg_temp.dep('b2', '2026-03-24 12:00+00', 485); SELECT pg_temp.dep('b3', '2026-03-24 13:00+00', 486);
SELECT pg_temp.refresh('2026-03-23');
SELECT is((SELECT count(*)::int FROM get_card_deposits_to_check('82c00000-0000-0000-0000-0000000000a1') WHERE reason = 'suggested'), 1, 'F3: the owner sees a suggested match');
SELECT is(pg_temp.waits('b2') AND pg_temp.waits('b3') AND pg_temp.reason('b2') IS NOT NULL AND pg_temp.reason('b3') IS NOT NULL, true, 'F3: both deposits wait, and the owner sees both');

CREATE TEMP TABLE pick AS SELECT bank_transaction_id AS id, expected_amount FROM get_card_deposits_to_check('82c00000-0000-0000-0000-0000000000a1') WHERE reason = 'suggested';
SELECT is((SELECT expected_amount FROM pick), 500.00, 'suggested: the owner sees the card sales of the day');
SELECT set_config('request.jwt.claims', '{"sub":"82c00000-0000-0000-0000-000000000003","role":"authenticated"}', true);
SELECT throws_ok($$SELECT confirm_card_deposit_match('82c00000-0000-0000-0000-0000000000a1', (SELECT id FROM pick))$$, '42501', NULL, 'suggested: a staff member cannot confirm it');
SELECT pg_temp.as_user();
SELECT is(confirm_card_deposit_match('82c00000-0000-0000-0000-0000000000a1', (SELECT id FROM pick)), 'posted', 'suggested: the owner confirms it, and it posts');
SELECT pg_temp.refresh('2026-03-23'); SELECT pg_temp.as_cron(); SELECT post_due_card_deposits(); SELECT pg_temp.as_user();
SELECT is((SELECT p.status || ' ' || l.state || ' ' || l.method FROM card_deposit_postings p JOIN deposit_match_links l USING (bank_transaction_id) WHERE p.bank_transaction_id = (SELECT id FROM pick)), 'posted confirmed manual', 'suggested: a later refresh keeps the choice');
SELECT is((SELECT count(*)::int FROM deposit_match_links WHERE bank_transaction_id IN ('82c00000-0000-0000-0000-0000000000b2', '82c00000-0000-0000-0000-0000000000b3')), 1, 'suggested: the other deposit has no match');
SELECT is(confirm_card_deposit_match('82c00000-0000-0000-0000-0000000000a1', '82c00000-0000-0000-0000-0000000000b1'), 'before_start', 'suggested: a line with no suggestion does not change');

-- F4. A rule does not take a deposit that reversed
INSERT INTO categorization_rules (id, restaurant_id, rule_name, applies_to, description_pattern, description_match_type, category_id, priority, is_active, auto_apply)
VALUES ('82c00000-0000-0000-0000-00000000ff01', '82c00000-0000-0000-0000-0000000000a1', 'Toast money', 'bank_transactions', 'toast', 'contains', '82c00000-0000-0000-0000-000000000040', 9, true, true);
SELECT pg_temp.full_day('2026-04-06', 'e4', 200, 194);
SELECT pg_temp.as_cron(); SELECT post_due_card_deposits(); SELECT pg_temp.as_user();
SELECT pg_temp.sale('2026-04-06', 'pe4_refund', 'Refund - CREDIT', -50, 'refund');
SELECT pg_temp.post('2026-04-06'); SELECT pg_temp.refresh('2026-04-06');
UPDATE bank_transactions SET created_at = now() - interval '1 hour' WHERE id = '82c00000-0000-0000-0000-0000000000e4';
SELECT pg_temp.as_cron(); SELECT post_due_card_deposits(); SELECT pg_temp.refresh('2026-04-06'); SELECT pg_temp.sweep();
SELECT is(pg_temp.cat('e4'), NULL, 'F4: a deposit that reversed does not become a sale');
SELECT pg_temp.as_user();
SELECT is(pg_temp.reason('e4'), 'amount_changed', 'F4: it stays on the list');

-- F1. The wait ends: the sweep reads the line again. There is no descriptor pattern.
UPDATE deposit_match_items SET computed_at = now() - interval '2 hours' WHERE restaurant_id = '82c00000-0000-0000-0000-0000000000a1';
SELECT pg_temp.dep('b4', '2026-04-08 12:00+00', 5.55);
UPDATE bank_transactions SET created_at = now() - interval '1 hour' WHERE id = '82c00000-0000-0000-0000-0000000000b4';
SELECT pg_temp.as_cron(); SELECT pg_temp.sweep();
SELECT is(pg_temp.cat('b4'), NULL, 'F1: the first sweep leaves a new line');
SELECT pg_temp.refresh('2026-04-06', '2026-04-08'); SELECT pg_temp.sweep();
SELECT is(pg_temp.cat('b4'), '40', 'F1: after a refresh with no match the rule posts it');

-- F13. The wait check and the match use one rule
UPDATE deposit_match_rules SET amount_tolerance = 3 WHERE id = '82c00000-0000-0000-0000-0000000000d1';
SELECT pg_temp.as_user(); SELECT pg_temp.day('2026-04-13', 'b5', 200);
SELECT pg_temp.dep('b5', '2026-04-14 12:00+00', 199.50);
UPDATE bank_transactions SET created_at = now() - interval '1 hour' WHERE id = '82c00000-0000-0000-0000-0000000000b5';
SELECT pg_temp.refresh('2026-04-13');
SELECT is(pg_temp.links('b5') IS NOT NULL, pg_temp.waits('b5'), 'F13: a line waits only when the refresh can match it');
UPDATE deposit_match_rules SET amount_tolerance = 0 WHERE id = '82c00000-0000-0000-0000-0000000000d1';
UPDATE categorization_rules SET is_active = false WHERE id = '82c00000-0000-0000-0000-00000000ff01';

-- F5. A person clears the category
SELECT pg_temp.full_day('2026-04-20', 'e5', 200, 194);
SELECT pg_temp.as_cron(); SELECT post_due_card_deposits(); SELECT pg_temp.as_user();
SELECT uncategorize_bank_transaction('82c00000-0000-0000-0000-0000000000e5');
SELECT is((SELECT reason || ' ' || COALESCE(posted_amount::text, 'none') FROM get_card_deposits_to_check('82c00000-0000-0000-0000-0000000000a1') WHERE bank_transaction_id = '82c00000-0000-0000-0000-0000000000e5'), 'person_cleared none', 'F5: the list is correct at once');
SELECT pg_temp.as_cron(); SELECT post_due_card_deposits(); SELECT pg_temp.refresh('2026-04-20'); SELECT post_due_card_deposits();
SELECT is(pg_temp.entry('e5'), NULL, 'F5: cron does not post again after a person clears the category');
SELECT pg_temp.as_user();
SELECT is(pg_temp.reason('e5'), 'person_cleared', 'F5: the line is on the list');
SELECT is((SELECT posted_amount FROM get_card_deposits_to_check('82c00000-0000-0000-0000-0000000000a1') WHERE bank_transaction_id = '82c00000-0000-0000-0000-0000000000e5'), NULL, 'F5: the list does not say that it is posted');
SELECT is((SELECT status FROM post_card_deposits('82c00000-0000-0000-0000-0000000000a1', ARRAY['82c00000-0000-0000-0000-0000000000e5']::uuid[])), 'posted', 'F5: the person can post it');
SELECT pg_temp.full_day('2026-04-22', 'e6', 200, 194);
UPDATE bank_transactions SET automation_hold = true WHERE id = '82c00000-0000-0000-0000-0000000000e6';
SELECT pg_temp.as_cron(); SELECT post_due_card_deposits();
SELECT is(pg_temp.entry('e6'), NULL, 'F5: cron leaves a line with automation_hold');

-- F7. A refund on a day with no card sales
SELECT pg_temp.as_user();
SELECT pg_temp.sale('2026-04-27', 'pe5_refund', 'Refund - CREDIT', -80, 'refund');
-- The refund belongs to the payment of an earlier order.
UPDATE unified_sales SET external_order_id = 'o-2026-04-20' WHERE restaurant_id = '82c00000-0000-0000-0000-0000000000a1' AND external_item_id = 'pe5_refund';
SELECT pg_temp.post('2026-04-27');
SELECT pg_temp.day('2026-04-28', 'e7', 1000);
SELECT pg_temp.dep('e7', '2026-04-29 12:00+00', 890);
SELECT is(pg_temp.waits('e7'), true, 'F7: the line waits');
SELECT pg_temp.refresh('2026-04-28');
SELECT is((SELECT expected_amount FROM deposit_match_items WHERE rule_id = '82c00000-0000-0000-0000-0000000000d1' AND business_date = '2026-04-28'), 920.00, 'F7: the next day takes the refund');
SELECT pg_temp.refresh('2026-04-27', '2026-04-28');
SELECT pg_temp.as_cron(); SELECT post_due_card_deposits();
SELECT is((SELECT credit FROM jsonb_to_recordset((SELECT lines FROM card_deposit_postings WHERE bank_transaction_id = '82c00000-0000-0000-0000-0000000000e7')) AS x(credit numeric, debit numeric) WHERE debit = 0), 920.00, 'F7: the deposit clears the two days');
SELECT is((SELECT status || ' ' || expected_amount FROM deposit_match_items WHERE rule_id = '82c00000-0000-0000-0000-0000000000d1' AND business_date = '2026-04-27'), 'matched 0', 'F7: the refund day is not late');

-- F10 and F9. The choice of the register
INSERT INTO pos_tender_kinds (restaurant_id, pos_source, tender_name, kind) VALUES ('82c00000-0000-0000-0000-0000000000a1', 'manual', '', 'cash');
SELECT pg_temp.as_user();
SELECT pg_temp.sale('2026-05-04', 'm1', 'Catering', 50, src => 'manual');
SELECT pg_temp.full_day('2026-05-04', 'e8', 200, 194);
SELECT pg_temp.as_cron(); SELECT post_due_card_deposits();
SELECT is(pg_temp.entry('e8'), NULL, 'F10: no deposit posts for a day that waits for the register choice');
SELECT pg_temp.as_user();
SELECT is(pg_temp.reason('e8'), 'source_off', 'F10: the owner sees it');
SELECT save_sales_posting_source('82c00000-0000-0000-0000-0000000000a1', 'toast', true);
SELECT save_sales_posting_source('82c00000-0000-0000-0000-0000000000a1', 'manual', true);
SELECT pg_temp.post('2026-05-04'); SELECT pg_temp.refresh('2026-05-04');
SELECT pg_temp.as_cron(); SELECT refresh_due_deposit_matches(); SELECT post_due_card_deposits();
SELECT isnt(pg_temp.entry('e8'), NULL, 'F10: it posts after the choice');
SELECT pg_temp.as_user();
UPDATE unified_sales SET unaccepted_by = '82c00000-0000-0000-0000-000000000003' WHERE restaurant_id = '82c00000-0000-0000-0000-0000000000a1' AND external_item_id = 'm1';
SELECT save_sales_posting_source('82c00000-0000-0000-0000-0000000000a1', 'manual', false);
SELECT pg_temp.post('2026-05-04');
SELECT is((SELECT status FROM pos_sales_days WHERE restaurant_id = '82c00000-0000-0000-0000-0000000000a1' AND sale_date = '2026-05-04' AND pos_source = 'manual'), 'not_selected', 'F9: a register that is off reverses, also with a sale that waits');
SELECT save_sales_posting_source('82c00000-0000-0000-0000-0000000000a1', 'toast', false);
SELECT pg_temp.post('2026-05-04');
SELECT pg_temp.as_cron(); SELECT refresh_due_deposit_matches(); SELECT post_due_card_deposits();
SELECT is(pg_temp.entry('e8'), NULL, 'F10: the deposit reverses with its sales day');
SELECT pg_temp.as_user();
SELECT save_sales_posting_source('82c00000-0000-0000-0000-0000000000a1', 'toast', true);
-- F8. The save also queues a day that has sales but no day row yet
SELECT pg_temp.sale('2026-05-06', 'm2', 'Catering', 50, src => 'manual');
DELETE FROM pos_sales_day_changes WHERE restaurant_id = '82c00000-0000-0000-0000-0000000000a1';
SELECT save_sales_posting_source('82c00000-0000-0000-0000-0000000000a1', 'manual', true);
SELECT is(pg_temp.marks('2026-05-06'), 1, 'F8: the save queues a day with no day row');

-- F15. A sales day with a reconciled line
UPDATE unified_sales SET unaccepted_by = NULL WHERE restaurant_id = '82c00000-0000-0000-0000-0000000000a1';
UPDATE ledger_account_roles SET account_id = '82c00000-0000-0000-0000-000000000010' WHERE restaurant_id = '82c00000-0000-0000-0000-0000000000a1' AND role = 'cash_receivable';
SELECT pg_temp.post('2026-05-06');
INSERT INTO kept SELECT 'day', id FROM pg_temp.active('2026-05-06');
INSERT INTO bank_reconciliations (id, restaurant_id, account_id, statement_date, end_balance, status) VALUES
  ('82c00000-0000-0000-0000-0000000000aa', '82c00000-0000-0000-0000-0000000000a1', '82c00000-0000-0000-0000-000000000010', '2026-05-31', 50, 'completed');
INSERT INTO bank_reconciliation_lines (reconciliation_id, journal_entry_line_id, journal_entry_id, state, entry_date, source_key, amount)
SELECT '82c00000-0000-0000-0000-0000000000aa', l.id, l.journal_entry_id, 'cleared', '2026-05-06', 'x', 50 FROM journal_entry_lines l
WHERE l.journal_entry_id = (SELECT id FROM kept WHERE n = 'day') AND l.account_id = '82c00000-0000-0000-0000-000000000010';
SELECT save_sales_posting_source('82c00000-0000-0000-0000-0000000000a1', 'manual', false);
SELECT pg_temp.post('2026-05-06');
SELECT is(pg_temp.st('2026-05-06'), 'waiting_reconciled', 'F15: a day with a reconciled line waits');
SELECT is((SELECT id FROM pg_temp.active('2026-05-06')), (SELECT id FROM kept WHERE n = 'day'), 'F15: its entry does not reverse');
UPDATE bank_reconciliations SET status = 'undone' WHERE id = '82c00000-0000-0000-0000-0000000000aa';
SELECT pg_temp.as_cron(); SELECT post_due_pos_sales_days();
SELECT is(pg_temp.st('2026-05-06'), 'not_selected', 'F15: after the undo of the reconciliation the day follows the choice');

-- F6. A bank line that arrives late
SELECT pg_temp.as_user();
SELECT pg_temp.day(CURRENT_DATE - 40, 'b6', 700); SELECT pg_temp.refresh(CURRENT_DATE - 40);
DELETE FROM deposit_match_due WHERE restaurant_id = '82c00000-0000-0000-0000-0000000000a1';
UPDATE deposit_match_items SET computed_at = now() - interval '2 hours' WHERE restaurant_id = '82c00000-0000-0000-0000-0000000000a1';
SELECT pg_temp.dep('b6', (deposit_match_business_days_after(CURRENT_DATE - 40, 1) + time '12:00') AT TIME ZONE 'UTC', 679);
SELECT pg_temp.as_cron(); SELECT refresh_due_deposit_matches();
SELECT is(pg_temp.links('b6'), to_char(CURRENT_DATE - 40, 'MM-DD') || ' confirmed', 'F6: the refresh reads the day of a late bank line');

-- F11. An error of the refresh keeps the day in the queue
CREATE FUNCTION pg_temp.fail_item() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
  IF NEW.business_date = '2026-03-23' AND NEW.status <> 'incomplete' THEN RAISE EXCEPTION 'test failure'; END IF; RETURN NEW; END $$;
CREATE TRIGGER review_fail BEFORE UPDATE ON deposit_match_items FOR EACH ROW EXECUTE FUNCTION pg_temp.fail_item();
INSERT INTO deposit_match_due (restaurant_id, sale_date) VALUES ('82c00000-0000-0000-0000-0000000000a1', '2026-03-23');
SELECT refresh_due_deposit_matches();
SELECT is((SELECT count(*)::int FROM deposit_match_due WHERE restaurant_id = '82c00000-0000-0000-0000-0000000000a1' AND sale_date = '2026-03-23'), 1, 'F11: the day stays in the queue after an error');
DROP TRIGGER review_fail ON deposit_match_items;
SELECT refresh_due_deposit_matches();
SELECT is((SELECT count(*)::int FROM deposit_match_due WHERE restaurant_id = '82c00000-0000-0000-0000-0000000000a1'), 0, 'F11: the next run empties the queue');

-- F14. Cron reads only the deposits that changed
SELECT post_due_card_deposits();
SELECT is((SELECT count(*)::int FROM card_deposit_postings WHERE restaurant_id = '82c00000-0000-0000-0000-0000000000a1' AND needs_check), 0, 'F14: after a run no deposit is due');
SELECT refresh_due_deposit_matches();
SELECT is((SELECT count(*)::int FROM card_deposit_postings WHERE restaurant_id = '82c00000-0000-0000-0000-0000000000a1' AND needs_check), 0, 'F14: a refresh with no change makes nothing due');

SELECT * FROM finish();
ROLLBACK;
