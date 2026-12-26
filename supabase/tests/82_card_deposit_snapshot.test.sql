-- A posted deposit changes only when its own sales, refunds, fee or bank amount change.
-- Each line that waits is on the list of the owner.
-- Models: specs/tla/ledger-card-deposit, invariants OwnChangeOnly, NoSilentWait. Invented data only.
BEGIN;
SELECT plan(35);
SET LOCAL role TO postgres;

INSERT INTO auth.users (id, email) VALUES
  ('82d00000-0000-0000-0000-000000000001', 'sales13-owner@example.com'),
  ('82d00000-0000-0000-0000-000000000002', 'sales13-outsider@example.com'),
  ('82d00000-0000-0000-0000-000000000003', 'sales13-staff@example.com');
INSERT INTO restaurants (id, name, timezone) VALUES
  ('82d00000-0000-0000-0000-0000000000a1', 'Sales Test A13', 'America/Chicago'),
  ('82d00000-0000-0000-0000-0000000000b1', 'Sales Test B13', 'America/Chicago');
INSERT INTO user_restaurants (user_id, restaurant_id, role) VALUES
  ('82d00000-0000-0000-0000-000000000001', '82d00000-0000-0000-0000-0000000000a1', 'owner'), ('82d00000-0000-0000-0000-000000000002', '82d00000-0000-0000-0000-0000000000b1', 'owner'), ('82d00000-0000-0000-0000-000000000003', '82d00000-0000-0000-0000-0000000000a1', 'staff')
ON CONFLICT (user_id, restaurant_id) DO UPDATE SET role = EXCLUDED.role;
DELETE FROM chart_of_accounts WHERE restaurant_id IN ('82d00000-0000-0000-0000-0000000000a1', '82d00000-0000-0000-0000-0000000000b1');
-- The account codes are not the usual codes. The code must not read them.
INSERT INTO chart_of_accounts (id, restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance) VALUES
  ('82d00000-0000-0000-0000-000000000010', '82d00000-0000-0000-0000-0000000000a1', '1000', 'Test Bank Cash', 'asset', 'cash', 'debit'),
  ('82d00000-0000-0000-0000-000000000011', '82d00000-0000-0000-0000-0000000000a1', 'A11', 'Card Payments Receivable', 'asset', 'accounts_receivable', 'debit'),
  ('82d00000-0000-0000-0000-000000000012', '82d00000-0000-0000-0000-0000000000a1', 'A12', 'Undeposited Funds', 'asset', 'cash', 'debit'),
  ('82d00000-0000-0000-0000-000000000013', '82d00000-0000-0000-0000-0000000000a1', 'A13', 'Delivery Partner Receivable', 'asset', 'accounts_receivable', 'debit'),
  ('82d00000-0000-0000-0000-000000000021', '82d00000-0000-0000-0000-0000000000a1', 'L21', 'Sales Tax Payable', 'liability', 'other_liabilities', 'credit'),
  ('82d00000-0000-0000-0000-000000000022', '82d00000-0000-0000-0000-0000000000a1', 'L22', 'Tips Payable', 'liability', 'payroll_liabilities', 'credit'),
  ('82d00000-0000-0000-0000-000000000023', '82d00000-0000-0000-0000-0000000000a1', 'L23', 'Gift Card Liability', 'liability', 'deferred_revenue', 'credit'),
  ('82d00000-0000-0000-0000-000000000040', '82d00000-0000-0000-0000-0000000000a1', 'R40', 'Food Sales', 'revenue', 'food_sales', 'credit'),
  ('82d00000-0000-0000-0000-000000000041', '82d00000-0000-0000-0000-0000000000a1', 'R41', 'Beverage Sales', 'revenue', 'beverage_sales', 'credit'),
  ('82d00000-0000-0000-0000-000000000042', '82d00000-0000-0000-0000-0000000000a1', 'R42', 'Discounts Given', 'revenue', 'other_income', 'debit'),
  ('82d00000-0000-0000-0000-000000000043', '82d00000-0000-0000-0000-0000000000a1', 'R43', 'Refunds & Returns', 'revenue', 'other_income', 'debit'),
  ('82d00000-0000-0000-0000-000000000044', '82d00000-0000-0000-0000-0000000000a1', 'R44', 'Gift Card Redemptions', 'revenue', 'other_income', 'credit'),
  ('82d00000-0000-0000-0000-000000000061', '82d00000-0000-0000-0000-0000000000a1', 'E61', 'Credit Card Fees', 'expense', 'other_expenses', 'debit'),
  ('82d00000-0000-0000-0000-000000000062', '82d00000-0000-0000-0000-0000000000a1', 'E62', 'Cash Over / Short', 'expense', 'other_expenses', 'debit');
INSERT INTO ledger_account_roles (restaurant_id, role, qualifier, account_id) VALUES
  ('82d00000-0000-0000-0000-0000000000a1', 'sales', '', '82d00000-0000-0000-0000-000000000040'),
  ('82d00000-0000-0000-0000-0000000000a1', 'sales', 'Drinks', '82d00000-0000-0000-0000-000000000041'),
  ('82d00000-0000-0000-0000-0000000000a1', 'discounts', '', '82d00000-0000-0000-0000-000000000042'),
  ('82d00000-0000-0000-0000-0000000000a1', 'refunds', '', '82d00000-0000-0000-0000-000000000043'),
  ('82d00000-0000-0000-0000-0000000000a1', 'sales_tax_payable', '', '82d00000-0000-0000-0000-000000000021'),
  ('82d00000-0000-0000-0000-0000000000a1', 'tips_payable', '', '82d00000-0000-0000-0000-000000000022'),
  ('82d00000-0000-0000-0000-0000000000a1', 'gift_card_liability', '', '82d00000-0000-0000-0000-000000000023'),
  ('82d00000-0000-0000-0000-0000000000a1', 'card_receivable', '', '82d00000-0000-0000-0000-000000000011'),
  ('82d00000-0000-0000-0000-0000000000a1', 'cash_receivable', '', '82d00000-0000-0000-0000-000000000012'),
  ('82d00000-0000-0000-0000-0000000000a1', 'delivery_receivable', '', '82d00000-0000-0000-0000-000000000013'),
  ('82d00000-0000-0000-0000-0000000000a1', 'card_fees', '', '82d00000-0000-0000-0000-000000000061'),
  ('82d00000-0000-0000-0000-0000000000a1', 'cash_over_short', '', '82d00000-0000-0000-0000-000000000062');

CREATE FUNCTION pg_temp.sale(d date, ext text, nm text, amt numeric, typ text DEFAULT 'sale', adj text DEFAULT NULL, cat uuid DEFAULT NULL, poscat text DEFAULT NULL, src text DEFAULT 'toast', parent uuid DEFAULT NULL)
RETURNS uuid LANGUAGE sql AS $$
  INSERT INTO unified_sales (restaurant_id, pos_system, external_order_id, external_item_id, item_name, quantity, unit_price, total_price, sale_date, item_type, adjustment_type, category_id, is_categorized, pos_category, parent_sale_id)
  VALUES ('82d00000-0000-0000-0000-0000000000a1', src, 'o-' || d, ext, nm, 1, amt, amt, d, typ, adj, cat, cat IS NOT NULL, poscat, parent) RETURNING id $$;
CREATE FUNCTION pg_temp.pay(d date, guid text, typ text, amt numeric, tip numeric DEFAULT 0, st text DEFAULT 'CAPTURED')
RETURNS void LANGUAGE sql AS $$
  INSERT INTO toast_payments (restaurant_id, toast_payment_guid, toast_order_guid, payment_type, amount, tip_amount, payment_date, payment_status, raw_json)
  VALUES ('82d00000-0000-0000-0000-0000000000a1', guid, 'o-' || d, typ, amt, tip, d, st, '{}') $$;
CREATE FUNCTION pg_temp.post(d date) RETURNS text LANGUAGE sql AS $$
  SELECT string_agg(status, ',') FROM post_pos_sales_days('82d00000-0000-0000-0000-0000000000a1', d, d) $$;
CREATE FUNCTION pg_temp.active(d date) RETURNS SETOF journal_entries LANGUAGE sql AS $$
  SELECT * FROM journal_entries WHERE restaurant_id = '82d00000-0000-0000-0000-0000000000a1' AND reference_type = 'pos_sales_day'
    AND reference_key LIKE d || ':%' AND reversed_by_entry_id IS NULL AND reverses_entry_id IS NULL $$;
CREATE FUNCTION pg_temp.st(d date) RETURNS text LANGUAGE sql AS $$
  SELECT status FROM pos_sales_days WHERE restaurant_id = '82d00000-0000-0000-0000-0000000000a1' AND sale_date = d $$;
-- The debit and the credit of one account in the active entry of a day.
CREATE FUNCTION pg_temp.dr(d date, a text) RETURNS numeric LANGUAGE sql AS $$
  SELECT COALESCE(sum(l.debit_amount), 0) FROM pg_temp.active(d) e JOIN journal_entry_lines l ON l.journal_entry_id = e.id
  WHERE l.account_id = ('82d00000-0000-0000-0000-0000000000' || a)::uuid $$;
CREATE FUNCTION pg_temp.cr(d date, a text) RETURNS numeric LANGUAGE sql AS $$
  SELECT COALESCE(sum(l.credit_amount), 0) FROM pg_temp.active(d) e JOIN journal_entry_lines l ON l.journal_entry_id = e.id
  WHERE l.account_id = ('82d00000-0000-0000-0000-0000000000' || a)::uuid $$;
CREATE FUNCTION pg_temp.age() RETURNS void LANGUAGE sql AS $$
  UPDATE pos_sales_day_changes SET created_at = now() - interval '1 hour' WHERE restaurant_id = '82d00000-0000-0000-0000-0000000000a1' $$;
CREATE FUNCTION pg_temp.marks(d date) RETURNS int LANGUAGE sql AS $$
  SELECT count(*)::int FROM pos_sales_day_changes WHERE restaurant_id = '82d00000-0000-0000-0000-0000000000a1' AND sale_date = d $$;

INSERT INTO connected_banks (id, restaurant_id, stripe_financial_account_id, institution_name, status, data_current_through) VALUES
  ('82d00000-0000-0000-0000-0000000000c1', '82d00000-0000-0000-0000-0000000000a1', 'fa_sales_13', 'Test Bank', 'connected', now());
INSERT INTO deposit_match_rules (id, restaurant_id, pos_source, rail, connected_bank_id, settlement, lag_days_min, lag_days_max, fee_pct_min, fee_pct_max, source_config) VALUES
  ('82d00000-0000-0000-0000-0000000000d1', '82d00000-0000-0000-0000-0000000000a1', 'toast', 'card', '82d00000-0000-0000-0000-0000000000c1', 'net', 1, 3, 1, 4, '{"card_payment_type":"CREDIT"}');
CREATE FUNCTION pg_temp.dep(n text, d timestamptz, amt numeric, cat uuid DEFAULT NULL) RETURNS void LANGUAGE sql AS $$
  INSERT INTO bank_transactions (id, restaurant_id, connected_bank_id, stripe_transaction_id, transaction_date, description, amount, category_id, is_categorized)
  VALUES (('82d00000-0000-0000-0000-0000000000' || n)::uuid, '82d00000-0000-0000-0000-0000000000a1', '82d00000-0000-0000-0000-0000000000c1', 'txn13_' || n, d, 'TOAST DEP', amt, cat, cat IS NOT NULL) $$;
CREATE FUNCTION pg_temp.bal(a text) RETURNS numeric LANGUAGE sql AS $$
  SELECT COALESCE(sum(l.debit_amount - l.credit_amount), 0) FROM journal_entry_lines l WHERE l.account_id = ('82d00000-0000-0000-0000-0000000000' || a)::uuid $$;
SELECT set_config('request.jwt.claims', '{"sub":"82d00000-0000-0000-0000-000000000001","role":"authenticated"}', true);

CREATE FUNCTION pg_temp.entry(n text) RETURNS uuid LANGUAGE sql AS $$
  SELECT id FROM journal_entries WHERE reference_type = 'bank_transaction' AND reference_id = ('82d00000-0000-0000-0000-0000000000' || n)::uuid
    AND reversed_by_entry_id IS NULL AND reverses_entry_id IS NULL $$;
CREATE FUNCTION pg_temp.links(n text) RETURNS text LANGUAGE sql AS $$
  SELECT string_agg(to_char(i.business_date, 'MM-DD') || ' ' || l.state, ',') FROM deposit_match_links l JOIN deposit_match_items i ON i.id = l.item_id
  WHERE l.bank_transaction_id = ('82d00000-0000-0000-0000-0000000000' || n)::uuid $$;
CREATE FUNCTION pg_temp.cat(n text) RETURNS text LANGUAGE sql AS $$
  SELECT right(category_id::text, 2) FROM bank_transactions WHERE id = ('82d00000-0000-0000-0000-0000000000' || n)::uuid $$;
CREATE FUNCTION pg_temp.refresh(d1 date, d2 date DEFAULT NULL) RETURNS void LANGUAGE sql AS $$
  SELECT refresh_deposit_matches('82d00000-0000-0000-0000-0000000000a1', d1, COALESCE(d2, d1)) $$;
CREATE FUNCTION pg_temp.day(d date, n text, amt numeric) RETURNS void LANGUAGE sql AS $$
  SELECT pg_temp.sale(d, 's' || n, 'Pretzel', amt); SELECT pg_temp.pay(d, 'p' || n, 'CREDIT', amt); SELECT pg_temp.post(d) $$;
CREATE FUNCTION pg_temp.as_user() RETURNS void LANGUAGE sql AS $$ SELECT set_config('request.jwt.claims', '{"sub":"82d00000-0000-0000-0000-000000000001","role":"authenticated"}', true) $$;
CREATE FUNCTION pg_temp.as_cron() RETURNS void LANGUAGE sql AS $$ SELECT set_config('request.jwt.claims', '', true) $$;
CREATE FUNCTION pg_temp.reason(n text) RETURNS text LANGUAGE sql AS $$
  SELECT reason FROM get_card_deposits_to_check('82d00000-0000-0000-0000-0000000000a1') WHERE bank_transaction_id = ('82d00000-0000-0000-0000-0000000000' || n)::uuid $$;
CREATE FUNCTION pg_temp.waits(n text) RETURNS boolean LANGUAGE sql AS $$ SELECT bank_line_waits_for_deposit(('82d00000-0000-0000-0000-0000000000' || n)::uuid) $$;
CREATE FUNCTION pg_temp.sweep() RETURNS void LANGUAGE sql AS $$ SELECT apply_rules_to_bank_transactions_internal('82d00000-0000-0000-0000-0000000000a1', 100, true) $$;
-- Post a day, its deposit and its match.
CREATE FUNCTION pg_temp.full_day(d date, n text, amt numeric, paid numeric) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_temp.day(d, n, amt);
  PERFORM pg_temp.dep(n, (deposit_match_business_days_after(d, 1) + time '12:00') AT TIME ZONE 'UTC', paid);
  PERFORM pg_temp.refresh(d);
END $$;
CREATE TEMP TABLE kept (n text, id uuid);
SELECT save_sales_posting_settings('82d00000-0000-0000-0000-0000000000a1', '2026-03-02', 5);
INSERT INTO chart_of_accounts (id, restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance) VALUES
  ('82d00000-0000-0000-0000-000000000014', '82d00000-0000-0000-0000-0000000000a1', 'A14', 'New Card Receivable', 'asset', 'accounts_receivable', 'debit');

INSERT INTO chart_of_accounts (id, restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance) VALUES
  ('82d00000-0000-0000-0000-000000000045', '82d00000-0000-0000-0000-0000000000a1', 'R45', 'Uncategorized Income', 'revenue', 'other_income', 'credit'),
  ('82d00000-0000-0000-0000-000000000015', '82d00000-0000-0000-0000-0000000000a1', 'A15', 'Second Bank', 'asset', 'cash', 'debit');
INSERT INTO connected_banks (id, restaurant_id, stripe_financial_account_id, institution_name, status, data_current_through, ledger_account_id) VALUES
  ('82d00000-0000-0000-0000-0000000000c2', '82d00000-0000-0000-0000-0000000000a1', 'fa_sales_13b', 'Second Bank', 'connected', now(), '82d00000-0000-0000-0000-000000000015');
CREATE FUNCTION pg_temp.keep(k text) RETURNS void LANGUAGE sql AS $$ INSERT INTO kept VALUES (k, pg_temp.entry(k)) $$;
CREATE FUNCTION pg_temp.same(k text) RETURNS boolean LANGUAGE sql AS $$ SELECT COALESCE(pg_temp.entry(k) = (SELECT id FROM kept WHERE n = k), false) $$;
CREATE FUNCTION pg_temp.job() RETURNS void LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_temp.as_cron(); PERFORM post_due_card_deposits(); PERFORM pg_temp.as_user(); END $$;
CREATE FUNCTION pg_temp.hourly() RETURNS void LANGUAGE plpgsql AS $$ BEGIN
  PERFORM pg_temp.as_cron(); PERFORM refresh_due_deposit_matches(); PERFORM post_due_card_deposits(); PERFORM pg_temp.as_user(); END $$;
CREATE FUNCTION pg_temp.act(n text) RETURNS text LANGUAGE sql AS $$
  SELECT x.reason || ' ' || (to_jsonb(x)->>'action') FROM get_card_deposits_to_check('82d00000-0000-0000-0000-0000000000a1') x WHERE x.bank_transaction_id = ('82d00000-0000-0000-0000-0000000000' || n)::uuid $$;
-- The card lines of the active entry: account and amount (credit less debit).
CREATE FUNCTION pg_temp.card(k text) RETURNS text LANGUAGE sql AS $$
  SELECT string_agg(right(l.account_id::text, 2) || ' ' || (l.credit_amount - l.debit_amount), ', ' ORDER BY l.account_id)
  FROM journal_entry_lines l WHERE l.journal_entry_id = pg_temp.entry(k) AND right(l.account_id::text, 2) IN ('11', '14') $$;

-- F7. New limits, a new rule set-up, and a deleted rule
SELECT pg_temp.full_day('2026-03-03', 'e1', 200, 194);
SELECT pg_temp.job(); SELECT pg_temp.keep('e1');
UPDATE deposit_match_rules SET fee_pct_max = 2 WHERE id = '82d00000-0000-0000-0000-0000000000d1';
SELECT pg_temp.refresh('2026-03-03'); SELECT pg_temp.job();
SELECT ok(pg_temp.same('e1'), 'F7: a lower fee limit does not change a posted deposit');
UPDATE deposit_match_rules SET fee_pct_max = 4, source_config = '{"card_payment_type":"OTHER"}' WHERE id = '82d00000-0000-0000-0000-0000000000d1';
SELECT pg_temp.refresh('2026-03-03'); SELECT pg_temp.job();
SELECT ok(pg_temp.same('e1'), 'F7: a new payment type in the rule does not change a posted deposit');
UPDATE deposit_match_rules SET source_config = '{"card_payment_type":"CREDIT"}' WHERE id = '82d00000-0000-0000-0000-0000000000d1';
SELECT pg_temp.refresh('2026-03-03'); SELECT pg_temp.job();

-- F3. The amounts agree again, and then the rule goes away
SELECT pg_temp.sale('2026-03-03', 'pe1_refund', 'Refund - CREDIT', -50, 'refund');
SELECT pg_temp.refresh('2026-03-03');
DELETE FROM unified_sales WHERE restaurant_id = '82d00000-0000-0000-0000-0000000000a1' AND external_item_id = 'pe1_refund';
SELECT pg_temp.refresh('2026-03-03'); SELECT pg_temp.job();
DELETE FROM deposit_match_rules WHERE id = '82d00000-0000-0000-0000-0000000000d1';
SELECT pg_temp.job();
SELECT ok(pg_temp.same('e1'), 'F3: a deleted rule does not reverse a correct deposit');
-- The sales of the day still count when there is no rule
SELECT pg_temp.sale('2026-03-03', 'pe1_refund', 'Refund - CREDIT', -50, 'refund');
SELECT pg_temp.post('2026-03-03'); SELECT pg_temp.hourly();
SELECT is(pg_temp.entry('e1'), NULL, 'F3: with no rule, a refund on its own day still reverses the deposit');
DELETE FROM unified_sales WHERE restaurant_id = '82d00000-0000-0000-0000-0000000000a1' AND external_item_id = 'pe1_refund';
SELECT pg_temp.post('2026-03-03');
INSERT INTO deposit_match_rules (id, restaurant_id, pos_source, rail, connected_bank_id, settlement, lag_days_min, lag_days_max, fee_pct_min, fee_pct_max, source_config) VALUES
  ('82d00000-0000-0000-0000-0000000000d1', '82d00000-0000-0000-0000-0000000000a1', 'toast', 'card', '82d00000-0000-0000-0000-0000000000c1', 'net', 1, 3, 1, 4, '{"card_payment_type":"CREDIT"}');
SELECT pg_temp.refresh('2026-03-03'); SELECT pg_temp.job();
SELECT is(pg_temp.card('e1'), '11 200.00', 'F3: a new rule matches the reversed deposit again');
-- A new rule must not give the paid day to a second deposit
UPDATE kept SET id = pg_temp.entry('e1') WHERE n = 'e1';
DELETE FROM deposit_match_rules WHERE id = '82d00000-0000-0000-0000-0000000000d1';
INSERT INTO deposit_match_rules (id, restaurant_id, pos_source, rail, connected_bank_id, settlement, lag_days_min, lag_days_max, fee_pct_min, fee_pct_max, source_config) VALUES
  ('82d00000-0000-0000-0000-0000000000d1', '82d00000-0000-0000-0000-0000000000a1', 'toast', 'card', '82d00000-0000-0000-0000-0000000000c1', 'net', 1, 3, 1, 4, '{"card_payment_type":"CREDIT"}');
SELECT pg_temp.dep('b1', '2026-03-04 12:00+00', 194.10);
SELECT pg_temp.refresh('2026-03-03'); SELECT pg_temp.job();
SELECT is(pg_temp.links('e1') || ' ' || COALESCE(pg_temp.links('b1'), 'none') || ' ' || pg_temp.same('e1'), '03-03 confirmed none true', 'F3: a rule that is added again keeps the paid day with its deposit');

-- F4. The refund carry does not depend on the range
SELECT pg_temp.full_day('2026-03-10', 'e0', 100, 97); SELECT pg_temp.job();
SELECT pg_temp.sale('2026-03-12', 'pe0_refund', 'Refund - CREDIT', -80, 'refund');
UPDATE unified_sales SET external_order_id = 'o-2026-03-10' WHERE restaurant_id = '82d00000-0000-0000-0000-0000000000a1' AND external_item_id = 'pe0_refund';
SELECT pg_temp.post('2026-03-12');
SELECT pg_temp.day('2026-03-24', 'e2', 1000); SELECT pg_temp.dep('e2', '2026-03-25 12:00+00', 890);
SELECT pg_temp.refresh('2026-03-24');
SELECT is((SELECT string_agg(to_char(business_date, 'MM-DD') || ' ' || round(expected_amount, 2), ', ' ORDER BY business_date) FROM deposit_match_items WHERE rule_id = '82d00000-0000-0000-0000-0000000000d1' AND business_date BETWEEN '2026-03-11' AND '2026-03-25'),
  '03-12 0.00, 03-24 920.00', 'F4: a refund from 12 days before goes to the next sales day, for a range of one day');
SELECT pg_temp.refresh('2026-03-12', '2026-03-24'); SELECT pg_temp.job(); SELECT pg_temp.keep('e2');
SELECT is(pg_temp.card('e2'), '11 920.00', 'F4: the deposit clears the sales less the refund');
SELECT pg_temp.refresh('2026-03-24'); SELECT pg_temp.job();
SELECT ok(pg_temp.same('e2'), 'F4: a different range does not change the posted deposit');
-- A refund that arrives late belongs to no paid deposit. The next open day takes it.
SELECT pg_temp.sale('2026-03-22', 'pe0_tip_refund', 'Refund - CREDIT', -30, 'refund');
UPDATE unified_sales SET external_order_id = 'o-2026-03-10' WHERE restaurant_id = '82d00000-0000-0000-0000-0000000000a1' AND external_item_id = 'pe0_tip_refund';
SELECT pg_temp.post('2026-03-22');
SELECT pg_temp.full_day('2026-03-26', 'e3', 500, 456);
SELECT pg_temp.refresh('2026-03-22', '2026-03-26'); SELECT pg_temp.job();
SELECT is(pg_temp.same('e2') || ' ' || pg_temp.card('e3'), 'true 11 470.00', 'F4: a late refund goes to the next day that has no deposit');

-- F5. The carry and the start date, and the carry and the card account
SELECT pg_temp.pay('2026-02-20', 'pb0', 'CREDIT', 90);
SELECT pg_temp.sale('2026-02-27', 'pb0_refund', 'Refund - CREDIT', -80, 'refund');
UPDATE unified_sales SET external_order_id = 'o-2026-02-20' WHERE restaurant_id = '82d00000-0000-0000-0000-0000000000a1' AND external_item_id = 'pb0_refund';
SELECT pg_temp.day('2026-03-02', 'b2', 1000); SELECT pg_temp.dep('b2', '2026-03-03 13:00+00', 891);
SELECT pg_temp.refresh('2026-02-27', '2026-03-02'); SELECT pg_temp.job();
SELECT is((SELECT reason || ' ' || before_start_amount FROM get_card_deposits_to_check('82d00000-0000-0000-0000-0000000000a1') WHERE bank_transaction_id = '82d00000-0000-0000-0000-0000000000b2'), 'crosses_start -80.00', 'F5: the owner sees a refund from before the start date');
SELECT pg_temp.sale('2026-04-01', 'pe2_refund', 'Refund - CREDIT', -80, 'refund');
UPDATE unified_sales SET external_order_id = 'o-2026-03-24' WHERE restaurant_id = '82d00000-0000-0000-0000-0000000000a1' AND external_item_id = 'pe2_refund';
SELECT pg_temp.post('2026-04-01');
SELECT save_sales_posting_account('82d00000-0000-0000-0000-0000000000a1', 'card_receivable', '', '82d00000-0000-0000-0000-000000000014');
SELECT pg_temp.day('2026-04-02', 'e4', 1000); SELECT pg_temp.dep('e4', '2026-04-03 12:00+00', 890);
SELECT pg_temp.refresh('2026-04-01', '2026-04-02'); SELECT pg_temp.job();
SELECT is(pg_temp.card('e4'), '11 -80.00, 14 1000.00', 'F5: the refund clears the card account of its own day');

-- F1. The list has each line that waits, with an action
SELECT pg_temp.day('2026-04-07', 'b3', 500);
SELECT pg_temp.dep('b3', '2026-04-08 12:00+00', 485); SELECT pg_temp.dep('b4', '2026-04-08 13:00+00', 486);
-- One transaction has one time, so the lines must be older than the refresh.
UPDATE bank_transactions SET created_at = now() - interval '1 hour' WHERE restaurant_id = '82d00000-0000-0000-0000-0000000000a1';
SELECT pg_temp.refresh('2026-04-07');
SELECT is((SELECT string_agg(reason || ' ' || (to_jsonb(x)->>'action'), ', ' ORDER BY reason) FROM get_card_deposits_to_check('82d00000-0000-0000-0000-0000000000a1') x WHERE amount IN (485, 486)), 'fits_day confirm, suggested confirm', 'F1: two deposits fit one day, and the owner sees both');
CREATE TEMP TABLE pick AS SELECT right(b.id::text, 2) AS n FROM bank_transactions b WHERE b.restaurant_id = '82d00000-0000-0000-0000-0000000000a1' AND b.amount IN (485, 486)
  AND NOT EXISTS (SELECT 1 FROM deposit_match_links l WHERE l.bank_transaction_id = b.id);
SELECT is(confirm_card_deposit_match('82d00000-0000-0000-0000-0000000000a1', ('82d00000-0000-0000-0000-0000000000' || (SELECT n FROM pick))::uuid), 'posted', 'F1: the owner can choose the deposit with no suggestion');
SELECT is((SELECT count(*)::int FROM bank_transactions b WHERE b.restaurant_id = '82d00000-0000-0000-0000-0000000000a1' AND b.amount IN (485, 486) AND bank_line_waits_for_deposit(b.id) AND NOT b.is_categorized), 0, 'F1: the other deposit does not wait');
SELECT uncategorize_bank_transaction('82d00000-0000-0000-0000-0000000000e3');
DELETE FROM deposit_match_links WHERE bank_transaction_id = '82d00000-0000-0000-0000-0000000000e3';
SELECT is(pg_temp.reason('e3'), 'person_cleared', 'F1: a line that a person cleared is on the list, also with no match');
-- The two sets are equal for random lines
SELECT setseed(0.42);
SELECT pg_temp.day('2026-04-13'::date + n, 'r' || n, 100 + 5 * n) FROM generate_series(0, 9) n;
INSERT INTO bank_transactions (restaurant_id, connected_bank_id, stripe_transaction_id, transaction_date, description, amount, created_at)
SELECT '82d00000-0000-0000-0000-0000000000a1', '82d00000-0000-0000-0000-0000000000c1', 'rnd13_' || n, '2026-04-14 12:00+00'::timestamptz + floor(random() * 13) * interval '1 day', 'TOAST DEP',
  round((95 + random() * 55)::numeric * (CASE WHEN random() < 0.25 THEN 2 ELSE 1 END), 2), now() - (CASE WHEN n % 9 = 0 THEN 1 ELSE 30 END) * interval '1 hour' FROM generate_series(1, 60) n;
SELECT pg_temp.refresh('2026-04-13', '2026-04-20');
CREATE FUNCTION pg_temp.wait_set() RETURNS TABLE (id uuid) LANGUAGE sql AS $$
  SELECT b.id FROM bank_transactions b WHERE b.restaurant_id = '82d00000-0000-0000-0000-0000000000a1' AND b.amount > 0 AND NOT b.is_categorized AND bank_line_waits_for_deposit(b.id) $$;
SELECT cmp_ok((SELECT count(*)::int FROM pg_temp.wait_set()), '>', 10, 'F1: many random lines wait');
SELECT set_eq('SELECT id FROM pg_temp.wait_set()', $$SELECT bank_transaction_id FROM get_card_deposits_to_check('82d00000-0000-0000-0000-0000000000a1') x WHERE to_jsonb(x)->>'is_waiting' = 'true'$$, 'F1: the list and the wait function have the same lines');
SELECT is((SELECT count(*)::int FROM get_card_deposits_to_check('82d00000-0000-0000-0000-0000000000a1') x WHERE reason IS NULL OR COALESCE(to_jsonb(x)->>'action', '') NOT IN ('confirm', 'post', 'category')), 0, 'F1: each line has a reason and an action');
DELETE FROM bank_transactions WHERE stripe_transaction_id LIKE 'rnd13_%';

-- F2. Two deposits for one day: a closed month opens again
SELECT pg_temp.day('2026-04-29', 'e5', 200);
SELECT pg_temp.dep('e5', '2026-04-30 12:00+00', 97); SELECT pg_temp.dep('e6', '2026-05-01 12:00+00', 97);
SELECT pg_temp.refresh('2026-04-29');
INSERT INTO deposit_match_links (restaurant_id, item_id, bank_transaction_id, allocated_amount, method, state)
SELECT i.restaurant_id, i.id, b.id, 97, 'manual', 'confirmed' FROM deposit_match_items i, bank_transactions b
WHERE i.rule_id = '82d00000-0000-0000-0000-0000000000d1' AND i.business_date = '2026-04-29' AND b.id IN ('82d00000-0000-0000-0000-0000000000e5', '82d00000-0000-0000-0000-0000000000e6');
SELECT pg_temp.refresh('2026-04-29');
INSERT INTO fiscal_periods (restaurant_id, period_start, period_end, is_closed, closed_at) VALUES ('82d00000-0000-0000-0000-0000000000a1', '2026-04-01', '2026-04-30', true, now());
SELECT pg_temp.hourly();
SELECT is(pg_temp.reason('e5'), 'closed_month', 'F2: the deposit of the closed month waits');
UPDATE fiscal_periods SET is_closed = false WHERE restaurant_id = '82d00000-0000-0000-0000-0000000000a1';
SELECT pg_temp.hourly();
SELECT is((SELECT sum(l.credit_amount) FROM journal_entry_lines l WHERE l.journal_entry_id IN (pg_temp.entry('e5'), pg_temp.entry('e6')) AND right(l.account_id::text, 2) = '14'), 200.00, 'F2: after the month opens, the two deposits clear 200.00');
-- The undo of a reconciliation
UPDATE bank_transactions SET is_reconciled = true WHERE id = '82d00000-0000-0000-0000-0000000000e5';
SELECT pg_temp.sale('2026-04-29', 'late5', 'Pretzel', 2); SELECT pg_temp.pay('2026-04-29', 'plate5', 'CREDIT', 2); SELECT pg_temp.post('2026-04-29');
SELECT pg_temp.hourly();
UPDATE bank_transactions SET is_reconciled = false WHERE id = '82d00000-0000-0000-0000-0000000000e5';
SELECT pg_temp.hourly();
SELECT is((SELECT sum(l.credit_amount) FROM journal_entry_lines l WHERE l.journal_entry_id IN (pg_temp.entry('e5'), pg_temp.entry('e6')) AND right(l.account_id::text, 2) = '14'), 202.00, 'F2: after the undo of a reconciliation, the two deposits clear the day');

-- F8 and F9. An open category, and a category that a person accepted
SELECT pg_temp.full_day('2026-05-04', 'e7', 200, 194);
SELECT ledger_set_bank_category('82d00000-0000-0000-0000-0000000000e7', '82d00000-0000-0000-0000-000000000045', 'x', 'user', true);
SELECT is(pg_temp.act('e7'), 'next_run post', 'F8: a line in Uncategorized Income is on the list');
SELECT pg_temp.job();
SELECT is(pg_temp.cat('e7') || ' ' || pg_temp.bal('45'), '14 0.00', 'F8: Uncategorized Income is no choice, so the deposit posts');
SELECT pg_temp.day('2026-05-06', 'e8', 200); SELECT pg_temp.dep('e8', '2026-05-07 12:00+00', 194);
UPDATE deposit_match_rules SET active = false WHERE id = '82d00000-0000-0000-0000-0000000000d1';
SELECT ledger_set_bank_category('82d00000-0000-0000-0000-0000000000e8', '82d00000-0000-0000-0000-000000000040', 'x', 'rule', true);
UPDATE deposit_match_rules SET active = true WHERE id = '82d00000-0000-0000-0000-0000000000d1';
SELECT pg_temp.refresh('2026-05-06'); SELECT pg_temp.job();
SELECT is(pg_temp.cat('e8'), '40', 'F9: cron keeps a category that a person accepted');
SELECT is((SELECT match_status FROM get_deposits_categorized_as_sales('82d00000-0000-0000-0000-0000000000a1') WHERE bank_transaction_id = '82d00000-0000-0000-0000-0000000000e8'), 'ready', 'F9: the owner sees that it counts as sales');

-- F10. The register goes off and on before its day posts again
SELECT pg_temp.full_day('2026-05-11', 'e9', 200, 194);
SELECT save_sales_posting_source('82d00000-0000-0000-0000-0000000000a1', 'toast', false); SELECT pg_temp.job();
SELECT is(pg_temp.reason('e9'), 'source_off', 'F10: the deposit waits for its register');
-- The queue row of the first post does not help.
DELETE FROM deposit_match_due WHERE restaurant_id = '82d00000-0000-0000-0000-0000000000a1';
SELECT save_sales_posting_source('82d00000-0000-0000-0000-0000000000a1', 'toast', true); SELECT pg_temp.hourly();
SELECT isnt(pg_temp.entry('e9'), NULL, 'F10: it posts after the register is on again');

-- F11. The bank corrects the date or the bank of a line
UPDATE bank_transactions SET transaction_date = '2026-05-13 12:00+00' WHERE id = '82d00000-0000-0000-0000-0000000000e9'; SELECT pg_temp.job();
SELECT is((SELECT entry_date FROM journal_entries WHERE id = pg_temp.entry('e9')), '2026-05-13'::date, 'F11: the entry moves to the new date');
UPDATE bank_transactions SET connected_bank_id = '82d00000-0000-0000-0000-0000000000c2' WHERE id = '82d00000-0000-0000-0000-0000000000e9'; SELECT pg_temp.job();
SELECT is(pg_temp.bal('15') || ' ' || pg_temp.card('e9'), '194.00 14 200.00', 'F11: the entry moves to the new bank account');

-- F6. The card account is not active
SELECT pg_temp.full_day('2026-05-18', 'ea', 200, 194);
DELETE FROM pos_sales_day_changes WHERE restaurant_id = '82d00000-0000-0000-0000-0000000000a1';
UPDATE chart_of_accounts SET is_active = false WHERE id = '82d00000-0000-0000-0000-000000000014';
SELECT is(pg_temp.marks('2026-05-18') || ' ' || pg_temp.marks('2026-05-11'), '1 0', 'F6: the open day of the account is due, and a paid day is not');
SELECT pg_temp.job();
SELECT is((SELECT reason || ' ' || (to_jsonb(x)->>'detail') FROM get_card_deposits_to_check('82d00000-0000-0000-0000-0000000000a1') x WHERE bank_transaction_id = '82d00000-0000-0000-0000-0000000000ea'), 'account_inactive New Card Receivable', 'F6: the message names the account');
SELECT pg_temp.age(); SELECT pg_temp.as_cron(); SELECT post_due_pos_sales_days(); SELECT pg_temp.as_user();
SELECT matches((SELECT message FROM pos_sales_days WHERE restaurant_id = '82d00000-0000-0000-0000-0000000000a1' AND sale_date = '2026-05-18'), 'New Card Receivable', 'F6: the message of the day names it too');
SELECT save_sales_posting_account('82d00000-0000-0000-0000-0000000000a1', 'card_receivable', '', '82d00000-0000-0000-0000-000000000011');
SELECT pg_temp.as_cron(); SELECT post_due_pos_sales_days(); SELECT pg_temp.hourly();
SELECT is(pg_temp.dr('2026-05-18', '11') || ' ' || pg_temp.card('ea'), '200.00 11 200.00', 'F6: the day and its deposit move to the new account');

-- F12. The settings do not lock the rows of the deposits
UPDATE card_deposit_postings SET needs_check = false WHERE restaurant_id = '82d00000-0000-0000-0000-0000000000a1';
DELETE FROM deposit_match_due WHERE restaurant_id = '82d00000-0000-0000-0000-0000000000a1';
SELECT save_sales_posting_settings('82d00000-0000-0000-0000-0000000000a1', '2026-03-02', 6);
SELECT is((SELECT count(*)::int FROM card_deposit_postings WHERE restaurant_id = '82d00000-0000-0000-0000-0000000000a1' AND needs_check)
  || ' ' || (SELECT count(*) FROM deposit_match_due WHERE restaurant_id = '82d00000-0000-0000-0000-0000000000a1' AND sale_date = '2026-03-02'), '0 1', 'F12: the save puts the days in the queue');

SELECT * FROM finish();
ROLLBACK;
