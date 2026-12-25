-- Random events against the rules of the card deposits. After each event:
--   a posted deposit changes only when its own sales changed,
--   the owner list has each line that waits,
--   no sales day is in two deposits' paid days, and each card balance is exact.
-- Models: specs/tla/ledger-card-deposit, invariants OwnChangeOnly, NoSilentWait. Invented data only.
BEGIN;
SELECT plan(5);
SET LOCAL role TO postgres;

INSERT INTO auth.users (id, email) VALUES
  ('82e00000-0000-0000-0000-000000000001', 'sales15-owner@example.com'),
  ('82e00000-0000-0000-0000-000000000002', 'sales15-outsider@example.com'),
  ('82e00000-0000-0000-0000-000000000003', 'sales15-staff@example.com');
INSERT INTO restaurants (id, name, timezone) VALUES
  ('82e00000-0000-0000-0000-0000000000a1', 'Sales Test A15', 'America/Chicago'),
  ('82e00000-0000-0000-0000-0000000000b1', 'Sales Test B15', 'America/Chicago');
INSERT INTO user_restaurants (user_id, restaurant_id, role) VALUES
  ('82e00000-0000-0000-0000-000000000001', '82e00000-0000-0000-0000-0000000000a1', 'owner'), ('82e00000-0000-0000-0000-000000000002', '82e00000-0000-0000-0000-0000000000b1', 'owner'), ('82e00000-0000-0000-0000-000000000003', '82e00000-0000-0000-0000-0000000000a1', 'staff')
ON CONFLICT (user_id, restaurant_id) DO UPDATE SET role = EXCLUDED.role;
DELETE FROM chart_of_accounts WHERE restaurant_id IN ('82e00000-0000-0000-0000-0000000000a1', '82e00000-0000-0000-0000-0000000000b1');
-- The account codes are not the usual codes. The code must not read them.
INSERT INTO chart_of_accounts (id, restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance) VALUES
  ('82e00000-0000-0000-0000-000000000010', '82e00000-0000-0000-0000-0000000000a1', '1000', 'Test Bank Cash', 'asset', 'cash', 'debit'),
  ('82e00000-0000-0000-0000-000000000011', '82e00000-0000-0000-0000-0000000000a1', 'A11', 'Card Payments Receivable', 'asset', 'accounts_receivable', 'debit'),
  ('82e00000-0000-0000-0000-000000000012', '82e00000-0000-0000-0000-0000000000a1', 'A12', 'Undeposited Funds', 'asset', 'cash', 'debit'),
  ('82e00000-0000-0000-0000-000000000013', '82e00000-0000-0000-0000-0000000000a1', 'A13', 'Delivery Partner Receivable', 'asset', 'accounts_receivable', 'debit'),
  ('82e00000-0000-0000-0000-000000000021', '82e00000-0000-0000-0000-0000000000a1', 'L21', 'Sales Tax Payable', 'liability', 'other_liabilities', 'credit'),
  ('82e00000-0000-0000-0000-000000000022', '82e00000-0000-0000-0000-0000000000a1', 'L22', 'Tips Payable', 'liability', 'payroll_liabilities', 'credit'),
  ('82e00000-0000-0000-0000-000000000023', '82e00000-0000-0000-0000-0000000000a1', 'L23', 'Gift Card Liability', 'liability', 'deferred_revenue', 'credit'),
  ('82e00000-0000-0000-0000-000000000040', '82e00000-0000-0000-0000-0000000000a1', 'R40', 'Food Sales', 'revenue', 'food_sales', 'credit'),
  ('82e00000-0000-0000-0000-000000000041', '82e00000-0000-0000-0000-0000000000a1', 'R41', 'Beverage Sales', 'revenue', 'beverage_sales', 'credit'),
  ('82e00000-0000-0000-0000-000000000042', '82e00000-0000-0000-0000-0000000000a1', 'R42', 'Discounts Given', 'revenue', 'other_income', 'debit'),
  ('82e00000-0000-0000-0000-000000000043', '82e00000-0000-0000-0000-0000000000a1', 'R43', 'Refunds & Returns', 'revenue', 'other_income', 'debit'),
  ('82e00000-0000-0000-0000-000000000044', '82e00000-0000-0000-0000-0000000000a1', 'R44', 'Gift Card Redemptions', 'revenue', 'other_income', 'credit'),
  ('82e00000-0000-0000-0000-000000000061', '82e00000-0000-0000-0000-0000000000a1', 'E61', 'Credit Card Fees', 'expense', 'other_expenses', 'debit'),
  ('82e00000-0000-0000-0000-000000000062', '82e00000-0000-0000-0000-0000000000a1', 'E62', 'Cash Over / Short', 'expense', 'other_expenses', 'debit');
INSERT INTO ledger_account_roles (restaurant_id, role, qualifier, account_id) VALUES
  ('82e00000-0000-0000-0000-0000000000a1', 'sales', '', '82e00000-0000-0000-0000-000000000040'),
  ('82e00000-0000-0000-0000-0000000000a1', 'sales', 'Drinks', '82e00000-0000-0000-0000-000000000041'),
  ('82e00000-0000-0000-0000-0000000000a1', 'discounts', '', '82e00000-0000-0000-0000-000000000042'),
  ('82e00000-0000-0000-0000-0000000000a1', 'refunds', '', '82e00000-0000-0000-0000-000000000043'),
  ('82e00000-0000-0000-0000-0000000000a1', 'sales_tax_payable', '', '82e00000-0000-0000-0000-000000000021'),
  ('82e00000-0000-0000-0000-0000000000a1', 'tips_payable', '', '82e00000-0000-0000-0000-000000000022'),
  ('82e00000-0000-0000-0000-0000000000a1', 'gift_card_liability', '', '82e00000-0000-0000-0000-000000000023'),
  ('82e00000-0000-0000-0000-0000000000a1', 'card_receivable', '', '82e00000-0000-0000-0000-000000000011'),
  ('82e00000-0000-0000-0000-0000000000a1', 'cash_receivable', '', '82e00000-0000-0000-0000-000000000012'),
  ('82e00000-0000-0000-0000-0000000000a1', 'delivery_receivable', '', '82e00000-0000-0000-0000-000000000013'),
  ('82e00000-0000-0000-0000-0000000000a1', 'card_fees', '', '82e00000-0000-0000-0000-000000000061'),
  ('82e00000-0000-0000-0000-0000000000a1', 'cash_over_short', '', '82e00000-0000-0000-0000-000000000062');

CREATE FUNCTION pg_temp.sale(d date, ext text, nm text, amt numeric, typ text DEFAULT 'sale', adj text DEFAULT NULL, cat uuid DEFAULT NULL, poscat text DEFAULT NULL, src text DEFAULT 'toast', parent uuid DEFAULT NULL)
RETURNS uuid LANGUAGE sql AS $$
  INSERT INTO unified_sales (restaurant_id, pos_system, external_order_id, external_item_id, item_name, quantity, unit_price, total_price, sale_date, item_type, adjustment_type, category_id, is_categorized, pos_category, parent_sale_id)
  VALUES ('82e00000-0000-0000-0000-0000000000a1', src, 'o-' || d, ext, nm, 1, amt, amt, d, typ, adj, cat, cat IS NOT NULL, poscat, parent) RETURNING id $$;
CREATE FUNCTION pg_temp.pay(d date, guid text, typ text, amt numeric, tip numeric DEFAULT 0, st text DEFAULT 'CAPTURED')
RETURNS void LANGUAGE sql AS $$
  INSERT INTO toast_payments (restaurant_id, toast_payment_guid, toast_order_guid, payment_type, amount, tip_amount, payment_date, payment_status, raw_json)
  VALUES ('82e00000-0000-0000-0000-0000000000a1', guid, 'o-' || d, typ, amt, tip, d, st, '{}') $$;
CREATE FUNCTION pg_temp.post(d date) RETURNS text LANGUAGE sql AS $$
  SELECT string_agg(status, ',') FROM post_pos_sales_days('82e00000-0000-0000-0000-0000000000a1', d, d) $$;
CREATE FUNCTION pg_temp.active(d date) RETURNS SETOF journal_entries LANGUAGE sql AS $$
  SELECT * FROM journal_entries WHERE restaurant_id = '82e00000-0000-0000-0000-0000000000a1' AND reference_type = 'pos_sales_day'
    AND reference_key LIKE d || ':%' AND reversed_by_entry_id IS NULL AND reverses_entry_id IS NULL $$;
CREATE FUNCTION pg_temp.st(d date) RETURNS text LANGUAGE sql AS $$
  SELECT status FROM pos_sales_days WHERE restaurant_id = '82e00000-0000-0000-0000-0000000000a1' AND sale_date = d $$;
-- The debit and the credit of one account in the active entry of a day.
CREATE FUNCTION pg_temp.dr(d date, a text) RETURNS numeric LANGUAGE sql AS $$
  SELECT COALESCE(sum(l.debit_amount), 0) FROM pg_temp.active(d) e JOIN journal_entry_lines l ON l.journal_entry_id = e.id
  WHERE l.account_id = ('82e00000-0000-0000-0000-0000000000' || a)::uuid $$;
CREATE FUNCTION pg_temp.cr(d date, a text) RETURNS numeric LANGUAGE sql AS $$
  SELECT COALESCE(sum(l.credit_amount), 0) FROM pg_temp.active(d) e JOIN journal_entry_lines l ON l.journal_entry_id = e.id
  WHERE l.account_id = ('82e00000-0000-0000-0000-0000000000' || a)::uuid $$;
CREATE FUNCTION pg_temp.age() RETURNS void LANGUAGE sql AS $$
  UPDATE pos_sales_day_changes SET created_at = now() - interval '1 hour' WHERE restaurant_id = '82e00000-0000-0000-0000-0000000000a1' $$;
CREATE FUNCTION pg_temp.marks(d date) RETURNS int LANGUAGE sql AS $$
  SELECT count(*)::int FROM pos_sales_day_changes WHERE restaurant_id = '82e00000-0000-0000-0000-0000000000a1' AND sale_date = d $$;

INSERT INTO connected_banks (id, restaurant_id, stripe_financial_account_id, institution_name, status, data_current_through) VALUES
  ('82e00000-0000-0000-0000-0000000000c1', '82e00000-0000-0000-0000-0000000000a1', 'fa_sales_15', 'Test Bank', 'connected', now());
INSERT INTO deposit_match_rules (id, restaurant_id, pos_source, rail, connected_bank_id, settlement, lag_days_min, lag_days_max, fee_pct_min, fee_pct_max, source_config) VALUES
  ('82e00000-0000-0000-0000-0000000000d1', '82e00000-0000-0000-0000-0000000000a1', 'toast', 'card', '82e00000-0000-0000-0000-0000000000c1', 'net', 1, 3, 1, 4, '{"card_payment_type":"CREDIT"}');
CREATE FUNCTION pg_temp.dep(n text, d timestamptz, amt numeric, cat uuid DEFAULT NULL) RETURNS void LANGUAGE sql AS $$
  INSERT INTO bank_transactions (id, restaurant_id, connected_bank_id, stripe_transaction_id, transaction_date, description, amount, category_id, is_categorized)
  VALUES (('82e00000-0000-0000-0000-0000000000' || n)::uuid, '82e00000-0000-0000-0000-0000000000a1', '82e00000-0000-0000-0000-0000000000c1', 'txn15_' || n, d, 'TOAST DEP', amt, cat, cat IS NOT NULL) $$;
CREATE FUNCTION pg_temp.bal(a text) RETURNS numeric LANGUAGE sql AS $$
  SELECT COALESCE(sum(l.debit_amount - l.credit_amount), 0) FROM journal_entry_lines l WHERE l.account_id = ('82e00000-0000-0000-0000-0000000000' || a)::uuid $$;
SELECT set_config('request.jwt.claims', '{"sub":"82e00000-0000-0000-0000-000000000001","role":"authenticated"}', true);

CREATE FUNCTION pg_temp.entry(n text) RETURNS uuid LANGUAGE sql AS $$
  SELECT id FROM journal_entries WHERE reference_type = 'bank_transaction' AND reference_id = ('82e00000-0000-0000-0000-0000000000' || n)::uuid
    AND reversed_by_entry_id IS NULL AND reverses_entry_id IS NULL $$;
CREATE FUNCTION pg_temp.links(n text) RETURNS text LANGUAGE sql AS $$
  SELECT string_agg(to_char(i.business_date, 'MM-DD') || ' ' || l.state, ',') FROM deposit_match_links l JOIN deposit_match_items i ON i.id = l.item_id
  WHERE l.bank_transaction_id = ('82e00000-0000-0000-0000-0000000000' || n)::uuid $$;
CREATE FUNCTION pg_temp.cat(n text) RETURNS text LANGUAGE sql AS $$
  SELECT right(category_id::text, 2) FROM bank_transactions WHERE id = ('82e00000-0000-0000-0000-0000000000' || n)::uuid $$;
CREATE FUNCTION pg_temp.refresh(d1 date, d2 date DEFAULT NULL) RETURNS void LANGUAGE sql AS $$
  SELECT refresh_deposit_matches('82e00000-0000-0000-0000-0000000000a1', d1, COALESCE(d2, d1)) $$;
CREATE FUNCTION pg_temp.day(d date, n text, amt numeric) RETURNS void LANGUAGE sql AS $$
  SELECT pg_temp.sale(d, 's' || n, 'Pretzel', amt); SELECT pg_temp.pay(d, 'p' || n, 'CREDIT', amt); SELECT pg_temp.post(d) $$;
CREATE FUNCTION pg_temp.as_user() RETURNS void LANGUAGE sql AS $$ SELECT set_config('request.jwt.claims', '{"sub":"82e00000-0000-0000-0000-000000000001","role":"authenticated"}', true) $$;
CREATE FUNCTION pg_temp.as_cron() RETURNS void LANGUAGE sql AS $$ SELECT set_config('request.jwt.claims', '', true) $$;
CREATE FUNCTION pg_temp.reason(n text) RETURNS text LANGUAGE sql AS $$
  SELECT reason FROM get_card_deposits_to_check('82e00000-0000-0000-0000-0000000000a1') WHERE bank_transaction_id = ('82e00000-0000-0000-0000-0000000000' || n)::uuid $$;
CREATE FUNCTION pg_temp.waits(n text) RETURNS boolean LANGUAGE sql AS $$ SELECT bank_line_waits_for_deposit(('82e00000-0000-0000-0000-0000000000' || n)::uuid) $$;
CREATE FUNCTION pg_temp.sweep() RETURNS void LANGUAGE sql AS $$ SELECT apply_rules_to_bank_transactions_internal('82e00000-0000-0000-0000-0000000000a1', 100, true) $$;
-- Post a day, its deposit and its match.
CREATE FUNCTION pg_temp.full_day(d date, n text, amt numeric, paid numeric) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_temp.day(d, n, amt);
  PERFORM pg_temp.dep(n, (deposit_match_business_days_after(d, 1) + time '12:00') AT TIME ZONE 'UTC', paid);
  PERFORM pg_temp.refresh(d);
END $$;
CREATE TEMP TABLE kept (n text, id uuid);
SELECT save_sales_posting_settings('82e00000-0000-0000-0000-0000000000a1', '2026-03-02', 5);
INSERT INTO chart_of_accounts (id, restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance) VALUES
  ('82e00000-0000-0000-0000-000000000014', '82e00000-0000-0000-0000-0000000000a1', 'A14', 'New Card Receivable', 'asset', 'accounts_receivable', 'debit');

INSERT INTO chart_of_accounts (id, restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance) VALUES
  ('82e00000-0000-0000-0000-000000000045', '82e00000-0000-0000-0000-0000000000a1', 'R45', 'Uncategorized Income', 'revenue', 'other_income', 'credit'),
  ('82e00000-0000-0000-0000-000000000015', '82e00000-0000-0000-0000-0000000000a1', 'A15', 'Second Bank', 'asset', 'cash', 'debit');
INSERT INTO connected_banks (id, restaurant_id, stripe_financial_account_id, institution_name, status, data_current_through, ledger_account_id) VALUES
  ('82e00000-0000-0000-0000-0000000000c2', '82e00000-0000-0000-0000-0000000000a1', 'fa_sales_15b', 'Second Bank', 'connected', now(), '82e00000-0000-0000-0000-000000000015');
CREATE FUNCTION pg_temp.keep(k text) RETURNS void LANGUAGE sql AS $$ INSERT INTO kept VALUES (k, pg_temp.entry(k)) $$;
CREATE FUNCTION pg_temp.same(k text) RETURNS boolean LANGUAGE sql AS $$ SELECT COALESCE(pg_temp.entry(k) = (SELECT id FROM kept WHERE n = k), false) $$;
CREATE FUNCTION pg_temp.job() RETURNS void LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_temp.as_cron(); PERFORM post_due_card_deposits(); PERFORM pg_temp.as_user(); END $$;
CREATE FUNCTION pg_temp.hourly() RETURNS void LANGUAGE plpgsql AS $$ BEGIN
  PERFORM pg_temp.as_cron(); PERFORM refresh_due_deposit_matches(); PERFORM post_due_card_deposits(); PERFORM pg_temp.as_user(); END $$;
CREATE FUNCTION pg_temp.act(n text) RETURNS text LANGUAGE sql AS $$
  SELECT x.reason || ' ' || (to_jsonb(x)->>'action') FROM get_card_deposits_to_check('82e00000-0000-0000-0000-0000000000a1') x WHERE x.bank_transaction_id = ('82e00000-0000-0000-0000-0000000000' || n)::uuid $$;
-- The card lines of the active entry: account and amount (credit less debit).
CREATE FUNCTION pg_temp.card(k text) RETURNS text LANGUAGE sql AS $$
  SELECT string_agg(right(l.account_id::text, 2) || ' ' || (l.credit_amount - l.debit_amount), ', ' ORDER BY l.account_id)
  FROM journal_entry_lines l WHERE l.journal_entry_id = pg_temp.entry(k) AND right(l.account_id::text, 2) IN ('11', '14') $$;


CREATE TEMP TABLE snap (id uuid PRIMARY KEY, entry uuid);
CREATE TEMP TABLE faults (what text);
CREATE FUNCTION pg_temp.active_entry(b uuid) RETURNS uuid LANGUAGE sql AS $$
  SELECT id FROM journal_entries WHERE reference_type = 'bank_transaction' AND reference_id = b AND reversed_by_entry_id IS NULL AND reverses_entry_id IS NULL $$;
CREATE FUNCTION pg_temp.new_dep(k text, d date, amt numeric) RETURNS void LANGUAGE sql AS $$
  INSERT INTO bank_transactions (restaurant_id, connected_bank_id, stripe_transaction_id, transaction_date, description, amount, created_at)
  VALUES ('82e00000-0000-0000-0000-0000000000a1', '82e00000-0000-0000-0000-0000000000c1', 'rnd15_' || k, (d + time '12:00') AT TIME ZONE 'UTC', 'TOAST DEP', amt, now() - interval '2 hours') $$;

-- One random event. It returns its name.
CREATE FUNCTION pg_temp.event(k text, d date) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE r numeric := random(); x record; amt numeric;
BEGIN
  IF r < 0.12 THEN
    UPDATE deposit_match_rules SET fee_pct_max = round((1 + random() * 4)::numeric, 1) WHERE restaurant_id = '82e00000-0000-0000-0000-0000000000a1'; RETURN 'new limit';
  ELSIF r < 0.20 THEN
    DELETE FROM deposit_match_rules WHERE restaurant_id = '82e00000-0000-0000-0000-0000000000a1'; RETURN 'delete rule';
  ELSIF r < 0.32 THEN
    INSERT INTO deposit_match_rules (restaurant_id, pos_source, rail, connected_bank_id, settlement, lag_days_min, lag_days_max, fee_pct_min, fee_pct_max, source_config)
    VALUES ('82e00000-0000-0000-0000-0000000000a1', 'toast', 'card', '82e00000-0000-0000-0000-0000000000c1', 'net', 1, 3, 1, 4, '{"card_payment_type":"CREDIT"}') ON CONFLICT DO NOTHING; RETURN 'add rule';
  ELSIF r < 0.36 THEN
    UPDATE deposit_match_rules SET active = NOT active WHERE restaurant_id = '82e00000-0000-0000-0000-0000000000a1'; RETURN 'rule off or on';
  ELSIF r < 0.40 THEN
    UPDATE deposit_match_rules SET source_config = jsonb_build_object('card_payment_type', CASE WHEN random() < 0.6 THEN 'CREDIT' ELSE 'OTHER' END) WHERE restaurant_id = '82e00000-0000-0000-0000-0000000000a1'; RETURN 'new payment type';
  ELSIF r < 0.50 THEN
    DELETE FROM deposit_match_links WHERE random() < 0.3 AND bank_transaction_id IN (SELECT id FROM snap); RETURN 'delete link';
  ELSIF r < 0.60 THEN
    PERFORM pg_temp.new_dep(k, d + 1, round((75 + random() * 130)::numeric, 2)); RETURN 'similar deposit';
  ELSIF r < 0.68 THEN
    UPDATE bank_transactions SET is_reconciled = NOT is_reconciled WHERE is_categorized AND id IN (SELECT id FROM snap WHERE random() < 0.15); RETURN 'reconcile';
  ELSIF r < 0.74 THEN
    -- Two deposits for one open day. A person makes the match.
    FOR x IN SELECT i.id, i.expected_amount AS e FROM deposit_match_items i WHERE i.restaurant_id = '82e00000-0000-0000-0000-0000000000a1' AND i.expected_amount > 20
               AND NOT EXISTS (SELECT 1 FROM deposit_match_links l WHERE l.item_id = i.id) ORDER BY random() LIMIT 2 LOOP
      PERFORM pg_temp.new_dep(k || x.id || n, '2026-03-30'::date + 2 * n, round(x.e * (0.3 * n + 0.07) * 0.97, 2)) FROM generate_series(1, 2) n;
      INSERT INTO deposit_match_links (restaurant_id, item_id, bank_transaction_id, allocated_amount, method, state)
      SELECT '82e00000-0000-0000-0000-0000000000a1', x.id, b.id, b.amount, 'manual', 'confirmed' FROM bank_transactions b WHERE b.stripe_transaction_id LIKE 'rnd15_' || k || x.id || '%';
    END LOOP; RETURN 'two deposits';
  ELSIF r < 0.80 THEN
    UPDATE fiscal_periods SET is_closed = NOT is_closed WHERE restaurant_id = '82e00000-0000-0000-0000-0000000000a1'; RETURN 'close or open month';
  ELSIF r < 0.84 THEN
    PERFORM save_sales_posting_account('82e00000-0000-0000-0000-0000000000a1', 'card_receivable', '', ('82e00000-0000-0000-0000-0000000000' || CASE WHEN random() < 0.5 THEN '14' ELSE '11' END)::uuid); RETURN 'new account';
  ELSIF r < 0.88 THEN
    FOR x IN SELECT s.id FROM snap s WHERE NOT card_deposit_is_frozen(s.id) ORDER BY random() LIMIT 1 LOOP
      PERFORM uncategorize_bank_transaction(x.id); DELETE FROM snap WHERE id = x.id;
    END LOOP; RETURN 'clear';
  END IF;
  -- New sales or a refund. The deposits that paid this day can change.
  amt := round((random() * 6)::numeric, 2);
  PERFORM pg_temp.pay(d, 'p' || k, 'CREDIT', amt); PERFORM pg_temp.sale(d, 's' || k, 'Pretzel', amt);
  IF random() < 0.5 THEN PERFORM pg_temp.sale(d, 'p' || k || '_refund', 'Refund - CREDIT', -round((random() * 40)::numeric, 2), 'refund'); END IF;
  PERFORM pg_temp.post(d);
  DELETE FROM snap s WHERE EXISTS (SELECT 1 FROM card_deposit_paid_days p CROSS JOIN jsonb_to_recordset(p.parts) AS y(d date) WHERE p.bank_transaction_id = s.id AND y.d = event.d);
  RETURN 'sales';
END $f$;

CREATE FUNCTION pg_temp.check_rules(ev text) RETURNS void LANGUAGE sql AS $$
  INSERT INTO faults
  SELECT ev || ': a posted deposit changed' FROM snap s
  WHERE pg_temp.active_entry(s.id) IS DISTINCT FROM s.entry AND ev NOT LIKE '%reconcile' AND ev NOT LIKE '%month'
  UNION ALL
  SELECT ev || ': a line waits, and the list does not agree' FROM (
    SELECT b.id FROM bank_transactions b WHERE b.restaurant_id = '82e00000-0000-0000-0000-0000000000a1' AND NOT b.is_categorized AND bank_line_waits_for_deposit(b.id)) a
  FULL JOIN (SELECT c.bank_transaction_id AS id FROM get_card_deposits_to_check('82e00000-0000-0000-0000-0000000000a1') c WHERE c.is_waiting) l ON l.id = a.id
  WHERE a.id IS NULL OR l.id IS NULL
  UNION ALL
  SELECT ev || ': two sales days took one refund' FROM (SELECT DISTINCT sale_date, parts FROM card_deposit_paid_days WHERE restaurant_id = '82e00000-0000-0000-0000-0000000000a1') p
  CROSS JOIN jsonb_to_recordset(p.parts) AS y(d date) GROUP BY y.d HAVING count(DISTINCT p.sale_date) > 1
  UNION ALL
  -- The card money that is open is the sales days less the paid days.
  SELECT ev || ': the card balance is not exact' FROM (
    SELECT (SELECT COALESCE(sum(y.debit - y.credit), 0) FROM pos_sales_days d CROSS JOIN jsonb_to_recordset(d.posted_lines) AS y(kind text, debit numeric, credit numeric)
            WHERE d.restaurant_id = '82e00000-0000-0000-0000-0000000000a1' AND y.kind = 'card')
         - (SELECT COALESCE(sum(p.amount + p.fee), 0) FROM card_deposit_paid_days p WHERE p.restaurant_id = '82e00000-0000-0000-0000-0000000000a1') AS wanted) z
  WHERE pg_temp.bal('11') + pg_temp.bal('14') <> z.wanted $$;

-- 28 sales days, and 15 events. It undoes its writes and returns {posted, faults}.
CREATE FUNCTION pg_temp.random_run(seed int) RETURNS jsonb LANGUAGE plpgsql AS $f$
DECLARE d date; amt numeric; ev text; v_result jsonb;
BEGIN
  PERFORM setseed(seed / 1000.0);
  FOR d IN SELECT g::date FROM generate_series('2026-03-02'::date, '2026-03-29', '1 day') g LOOP
    CONTINUE WHEN random() < 0.2;
    amt := round((80 + random() * 60)::numeric, 2);
    PERFORM pg_temp.sale(d, 's' || d, 'Pretzel', amt); PERFORM pg_temp.pay(d, 'p' || d, 'CREDIT', amt);
    IF random() < 0.25 THEN PERFORM pg_temp.sale(d, 'p' || d || '_refund', 'Refund - CREDIT', -round((random() * 250)::numeric, 2), 'refund'); END IF;
    PERFORM pg_temp.post(d);
    IF random() < 0.85 THEN PERFORM pg_temp.new_dep(d::text, deposit_match_business_days_after(d, 1), round(amt * (0.965 + random() * 0.02)::numeric, 2)); END IF;
  END LOOP;
  PERFORM pg_temp.refresh('2026-03-02', '2026-03-30'); PERFORM pg_temp.job();
  FOR k IN 1..15 LOOP
    -- Leave out a deposit whose own sales changed before, for example while its month was closed.
    DELETE FROM snap; INSERT INTO snap SELECT p.bank_transaction_id, pg_temp.active_entry(p.bank_transaction_id) FROM card_deposit_paid_days p
    GROUP BY 1 HAVING bool_and((SELECT bool_and(y.a = COALESCE((SELECT x.expected_amount FROM deposit_match_dispatch('toast', p.restaurant_id, y.d, y.d, p.rule->'source_config') x), 0))
                                FROM jsonb_to_recordset(p.parts) AS y(d date, a numeric)));
    d := '2026-03-02'::date + floor(random() * 28)::int;
    ev := 'event ' || k || ' ' || pg_temp.event('ev' || k, d);
    PERFORM pg_temp.refresh(d, CASE WHEN random() < 0.5 THEN '2026-03-31'::date ELSE d END);
    PERFORM pg_temp.job(); PERFORM pg_temp.hourly(); PERFORM pg_temp.hourly();
    PERFORM pg_temp.check_rules(ev);
  END LOOP;
  v_result := jsonb_build_object('posted', (SELECT count(*) FROM card_deposit_paid_days), 'faults', (SELECT jsonb_agg(DISTINCT what) FROM faults));
  RAISE EXCEPTION '%', v_result USING ERRCODE = 'ZZ001';
EXCEPTION WHEN SQLSTATE 'ZZ001' THEN
  RETURN SQLERRM::jsonb;
END $f$;
INSERT INTO fiscal_periods (restaurant_id, period_start, period_end, is_closed) VALUES ('82e00000-0000-0000-0000-0000000000a1', '2026-03-01', '2026-03-31', false);

CREATE TEMP TABLE runs AS SELECT n, pg_temp.random_run(n) AS r FROM unnest(ARRAY[11, 22, 33, 44]) n;
SELECT is(r->'faults', 'null'::jsonb, 'random run ' || n || ' holds each rule') FROM runs ORDER BY n;
SELECT cmp_ok((SELECT min((r->>'posted')::int) FROM runs), '>', 2, 'each random run posts deposits');

SELECT * FROM finish();
ROLLBACK;
