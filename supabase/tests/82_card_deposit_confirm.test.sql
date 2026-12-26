-- confirm_card_deposit_match: who can confirm a match, and which match. Invented data only.
BEGIN;
SELECT plan(15);
SET LOCAL role TO postgres;

INSERT INTO auth.users (id, email) VALUES
  ('82f10000-0000-0000-0000-000000000001', 'sales16-owner@example.com'),
  ('82f10000-0000-0000-0000-000000000002', 'sales16-outsider@example.com'),
  ('82f10000-0000-0000-0000-000000000003', 'sales16-staff@example.com');
INSERT INTO restaurants (id, name, timezone) VALUES
  ('82f10000-0000-0000-0000-0000000000a1', 'Sales Test A16', 'America/Chicago'),
  ('82f10000-0000-0000-0000-0000000000b1', 'Sales Test B16', 'America/Chicago');
INSERT INTO user_restaurants (user_id, restaurant_id, role) VALUES
  ('82f10000-0000-0000-0000-000000000001', '82f10000-0000-0000-0000-0000000000a1', 'owner'), ('82f10000-0000-0000-0000-000000000002', '82f10000-0000-0000-0000-0000000000b1', 'owner'), ('82f10000-0000-0000-0000-000000000003', '82f10000-0000-0000-0000-0000000000a1', 'staff')
ON CONFLICT (user_id, restaurant_id) DO UPDATE SET role = EXCLUDED.role;
DELETE FROM chart_of_accounts WHERE restaurant_id IN ('82f10000-0000-0000-0000-0000000000a1', '82f10000-0000-0000-0000-0000000000b1');
-- The account codes are not the usual codes. The code must not read them.
INSERT INTO chart_of_accounts (id, restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance) VALUES
  ('82f10000-0000-0000-0000-000000000010', '82f10000-0000-0000-0000-0000000000a1', '1000', 'Test Bank Cash', 'asset', 'cash', 'debit'),
  ('82f10000-0000-0000-0000-000000000011', '82f10000-0000-0000-0000-0000000000a1', 'A11', 'Card Payments Receivable', 'asset', 'accounts_receivable', 'debit'),
  ('82f10000-0000-0000-0000-000000000012', '82f10000-0000-0000-0000-0000000000a1', 'A12', 'Undeposited Funds', 'asset', 'cash', 'debit'),
  ('82f10000-0000-0000-0000-000000000013', '82f10000-0000-0000-0000-0000000000a1', 'A13', 'Delivery Partner Receivable', 'asset', 'accounts_receivable', 'debit'),
  ('82f10000-0000-0000-0000-000000000021', '82f10000-0000-0000-0000-0000000000a1', 'L21', 'Sales Tax Payable', 'liability', 'other_liabilities', 'credit'),
  ('82f10000-0000-0000-0000-000000000022', '82f10000-0000-0000-0000-0000000000a1', 'L22', 'Tips Payable', 'liability', 'payroll_liabilities', 'credit'),
  ('82f10000-0000-0000-0000-000000000023', '82f10000-0000-0000-0000-0000000000a1', 'L23', 'Gift Card Liability', 'liability', 'deferred_revenue', 'credit'),
  ('82f10000-0000-0000-0000-000000000040', '82f10000-0000-0000-0000-0000000000a1', 'R40', 'Food Sales', 'revenue', 'food_sales', 'credit'),
  ('82f10000-0000-0000-0000-000000000041', '82f10000-0000-0000-0000-0000000000a1', 'R41', 'Beverage Sales', 'revenue', 'beverage_sales', 'credit'),
  ('82f10000-0000-0000-0000-000000000042', '82f10000-0000-0000-0000-0000000000a1', 'R42', 'Discounts Given', 'revenue', 'other_income', 'debit'),
  ('82f10000-0000-0000-0000-000000000043', '82f10000-0000-0000-0000-0000000000a1', 'R43', 'Refunds & Returns', 'revenue', 'other_income', 'debit'),
  ('82f10000-0000-0000-0000-000000000044', '82f10000-0000-0000-0000-0000000000a1', 'R44', 'Gift Card Redemptions', 'revenue', 'other_income', 'credit'),
  ('82f10000-0000-0000-0000-000000000061', '82f10000-0000-0000-0000-0000000000a1', 'E61', 'Credit Card Fees', 'expense', 'other_expenses', 'debit'),
  ('82f10000-0000-0000-0000-000000000062', '82f10000-0000-0000-0000-0000000000a1', 'E62', 'Cash Over / Short', 'expense', 'other_expenses', 'debit');
INSERT INTO ledger_account_roles (restaurant_id, role, qualifier, account_id) VALUES
  ('82f10000-0000-0000-0000-0000000000a1', 'sales', '', '82f10000-0000-0000-0000-000000000040'),
  ('82f10000-0000-0000-0000-0000000000a1', 'sales', 'Drinks', '82f10000-0000-0000-0000-000000000041'),
  ('82f10000-0000-0000-0000-0000000000a1', 'discounts', '', '82f10000-0000-0000-0000-000000000042'),
  ('82f10000-0000-0000-0000-0000000000a1', 'refunds', '', '82f10000-0000-0000-0000-000000000043'),
  ('82f10000-0000-0000-0000-0000000000a1', 'sales_tax_payable', '', '82f10000-0000-0000-0000-000000000021'),
  ('82f10000-0000-0000-0000-0000000000a1', 'tips_payable', '', '82f10000-0000-0000-0000-000000000022'),
  ('82f10000-0000-0000-0000-0000000000a1', 'gift_card_liability', '', '82f10000-0000-0000-0000-000000000023'),
  ('82f10000-0000-0000-0000-0000000000a1', 'card_receivable', '', '82f10000-0000-0000-0000-000000000011'),
  ('82f10000-0000-0000-0000-0000000000a1', 'cash_receivable', '', '82f10000-0000-0000-0000-000000000012'),
  ('82f10000-0000-0000-0000-0000000000a1', 'delivery_receivable', '', '82f10000-0000-0000-0000-000000000013'),
  ('82f10000-0000-0000-0000-0000000000a1', 'card_fees', '', '82f10000-0000-0000-0000-000000000061'),
  ('82f10000-0000-0000-0000-0000000000a1', 'cash_over_short', '', '82f10000-0000-0000-0000-000000000062');

CREATE FUNCTION pg_temp.sale(d date, ext text, nm text, amt numeric, typ text DEFAULT 'sale', adj text DEFAULT NULL, cat uuid DEFAULT NULL, poscat text DEFAULT NULL, src text DEFAULT 'toast', parent uuid DEFAULT NULL)
RETURNS uuid LANGUAGE sql AS $$
  INSERT INTO unified_sales (restaurant_id, pos_system, external_order_id, external_item_id, item_name, quantity, unit_price, total_price, sale_date, item_type, adjustment_type, category_id, is_categorized, pos_category, parent_sale_id)
  VALUES ('82f10000-0000-0000-0000-0000000000a1', src, 'o-' || d, ext, nm, 1, amt, amt, d, typ, adj, cat, cat IS NOT NULL, poscat, parent) RETURNING id $$;
CREATE FUNCTION pg_temp.pay(d date, guid text, typ text, amt numeric, tip numeric DEFAULT 0, st text DEFAULT 'CAPTURED')
RETURNS void LANGUAGE sql AS $$
  INSERT INTO toast_payments (restaurant_id, toast_payment_guid, toast_order_guid, payment_type, amount, tip_amount, payment_date, payment_status, raw_json)
  VALUES ('82f10000-0000-0000-0000-0000000000a1', guid, 'o-' || d, typ, amt, tip, d, st, '{}') $$;
CREATE FUNCTION pg_temp.post(d date) RETURNS text LANGUAGE sql AS $$
  SELECT string_agg(status, ',') FROM post_pos_sales_days('82f10000-0000-0000-0000-0000000000a1', d, d) $$;
CREATE FUNCTION pg_temp.active(d date) RETURNS SETOF journal_entries LANGUAGE sql AS $$
  SELECT * FROM journal_entries WHERE restaurant_id = '82f10000-0000-0000-0000-0000000000a1' AND reference_type = 'pos_sales_day'
    AND reference_key LIKE d || ':%' AND reversed_by_entry_id IS NULL AND reverses_entry_id IS NULL $$;
CREATE FUNCTION pg_temp.st(d date) RETURNS text LANGUAGE sql AS $$
  SELECT status FROM pos_sales_days WHERE restaurant_id = '82f10000-0000-0000-0000-0000000000a1' AND sale_date = d $$;
-- The debit and the credit of one account in the active entry of a day.
CREATE FUNCTION pg_temp.dr(d date, a text) RETURNS numeric LANGUAGE sql AS $$
  SELECT COALESCE(sum(l.debit_amount), 0) FROM pg_temp.active(d) e JOIN journal_entry_lines l ON l.journal_entry_id = e.id
  WHERE l.account_id = ('82f10000-0000-0000-0000-0000000000' || a)::uuid $$;
CREATE FUNCTION pg_temp.cr(d date, a text) RETURNS numeric LANGUAGE sql AS $$
  SELECT COALESCE(sum(l.credit_amount), 0) FROM pg_temp.active(d) e JOIN journal_entry_lines l ON l.journal_entry_id = e.id
  WHERE l.account_id = ('82f10000-0000-0000-0000-0000000000' || a)::uuid $$;
CREATE FUNCTION pg_temp.age() RETURNS void LANGUAGE sql AS $$
  UPDATE pos_sales_day_changes SET created_at = now() - interval '1 hour' WHERE restaurant_id = '82f10000-0000-0000-0000-0000000000a1' $$;
CREATE FUNCTION pg_temp.marks(d date) RETURNS int LANGUAGE sql AS $$
  SELECT count(*)::int FROM pos_sales_day_changes WHERE restaurant_id = '82f10000-0000-0000-0000-0000000000a1' AND sale_date = d $$;

INSERT INTO connected_banks (id, restaurant_id, stripe_financial_account_id, institution_name, status, data_current_through) VALUES
  ('82f10000-0000-0000-0000-0000000000c1', '82f10000-0000-0000-0000-0000000000a1', 'fa_sales_16', 'Test Bank', 'connected', now());
INSERT INTO deposit_match_rules (id, restaurant_id, pos_source, rail, connected_bank_id, settlement, lag_days_min, lag_days_max, fee_pct_min, fee_pct_max, source_config) VALUES
  ('82f10000-0000-0000-0000-0000000000d1', '82f10000-0000-0000-0000-0000000000a1', 'toast', 'card', '82f10000-0000-0000-0000-0000000000c1', 'net', 1, 3, 1, 4, '{"card_payment_type":"CREDIT"}');
CREATE FUNCTION pg_temp.dep(n text, d timestamptz, amt numeric, cat uuid DEFAULT NULL) RETURNS void LANGUAGE sql AS $$
  INSERT INTO bank_transactions (id, restaurant_id, connected_bank_id, stripe_transaction_id, transaction_date, description, amount, category_id, is_categorized)
  VALUES (('82f10000-0000-0000-0000-0000000000' || n)::uuid, '82f10000-0000-0000-0000-0000000000a1', '82f10000-0000-0000-0000-0000000000c1', 'txn16_' || n, d, 'TOAST DEP', amt, cat, cat IS NOT NULL) $$;
CREATE FUNCTION pg_temp.bal(a text) RETURNS numeric LANGUAGE sql AS $$
  SELECT COALESCE(sum(l.debit_amount - l.credit_amount), 0) FROM journal_entry_lines l WHERE l.account_id = ('82f10000-0000-0000-0000-0000000000' || a)::uuid $$;
SELECT set_config('request.jwt.claims', '{"sub":"82f10000-0000-0000-0000-000000000001","role":"authenticated"}', true);

CREATE FUNCTION pg_temp.entry(n text) RETURNS uuid LANGUAGE sql AS $$
  SELECT id FROM journal_entries WHERE reference_type = 'bank_transaction' AND reference_id = ('82f10000-0000-0000-0000-0000000000' || n)::uuid
    AND reversed_by_entry_id IS NULL AND reverses_entry_id IS NULL $$;
CREATE FUNCTION pg_temp.links(n text) RETURNS text LANGUAGE sql AS $$
  SELECT string_agg(to_char(i.business_date, 'MM-DD') || ' ' || l.state, ',') FROM deposit_match_links l JOIN deposit_match_items i ON i.id = l.item_id
  WHERE l.bank_transaction_id = ('82f10000-0000-0000-0000-0000000000' || n)::uuid $$;
CREATE FUNCTION pg_temp.cat(n text) RETURNS text LANGUAGE sql AS $$
  SELECT right(category_id::text, 2) FROM bank_transactions WHERE id = ('82f10000-0000-0000-0000-0000000000' || n)::uuid $$;
CREATE FUNCTION pg_temp.refresh(d1 date, d2 date DEFAULT NULL) RETURNS void LANGUAGE sql AS $$
  SELECT refresh_deposit_matches('82f10000-0000-0000-0000-0000000000a1', d1, COALESCE(d2, d1)) $$;
CREATE FUNCTION pg_temp.day(d date, n text, amt numeric) RETURNS void LANGUAGE sql AS $$
  SELECT pg_temp.sale(d, 's' || n, 'Pretzel', amt); SELECT pg_temp.pay(d, 'p' || n, 'CREDIT', amt); SELECT pg_temp.post(d) $$;
CREATE FUNCTION pg_temp.as_user() RETURNS void LANGUAGE sql AS $$ SELECT set_config('request.jwt.claims', '{"sub":"82f10000-0000-0000-0000-000000000001","role":"authenticated"}', true) $$;
CREATE FUNCTION pg_temp.as_cron() RETURNS void LANGUAGE sql AS $$ SELECT set_config('request.jwt.claims', '', true) $$;
CREATE FUNCTION pg_temp.reason(n text) RETURNS text LANGUAGE sql AS $$
  SELECT reason FROM get_card_deposits_to_check('82f10000-0000-0000-0000-0000000000a1') WHERE bank_transaction_id = ('82f10000-0000-0000-0000-0000000000' || n)::uuid $$;
CREATE FUNCTION pg_temp.waits(n text) RETURNS boolean LANGUAGE sql AS $$ SELECT bank_line_waits_for_deposit(('82f10000-0000-0000-0000-0000000000' || n)::uuid) $$;
CREATE FUNCTION pg_temp.sweep() RETURNS void LANGUAGE sql AS $$ SELECT apply_rules_to_bank_transactions_internal('82f10000-0000-0000-0000-0000000000a1', 100, true) $$;
-- Post a day, its deposit and its match.
CREATE FUNCTION pg_temp.full_day(d date, n text, amt numeric, paid numeric) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_temp.day(d, n, amt);
  PERFORM pg_temp.dep(n, (deposit_match_business_days_after(d, 1) + time '12:00') AT TIME ZONE 'UTC', paid);
  PERFORM pg_temp.refresh(d);
END $$;
CREATE TEMP TABLE kept (n text, id uuid);
SELECT save_sales_posting_settings('82f10000-0000-0000-0000-0000000000a1', '2026-03-02', 5);
INSERT INTO chart_of_accounts (id, restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance) VALUES
  ('82f10000-0000-0000-0000-000000000014', '82f10000-0000-0000-0000-0000000000a1', 'A14', 'New Card Receivable', 'asset', 'accounts_receivable', 'debit');

INSERT INTO chart_of_accounts (id, restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance) VALUES
  ('82f10000-0000-0000-0000-000000000045', '82f10000-0000-0000-0000-0000000000a1', 'R45', 'Uncategorized Income', 'revenue', 'other_income', 'credit'),
  ('82f10000-0000-0000-0000-000000000015', '82f10000-0000-0000-0000-0000000000a1', 'A15', 'Second Bank', 'asset', 'cash', 'debit');
INSERT INTO connected_banks (id, restaurant_id, stripe_financial_account_id, institution_name, status, data_current_through, ledger_account_id) VALUES
  ('82f10000-0000-0000-0000-0000000000c2', '82f10000-0000-0000-0000-0000000000a1', 'fa_sales_16b', 'Second Bank', 'connected', now(), '82f10000-0000-0000-0000-000000000015');
CREATE FUNCTION pg_temp.keep(k text) RETURNS void LANGUAGE sql AS $$ INSERT INTO kept VALUES (k, pg_temp.entry(k)) $$;
CREATE FUNCTION pg_temp.same(k text) RETURNS boolean LANGUAGE sql AS $$ SELECT COALESCE(pg_temp.entry(k) = (SELECT id FROM kept WHERE n = k), false) $$;
CREATE FUNCTION pg_temp.job() RETURNS void LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_temp.as_cron(); PERFORM post_due_card_deposits(); PERFORM pg_temp.as_user(); END $$;
CREATE FUNCTION pg_temp.hourly() RETURNS void LANGUAGE plpgsql AS $$ BEGIN
  PERFORM pg_temp.as_cron(); PERFORM refresh_due_deposit_matches(); PERFORM post_due_card_deposits(); PERFORM pg_temp.as_user(); END $$;
CREATE FUNCTION pg_temp.act(n text) RETURNS text LANGUAGE sql AS $$
  SELECT x.reason || ' ' || (to_jsonb(x)->>'action') FROM get_card_deposits_to_check('82f10000-0000-0000-0000-0000000000a1') x WHERE x.bank_transaction_id = ('82f10000-0000-0000-0000-0000000000' || n)::uuid $$;
-- The card lines of the active entry: account and amount (credit less debit).
CREATE FUNCTION pg_temp.card(k text) RETURNS text LANGUAGE sql AS $$
  SELECT string_agg(right(l.account_id::text, 2) || ' ' || (l.credit_amount - l.debit_amount), ', ' ORDER BY l.account_id)
  FROM journal_entry_lines l WHERE l.journal_entry_id = pg_temp.entry(k) AND right(l.account_id::text, 2) IN ('11', '14') $$;

INSERT INTO auth.users (id, email) VALUES ('82f10000-0000-0000-0000-000000000004', 'sales16-preparer@example.com');
INSERT INTO user_restaurants (user_id, restaurant_id, role) VALUES ('82f10000-0000-0000-0000-000000000004', '82f10000-0000-0000-0000-0000000000a1', 'collaborator_tax_preparer');
CREATE FUNCTION pg_temp.as_id(n text) RETURNS void LANGUAGE sql AS $$ SELECT set_config('request.jwt.claims', jsonb_build_object('sub', '82f10000-0000-0000-0000-00000000000' || n, 'role', 'authenticated')::text, true) $$;
CREATE FUNCTION pg_temp.confirm(n text) RETURNS text LANGUAGE sql AS $$ SELECT confirm_card_deposit_match('82f10000-0000-0000-0000-0000000000a1', ('82f10000-0000-0000-0000-0000000000' || n)::uuid) $$;
-- The line of a pair that has the suggestion, and the other line.
CREATE FUNCTION pg_temp.pair(d date, a text, b text) RETURNS TABLE (hit text, other text) LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_temp.day(d, a, 500);
  PERFORM pg_temp.dep(a, d + 1 + time '12:00', 485); PERFORM pg_temp.dep(b, d + 1 + time '13:00', 486);
  UPDATE bank_transactions SET created_at = now() - interval '1 hour' WHERE restaurant_id = '82f10000-0000-0000-0000-0000000000a1';
  PERFORM pg_temp.refresh(d);
  RETURN QUERY SELECT CASE WHEN pg_temp.links(a) IS NULL THEN b ELSE a END, CASE WHEN pg_temp.links(a) IS NULL THEN a ELSE b END;
END $$;
CREATE TEMP TABLE p1 AS SELECT * FROM pg_temp.pair('2026-03-03', 'b1', 'b2');

-- Who
SELECT pg_temp.as_id('2');
SELECT throws_ok($$SELECT pg_temp.confirm((SELECT hit FROM p1))$$, '42501', NULL, 'a user of a different restaurant cannot confirm a match');
SELECT throws_ok($$SELECT confirm_card_deposit_match('82f10000-0000-0000-0000-0000000000b1', ('82f10000-0000-0000-0000-0000000000' || (SELECT hit FROM p1))::uuid)$$, 'P0001', NULL, 'the restaurant of the caller does not give access to a line of a different restaurant');
SELECT pg_temp.as_id('4');
SELECT throws_ok($$SELECT pg_temp.confirm((SELECT hit FROM p1))$$, '42501', NULL, 'a tax preparer cannot confirm a match');
SELECT pg_temp.as_id('3');
SELECT throws_ok($$SELECT pg_temp.confirm((SELECT hit FROM p1))$$, '42501', NULL, 'a staff member cannot confirm a match');
SELECT pg_temp.as_user();
SELECT is(pg_temp.links((SELECT hit FROM p1)), '03-03 suggested', 'the match did not change');

-- A reconciled line
UPDATE bank_transactions SET is_reconciled = true WHERE right(id::text, 2) = (SELECT hit FROM p1) AND restaurant_id = '82f10000-0000-0000-0000-0000000000a1';
SELECT throws_like($$SELECT pg_temp.confirm((SELECT hit FROM p1))$$, '%reconciled%', 'a match of a reconciled line is refused');
SELECT is(pg_temp.links((SELECT hit FROM p1)), '03-03 suggested', 'its match stays as it was');
UPDATE bank_transactions SET is_reconciled = false WHERE right(id::text, 2) = (SELECT hit FROM p1) AND restaurant_id = '82f10000-0000-0000-0000-0000000000a1';

-- A second session confirmed the day for the other deposit
SELECT is(pg_temp.confirm((SELECT other FROM p1)), 'posted', 'the first session confirms the other deposit');
SELECT throws_like($$SELECT pg_temp.confirm((SELECT hit FROM p1))$$, '%already%', 'the second session gets an error');
SELECT is(pg_temp.links((SELECT hit FROM p1)) IS NULL AND pg_temp.entry((SELECT hit FROM p1)) IS NULL, true, 'its deposit does not post');
SELECT is(pg_temp.confirm((SELECT other FROM p1)), 'posted', 'a second click on the same deposit is no error');
-- A link that a person confirmed on a different screen, with no refresh after it
CREATE TEMP TABLE p2 AS SELECT * FROM pg_temp.pair('2026-03-10', 'b3', 'b4');
INSERT INTO deposit_match_links (restaurant_id, item_id, bank_transaction_id, allocated_amount, method, state)
SELECT l.restaurant_id, l.item_id, b.id, b.amount, 'manual', 'confirmed' FROM p2 JOIN bank_transactions b ON right(b.id::text, 2) = p2.other AND b.restaurant_id = '82f10000-0000-0000-0000-0000000000a1'
JOIN deposit_match_links l ON l.bank_transaction_id = ('82f10000-0000-0000-0000-0000000000' || p2.hit)::uuid;
SELECT throws_like($$SELECT pg_temp.confirm((SELECT hit FROM p2))$$, '%already%', 'a suggestion for a day that has a confirmed deposit is refused');
SELECT is(pg_temp.links((SELECT hit FROM p2)), '03-10 suggested', 'the suggestion does not become confirmed');

-- automation_hold with only a suggested match
CREATE TEMP TABLE p3 AS SELECT * FROM pg_temp.pair('2026-03-17', 'b5', 'b6');
UPDATE bank_transactions SET automation_hold = true WHERE right(id::text, 2) = (SELECT hit FROM p3) AND restaurant_id = '82f10000-0000-0000-0000-0000000000a1';
SELECT pg_temp.job();
SELECT is(pg_temp.act((SELECT hit FROM p3)), 'person_cleared confirm', 'a held line with only a suggestion is on the list');
SELECT is(pg_temp.confirm((SELECT hit FROM p3)), 'posted', 'the owner confirms it');

SELECT * FROM finish();
ROLLBACK;
