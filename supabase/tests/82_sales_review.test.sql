-- Two register sources, late refunds, deposits across a start date or a close, tokens, brands and limits.
-- Criteria: docs/accounting/packages/02-sales.md. Invented data only.
BEGIN;
SELECT plan(33);
SET LOCAL role TO postgres;

INSERT INTO auth.users (id, email) VALUES
  ('82b00000-0000-0000-0000-000000000001', 'sales11-owner@example.com'),
  ('82b00000-0000-0000-0000-000000000002', 'sales11-outsider@example.com'),
  ('82b00000-0000-0000-0000-000000000003', 'sales11-staff@example.com');
INSERT INTO restaurants (id, name, timezone) VALUES
  ('82b00000-0000-0000-0000-0000000000a1', 'Sales Test A11', 'America/Chicago'),
  ('82b00000-0000-0000-0000-0000000000b1', 'Sales Test B11', 'America/Chicago');
INSERT INTO user_restaurants (user_id, restaurant_id, role) VALUES
  ('82b00000-0000-0000-0000-000000000001', '82b00000-0000-0000-0000-0000000000a1', 'owner'), ('82b00000-0000-0000-0000-000000000002', '82b00000-0000-0000-0000-0000000000b1', 'owner'), ('82b00000-0000-0000-0000-000000000003', '82b00000-0000-0000-0000-0000000000a1', 'staff')
ON CONFLICT (user_id, restaurant_id) DO UPDATE SET role = EXCLUDED.role;
DELETE FROM chart_of_accounts WHERE restaurant_id IN ('82b00000-0000-0000-0000-0000000000a1', '82b00000-0000-0000-0000-0000000000b1');
-- The account codes are not the usual codes. The code must not read them.
INSERT INTO chart_of_accounts (id, restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance) VALUES
  ('82b00000-0000-0000-0000-000000000010', '82b00000-0000-0000-0000-0000000000a1', '1000', 'Test Bank Cash', 'asset', 'cash', 'debit'),
  ('82b00000-0000-0000-0000-000000000011', '82b00000-0000-0000-0000-0000000000a1', 'A11', 'Card Payments Receivable', 'asset', 'accounts_receivable', 'debit'),
  ('82b00000-0000-0000-0000-000000000012', '82b00000-0000-0000-0000-0000000000a1', 'A12', 'Undeposited Funds', 'asset', 'cash', 'debit'),
  ('82b00000-0000-0000-0000-000000000013', '82b00000-0000-0000-0000-0000000000a1', 'A13', 'Delivery Partner Receivable', 'asset', 'accounts_receivable', 'debit'),
  ('82b00000-0000-0000-0000-000000000021', '82b00000-0000-0000-0000-0000000000a1', 'L21', 'Sales Tax Payable', 'liability', 'other_liabilities', 'credit'),
  ('82b00000-0000-0000-0000-000000000022', '82b00000-0000-0000-0000-0000000000a1', 'L22', 'Tips Payable', 'liability', 'payroll_liabilities', 'credit'),
  ('82b00000-0000-0000-0000-000000000023', '82b00000-0000-0000-0000-0000000000a1', 'L23', 'Gift Card Liability', 'liability', 'deferred_revenue', 'credit'),
  ('82b00000-0000-0000-0000-000000000040', '82b00000-0000-0000-0000-0000000000a1', 'R40', 'Food Sales', 'revenue', 'food_sales', 'credit'),
  ('82b00000-0000-0000-0000-000000000041', '82b00000-0000-0000-0000-0000000000a1', 'R41', 'Beverage Sales', 'revenue', 'beverage_sales', 'credit'),
  ('82b00000-0000-0000-0000-000000000042', '82b00000-0000-0000-0000-0000000000a1', 'R42', 'Discounts Given', 'revenue', 'other_income', 'debit'),
  ('82b00000-0000-0000-0000-000000000043', '82b00000-0000-0000-0000-0000000000a1', 'R43', 'Refunds & Returns', 'revenue', 'other_income', 'debit'),
  ('82b00000-0000-0000-0000-000000000044', '82b00000-0000-0000-0000-0000000000a1', 'R44', 'Gift Card Redemptions', 'revenue', 'other_income', 'credit'),
  ('82b00000-0000-0000-0000-000000000061', '82b00000-0000-0000-0000-0000000000a1', 'E61', 'Credit Card Fees', 'expense', 'other_expenses', 'debit'),
  ('82b00000-0000-0000-0000-000000000062', '82b00000-0000-0000-0000-0000000000a1', 'E62', 'Cash Over / Short', 'expense', 'other_expenses', 'debit');
INSERT INTO ledger_account_roles (restaurant_id, role, qualifier, account_id) VALUES
  ('82b00000-0000-0000-0000-0000000000a1', 'sales', '', '82b00000-0000-0000-0000-000000000040'),
  ('82b00000-0000-0000-0000-0000000000a1', 'sales', 'Drinks', '82b00000-0000-0000-0000-000000000041'),
  ('82b00000-0000-0000-0000-0000000000a1', 'discounts', '', '82b00000-0000-0000-0000-000000000042'),
  ('82b00000-0000-0000-0000-0000000000a1', 'refunds', '', '82b00000-0000-0000-0000-000000000043'),
  ('82b00000-0000-0000-0000-0000000000a1', 'sales_tax_payable', '', '82b00000-0000-0000-0000-000000000021'),
  ('82b00000-0000-0000-0000-0000000000a1', 'tips_payable', '', '82b00000-0000-0000-0000-000000000022'),
  ('82b00000-0000-0000-0000-0000000000a1', 'gift_card_liability', '', '82b00000-0000-0000-0000-000000000023'),
  ('82b00000-0000-0000-0000-0000000000a1', 'card_receivable', '', '82b00000-0000-0000-0000-000000000011'),
  ('82b00000-0000-0000-0000-0000000000a1', 'cash_receivable', '', '82b00000-0000-0000-0000-000000000012'),
  ('82b00000-0000-0000-0000-0000000000a1', 'delivery_receivable', '', '82b00000-0000-0000-0000-000000000013'),
  ('82b00000-0000-0000-0000-0000000000a1', 'card_fees', '', '82b00000-0000-0000-0000-000000000061'),
  ('82b00000-0000-0000-0000-0000000000a1', 'cash_over_short', '', '82b00000-0000-0000-0000-000000000062');

CREATE FUNCTION pg_temp.sale(d date, ext text, nm text, amt numeric, typ text DEFAULT 'sale', adj text DEFAULT NULL, cat uuid DEFAULT NULL, poscat text DEFAULT NULL, src text DEFAULT 'toast', parent uuid DEFAULT NULL)
RETURNS uuid LANGUAGE sql AS $$
  INSERT INTO unified_sales (restaurant_id, pos_system, external_order_id, external_item_id, item_name, quantity, unit_price, total_price, sale_date, item_type, adjustment_type, category_id, is_categorized, pos_category, parent_sale_id)
  VALUES ('82b00000-0000-0000-0000-0000000000a1', src, 'o-' || d, ext, nm, 1, amt, amt, d, typ, adj, cat, cat IS NOT NULL, poscat, parent) RETURNING id $$;
CREATE FUNCTION pg_temp.pay(d date, guid text, typ text, amt numeric, tip numeric DEFAULT 0, st text DEFAULT 'CAPTURED')
RETURNS void LANGUAGE sql AS $$
  INSERT INTO toast_payments (restaurant_id, toast_payment_guid, toast_order_guid, payment_type, amount, tip_amount, payment_date, payment_status, raw_json)
  VALUES ('82b00000-0000-0000-0000-0000000000a1', guid, 'o-' || d, typ, amt, tip, d, st, '{}') $$;
CREATE FUNCTION pg_temp.post(d date) RETURNS text LANGUAGE sql AS $$
  SELECT string_agg(status, ',') FROM post_pos_sales_days('82b00000-0000-0000-0000-0000000000a1', d, d) $$;
CREATE FUNCTION pg_temp.active(d date) RETURNS SETOF journal_entries LANGUAGE sql AS $$
  SELECT * FROM journal_entries WHERE restaurant_id = '82b00000-0000-0000-0000-0000000000a1' AND reference_type = 'pos_sales_day'
    AND reference_key LIKE d || ':%' AND reversed_by_entry_id IS NULL AND reverses_entry_id IS NULL $$;
CREATE FUNCTION pg_temp.st(d date) RETURNS text LANGUAGE sql AS $$
  SELECT status FROM pos_sales_days WHERE restaurant_id = '82b00000-0000-0000-0000-0000000000a1' AND sale_date = d $$;
-- The debit and the credit of one account in the active entry of a day.
CREATE FUNCTION pg_temp.dr(d date, a text) RETURNS numeric LANGUAGE sql AS $$
  SELECT COALESCE(sum(l.debit_amount), 0) FROM pg_temp.active(d) e JOIN journal_entry_lines l ON l.journal_entry_id = e.id
  WHERE l.account_id = ('82b00000-0000-0000-0000-0000000000' || a)::uuid $$;
CREATE FUNCTION pg_temp.cr(d date, a text) RETURNS numeric LANGUAGE sql AS $$
  SELECT COALESCE(sum(l.credit_amount), 0) FROM pg_temp.active(d) e JOIN journal_entry_lines l ON l.journal_entry_id = e.id
  WHERE l.account_id = ('82b00000-0000-0000-0000-0000000000' || a)::uuid $$;
CREATE FUNCTION pg_temp.age() RETURNS void LANGUAGE sql AS $$
  UPDATE pos_sales_day_changes SET created_at = now() - interval '1 hour' WHERE restaurant_id = '82b00000-0000-0000-0000-0000000000a1' $$;
CREATE FUNCTION pg_temp.marks(d date) RETURNS int LANGUAGE sql AS $$
  SELECT count(*)::int FROM pos_sales_day_changes WHERE restaurant_id = '82b00000-0000-0000-0000-0000000000a1' AND sale_date = d $$;

INSERT INTO connected_banks (id, restaurant_id, stripe_financial_account_id, institution_name, status, data_current_through) VALUES
  ('82b00000-0000-0000-0000-0000000000c1', '82b00000-0000-0000-0000-0000000000a1', 'fa_sales_11', 'Test Bank', 'connected', now());
INSERT INTO deposit_match_rules (id, restaurant_id, pos_source, rail, connected_bank_id, settlement, lag_days_min, lag_days_max, fee_pct_min, fee_pct_max, source_config) VALUES
  ('82b00000-0000-0000-0000-0000000000d1', '82b00000-0000-0000-0000-0000000000a1', 'toast', 'card', '82b00000-0000-0000-0000-0000000000c1', 'net', 1, 3, 1, 4, '{"card_payment_type":"CREDIT"}');
CREATE FUNCTION pg_temp.dep(n text, d timestamptz, amt numeric, cat uuid DEFAULT NULL) RETURNS void LANGUAGE sql AS $$
  INSERT INTO bank_transactions (id, restaurant_id, connected_bank_id, stripe_transaction_id, transaction_date, description, amount, category_id, is_categorized)
  VALUES (('82b00000-0000-0000-0000-0000000000' || n)::uuid, '82b00000-0000-0000-0000-0000000000a1', '82b00000-0000-0000-0000-0000000000c1', 'txn11_' || n, d, 'TOAST DEP', amt, cat, cat IS NOT NULL) $$;
CREATE FUNCTION pg_temp.bal(a text) RETURNS numeric LANGUAGE sql AS $$
  SELECT COALESCE(sum(l.debit_amount - l.credit_amount), 0) FROM journal_entry_lines l WHERE l.account_id = ('82b00000-0000-0000-0000-0000000000' || a)::uuid $$;
SELECT set_config('request.jwt.claims', '{"sub":"82b00000-0000-0000-0000-000000000001","role":"authenticated"}', true);

SELECT save_sales_posting_settings('82b00000-0000-0000-0000-0000000000a1', '2026-03-01', 0);
CREATE FUNCTION pg_temp.status(d date, src text) RETURNS text LANGUAGE sql AS $$
  SELECT status FROM pos_sales_days WHERE restaurant_id = '82b00000-0000-0000-0000-0000000000a1' AND sale_date = d AND pos_source = src $$;

-- F1. Two registers send the same sales
INSERT INTO pos_tender_kinds (restaurant_id, pos_source, tender_name, kind) VALUES ('82b00000-0000-0000-0000-0000000000a1', 'shift4', '', 'card'), ('82b00000-0000-0000-0000-0000000000a1', 'manual', '', 'cash');
SELECT pg_temp.sale('2026-05-04', 'k1', 'Pretzel', 200);
SELECT pg_temp.pay('2026-05-04', 'pk1', 'CREDIT', 200);
SELECT pg_temp.sale('2026-05-04', 'k2', 'Card sale', 200, src => 'shift4');
SELECT is(pg_temp.post('2026-05-04'), 'waiting_source,waiting_source', 'two sources on one day wait for the owner');
SELECT is((SELECT count(*)::int FROM pg_temp.active('2026-05-04')), 0, 'nothing posts');
SELECT is((SELECT string_agg(pos_source || ':' || shared_days || ':' || COALESCE(is_on::text, '-'), ',' ORDER BY pos_source) FROM get_sales_posting_sources('82b00000-0000-0000-0000-0000000000a1')), 'shift4:1:-,toast:1:-', 'the owner sees the sources and the days that they share');
SELECT save_sales_posting_source('82b00000-0000-0000-0000-0000000000a1', 'toast', true);
SELECT save_sales_posting_source('82b00000-0000-0000-0000-0000000000a1', 'shift4', false);
SELECT pg_temp.post('2026-05-04');
SELECT is(pg_temp.status('2026-05-04', 'toast') || ',' || pg_temp.status('2026-05-04', 'shift4'), 'posted,not_selected', 'only the source that the owner selected posts');
SELECT is(pg_temp.cr('2026-05-04', '40'), 200.00, 'the sales count one time');
SELECT pg_temp.sale('2026-05-04', 'k3', 'Catering', 50, src => 'manual');
SELECT pg_temp.post('2026-05-04');
SELECT is(pg_temp.status('2026-05-04', 'manual'), 'waiting_source', 'a new source also waits for the owner');
SELECT save_sales_posting_source('82b00000-0000-0000-0000-0000000000a1', 'toast', false);
SELECT save_sales_posting_source('82b00000-0000-0000-0000-0000000000a1', 'shift4', true);
SELECT pg_temp.post('2026-05-04');
SELECT is((SELECT string_agg(reference_key, ',') FROM pg_temp.active('2026-05-04')), '2026-05-04:shift4', 'a new choice reverses one entry and posts the other');
SELECT save_sales_posting_source('82b00000-0000-0000-0000-0000000000a1', 'toast', true);
SELECT save_sales_posting_source('82b00000-0000-0000-0000-0000000000a1', 'shift4', false);
SELECT set_config('request.jwt.claims', '{"sub":"82b00000-0000-0000-0000-000000000003","role":"authenticated"}', true);
SELECT throws_ok($$SELECT save_sales_posting_source('82b00000-0000-0000-0000-0000000000a1', 'toast', false)$$, '42501', NULL, 'a staff member cannot select a source');
SELECT throws_ok($$SELECT * FROM get_sales_posting_sources('82b00000-0000-0000-0000-0000000000a1')$$, '42501', NULL, 'a staff member cannot read the sources');
SELECT throws_ok($$SELECT * FROM get_card_deposits_to_check('82b00000-0000-0000-0000-0000000000a1')$$, '42501', NULL, 'a staff member cannot read the deposits');
SELECT set_config('request.jwt.claims', '{"sub":"82b00000-0000-0000-0000-000000000001","role":"authenticated"}', true);

-- F2. A refund with no date, long after the deposit posted
SELECT pg_temp.sale('2026-03-30', 'l1', 'Pretzel', 200);
SELECT pg_temp.pay('2026-03-30', 'pl1', 'CREDIT', 200);
SELECT pg_temp.dep('e1', '2026-03-31 12:00+00', 194);
SELECT pg_temp.post('2026-03-30');
SELECT refresh_deposit_matches('82b00000-0000-0000-0000-0000000000a1', '2026-03-30', '2026-03-30');
SELECT set_config('request.jwt.claims', '', true);
SELECT post_due_card_deposits();
SELECT refresh_due_deposit_matches();
SELECT pg_temp.sale('2026-03-30', 'pl1_refund', 'Refund - CREDIT', -1, 'refund');
SELECT pg_temp.age();
SELECT post_due_pos_sales_days();
SELECT refresh_due_deposit_matches();
SELECT post_due_card_deposits();
SELECT is((SELECT sum(l.debit_amount - l.credit_amount) FROM journal_entry_lines l JOIN journal_entries e ON e.id = l.journal_entry_id
  WHERE l.account_id = '82b00000-0000-0000-0000-000000000011' AND e.entry_date BETWEEN '2026-03-30' AND '2026-03-31'), 0.00, 'the match reads the day again, and the money to collect is clear');
SELECT is((SELECT count(*)::int FROM deposit_match_due WHERE restaurant_id = '82b00000-0000-0000-0000-0000000000a1'), 0, 'the queue of the match is empty');

-- F3. A deposit for days before and after the start date
SELECT pg_temp.pay('2026-02-28', 'pm1', 'CREDIT', 100);
SELECT pg_temp.pay('2026-03-01', 'pm2', 'CREDIT', 100);
SELECT pg_temp.dep('e2', '2026-03-03 12:00+00', 194);
SELECT refresh_deposit_matches('82b00000-0000-0000-0000-0000000000a1', '2026-02-28', '2026-03-01');
SELECT post_due_card_deposits();
SELECT set_config('request.jwt.claims', '{"sub":"82b00000-0000-0000-0000-000000000001","role":"authenticated"}', true);
SELECT results_eq($$SELECT reason, amount, before_start_amount FROM get_card_deposits_to_check('82b00000-0000-0000-0000-0000000000a1') WHERE bank_transaction_id = '82b00000-0000-0000-0000-0000000000e2'$$,
  $$VALUES ('crosses_start', 194.00, 97.00)$$, 'the owner sees a deposit that crosses the start date, with the part before it');

-- F4. Two deposits for one day, and the month of the first one is closed
SELECT set_config('request.jwt.claims', '', true);
SELECT pg_temp.dep('e3', '2026-04-30 12:00+00', 48);
SELECT pg_temp.dep('e4', '2026-05-01 12:00+00', 49);
INSERT INTO deposit_match_items (id, restaurant_id, rule_id, business_date, expected_amount, received_amount, fee_amount, status) VALUES
  ('82b00000-0000-0000-0000-0000000000f1', '82b00000-0000-0000-0000-0000000000a1', '82b00000-0000-0000-0000-0000000000d1', '2026-04-29', 100, 97, 3, 'matched_net');
INSERT INTO deposit_match_links (restaurant_id, item_id, bank_transaction_id, allocated_amount, method, state) VALUES
  ('82b00000-0000-0000-0000-0000000000a1', '82b00000-0000-0000-0000-0000000000f1', '82b00000-0000-0000-0000-0000000000e3', 48, 'manual', 'confirmed'),
  ('82b00000-0000-0000-0000-0000000000a1', '82b00000-0000-0000-0000-0000000000f1', '82b00000-0000-0000-0000-0000000000e4', 49, 'manual', 'confirmed');
-- A posted deposit reads the register rows of its day.
SELECT pg_temp.pay('2026-04-29', 'pf1', 'CREDIT', 100);
SELECT is(post_due_card_deposits(), 2, 'both deposits post');
SELECT is((SELECT sum((fees->>'82b00000-0000-0000-0000-0000000000f1')::numeric) FROM card_deposit_postings WHERE fees ? '82b00000-0000-0000-0000-0000000000f1'), 3.00, 'they share the fee');
INSERT INTO fiscal_periods (restaurant_id, period_start, period_end, is_closed, closed_at) VALUES ('82b00000-0000-0000-0000-0000000000a1', '2026-04-01', '2026-04-30', true, now());
SELECT pg_temp.pay('2026-04-29', 'pf1b', 'CREDIT', 1);
UPDATE deposit_match_items SET fee_amount = 4, expected_amount = 101 WHERE id = '82b00000-0000-0000-0000-0000000000f1';
SELECT is(post_due_card_deposits(), 1, 'the open deposit posts again');
SELECT is((SELECT (fees->>'82b00000-0000-0000-0000-0000000000f1')::numeric FROM card_deposit_postings WHERE bank_transaction_id = '82b00000-0000-0000-0000-0000000000e4'),
  4 - round(3 * 48 / 97.0, 2), 'the last open deposit takes the fee that did not post');
SELECT is((SELECT sum((fees->>'82b00000-0000-0000-0000-0000000000f1')::numeric) FROM card_deposit_postings WHERE fees ? '82b00000-0000-0000-0000-0000000000f1'), 4.00, 'no part of the fee is lost');

-- F7. The brand of the fee and of the difference
INSERT INTO ledger_segments (id, restaurant_id, name) VALUES ('82b00000-0000-0000-0000-00000000005e', '82b00000-0000-0000-0000-0000000000a1', 'Test Brand');
UPDATE chart_of_accounts SET default_segment_id = '82b00000-0000-0000-0000-00000000005e' WHERE id IN ('82b00000-0000-0000-0000-000000000061', '82b00000-0000-0000-0000-000000000062');
SELECT is((SELECT segment_id FROM jsonb_to_recordset(card_deposit_lines('82b00000-0000-0000-0000-0000000000e4')->'lines') AS x(account_id uuid, segment_id uuid) WHERE account_id = '82b00000-0000-0000-0000-000000000061'), '82b00000-0000-0000-0000-00000000005e'::uuid, 'the fee line has the brand of its account');
SELECT pg_temp.sale('2026-05-05', 'n1', 'Pretzel', 10);
SELECT pg_temp.pay('2026-05-05', 'pn1', 'CREDIT', 9);
SELECT is((SELECT segment_id FROM jsonb_to_recordset(build_pos_sales_day_lines('82b00000-0000-0000-0000-0000000000a1', '2026-05-05', 'toast')->'lines') AS x(kind text, segment_id uuid) WHERE kind = 'difference'), '82b00000-0000-0000-0000-00000000005e'::uuid, 'the difference line has the brand of its account');

-- N1. A payment that did not go through
SELECT pg_temp.pay('2026-05-06', 'px' || s, 'CREDIT', 10, 2, s) FROM unnest(ARRAY['ERROR', 'CANCELLED', 'OPEN', 'AUTHORIZED', 'PROCESSING_VOID', 'DENIED', 'VOIDED']) s;
SELECT pg_temp.pay('2026-05-06', 'pgood', 'CREDIT', 30, 3);
SELECT pg_temp.pay('2026-05-06', 'pcash', 'CASH', 7, 0, NULL);
SELECT is((SELECT sum(amount) FROM pos_sales_day_tenders('82b00000-0000-0000-0000-0000000000a1', '2026-05-06', 'toast')), 40.00, 'only a payment that went through is money to collect');
SELECT sync_toast_to_unified_sales('82b00000-0000-0000-0000-0000000000a1', '2026-05-06', '2026-05-06');
SELECT is((SELECT sum(total_price) FROM unified_sales WHERE restaurant_id = '82b00000-0000-0000-0000-0000000000a1' AND sale_date = '2026-05-06' AND item_type = 'tip'), 3.00, 'the tip of a failed payment is not owed');

-- A Toast refund counts on its own business day
INSERT INTO toast_payments (restaurant_id, toast_payment_guid, toast_order_guid, payment_type, amount, tip_amount, payment_date, payment_status, raw_json) VALUES
  ('82b00000-0000-0000-0000-0000000000a1', 'q1', 'oq1', 'CREDIT', 100, 5, '2026-05-11', 'CAPTURED', '{"refundStatus":"PARTIAL","refund":{"refundAmount":10,"tipRefundAmount":2,"refundBusinessDate":20260520}}'),
  ('82b00000-0000-0000-0000-0000000000a1', 'q2', 'oq2', 'CREDIT', 60, 0, '2026-03-05', 'CAPTURED', '{"refundStatus":"PARTIAL","refund":{"refundAmount":6,"refundBusinessDate":20260520}}'),
  ('82b00000-0000-0000-0000-0000000000a1', 'q3', 'oq3', 'CREDIT', 50, 0, '2026-05-12', 'CAPTURED', '{"refundStatus":"PARTIAL","refund":{"refundAmount":5,"refundBusinessDate":20261399}}'),
  ('82b00000-0000-0000-0000-0000000000a1', 'q4', 'oq4', 'CREDIT', 40, 0, '2026-05-12', 'CAPTURED', '{"refundStatus":"PARTIAL","refund":{"refundAmount":4}}');
SELECT sync_toast_to_unified_sales('82b00000-0000-0000-0000-0000000000a1', '2026-05-10', '2026-05-21');
SELECT is((SELECT string_agg(external_item_id || ' ' || sale_date || ' ' || total_price, ', ' ORDER BY external_item_id) FROM unified_sales WHERE restaurant_id = '82b00000-0000-0000-0000-0000000000a1' AND external_item_id ~ '^q'  AND external_item_id ~ 'refund'),
  'q1_refund 2026-05-20 -10, q1_tip_refund 2026-05-20 -2, q2_refund 2026-05-20 -6, q3_refund 2026-05-12 -5, q4_refund 2026-05-12 -4', 'a refund is on its own day, also for a payment of an older month. With no correct date it is on the day of the payment');
SELECT results_eq($$SELECT business_date, expected_amount FROM deposit_match_source_toast('82b00000-0000-0000-0000-0000000000a1', '2026-05-11', '2026-05-20', '{"card_payment_type":"CREDIT"}') ORDER BY 1$$,
  $$VALUES ('2026-05-11'::date, 105.00), ('2026-05-12'::date, 81.00), ('2026-05-20'::date, -18.00)$$, 'the expected deposit takes the refund on the same day');
SELECT is((SELECT sum(amount) FROM pos_sales_day_tenders('82b00000-0000-0000-0000-0000000000a1', '2026-05-20', 'toast')), -18.00, 'the daily entry uses the same amounts');

-- F6. A preview token, and only the owner
SELECT set_config('request.jwt.claims', '{"sub":"82b00000-0000-0000-0000-000000000001","role":"authenticated"}', true);
UPDATE unified_sales SET total_price = -0.10 WHERE restaurant_id = '82b00000-0000-0000-0000-0000000000a1' AND external_item_id = 'q1_refund';
SELECT throws_ok($$SELECT repair_pos_import('82b00000-0000-0000-0000-0000000000a1', true, '2026-05-01')$$, 'LG043', NULL, 'a repair with no preview is refused');
CREATE TEMP TABLE token AS SELECT repair_pos_import('82b00000-0000-0000-0000-0000000000a1', false, '2026-05-01')->>'preview_token' AS t;
UPDATE unified_sales SET total_price = -0.20 WHERE restaurant_id = '82b00000-0000-0000-0000-0000000000a1' AND external_item_id = 'q1_refund';
SELECT throws_ok($$SELECT repair_pos_import('82b00000-0000-0000-0000-0000000000a1', true, '2026-05-01', (SELECT t FROM token))$$, 'LG043', NULL, 'a repair after a change of the data is refused');
SELECT is((SELECT total_price FROM unified_sales WHERE restaurant_id = '82b00000-0000-0000-0000-0000000000a1' AND external_item_id = 'q1_refund'), -0.20, 'the refused repair changes nothing');
SELECT is(repair_pos_import('82b00000-0000-0000-0000-0000000000a1', true, '2026-05-01', repair_pos_import('82b00000-0000-0000-0000-0000000000a1', false, '2026-05-01')->>'preview_token')->>'changed', 'true', 'the token of the last preview makes the change');
SELECT throws_ok($$SELECT retire_gift_card_redemption_account('82b00000-0000-0000-0000-0000000000a1', true)$$, 'LG043', NULL, 'the gift card account also needs a preview');
SELECT is(retire_gift_card_redemption_account('82b00000-0000-0000-0000-0000000000a1', true, retire_gift_card_redemption_account('82b00000-0000-0000-0000-0000000000a1')->>'preview_token')->>'changed', 'true', 'its token makes the change');
UPDATE user_restaurants SET role = 'manager' WHERE user_id = '82b00000-0000-0000-0000-000000000003' AND restaurant_id = '82b00000-0000-0000-0000-0000000000a1';
SELECT set_config('request.jwt.claims', '{"sub":"82b00000-0000-0000-0000-000000000003","role":"authenticated"}', true);
SELECT throws_ok($$SELECT repair_pos_import('82b00000-0000-0000-0000-0000000000a1')$$, '42501', NULL, 'a manager cannot use the repair');

-- N2. The list says when more deposits exist
SELECT set_config('request.jwt.claims', '{"sub":"82b00000-0000-0000-0000-000000000001","role":"authenticated"}', true);
INSERT INTO bank_transactions (restaurant_id, connected_bank_id, stripe_transaction_id, transaction_date, description, amount, category_id, is_categorized)
SELECT '82b00000-0000-0000-0000-0000000000a1', '82b00000-0000-0000-0000-0000000000c1', 'txn11_n' || n, '2026-05-15 12:00+00', 'OTHER', n, '82b00000-0000-0000-0000-000000000040', true FROM generate_series(1, 95) n;
SELECT is((SELECT count(*) || ':' || max(total_count) FROM get_deposits_categorized_as_sales('82b00000-0000-0000-0000-0000000000a1')), '90:95', 'the list gives the full count');

SELECT * FROM finish();
ROLLBACK;
