-- Tests for card deposits against the money to collect. Invented data only.
-- Criteria: docs/accounting/packages/02-sales.md
BEGIN;
SELECT plan(45);
SET LOCAL role TO postgres;

INSERT INTO auth.users (id, email) VALUES
  ('82400000-0000-0000-0000-000000000001', 'sales4-owner@example.com'),
  ('82400000-0000-0000-0000-000000000002', 'sales4-outsider@example.com'),
  ('82400000-0000-0000-0000-000000000003', 'sales4-staff@example.com');
INSERT INTO restaurants (id, name, timezone) VALUES
  ('82400000-0000-0000-0000-0000000000a1', 'Sales Test A4', 'America/Chicago'),
  ('82400000-0000-0000-0000-0000000000b1', 'Sales Test B4', 'America/Chicago');
INSERT INTO user_restaurants (user_id, restaurant_id, role) VALUES
  ('82400000-0000-0000-0000-000000000001', '82400000-0000-0000-0000-0000000000a1', 'owner'), ('82400000-0000-0000-0000-000000000002', '82400000-0000-0000-0000-0000000000b1', 'owner'), ('82400000-0000-0000-0000-000000000003', '82400000-0000-0000-0000-0000000000a1', 'staff')
ON CONFLICT (user_id, restaurant_id) DO UPDATE SET role = EXCLUDED.role;
DELETE FROM chart_of_accounts WHERE restaurant_id IN ('82400000-0000-0000-0000-0000000000a1', '82400000-0000-0000-0000-0000000000b1');
-- The account codes are not the usual codes. The code must not read them.
INSERT INTO chart_of_accounts (id, restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance) VALUES
  ('82400000-0000-0000-0000-000000000010', '82400000-0000-0000-0000-0000000000a1', '1000', 'Test Bank Cash', 'asset', 'cash', 'debit'),
  ('82400000-0000-0000-0000-000000000011', '82400000-0000-0000-0000-0000000000a1', 'A11', 'Card Payments Receivable', 'asset', 'accounts_receivable', 'debit'),
  ('82400000-0000-0000-0000-000000000012', '82400000-0000-0000-0000-0000000000a1', 'A12', 'Undeposited Funds', 'asset', 'cash', 'debit'),
  ('82400000-0000-0000-0000-000000000013', '82400000-0000-0000-0000-0000000000a1', 'A13', 'Delivery Partner Receivable', 'asset', 'accounts_receivable', 'debit'),
  ('82400000-0000-0000-0000-000000000021', '82400000-0000-0000-0000-0000000000a1', 'L21', 'Sales Tax Payable', 'liability', 'other_liabilities', 'credit'),
  ('82400000-0000-0000-0000-000000000022', '82400000-0000-0000-0000-0000000000a1', 'L22', 'Tips Payable', 'liability', 'payroll_liabilities', 'credit'),
  ('82400000-0000-0000-0000-000000000023', '82400000-0000-0000-0000-0000000000a1', 'L23', 'Gift Card Liability', 'liability', 'deferred_revenue', 'credit'),
  ('82400000-0000-0000-0000-000000000040', '82400000-0000-0000-0000-0000000000a1', 'R40', 'Food Sales', 'revenue', 'food_sales', 'credit'),
  ('82400000-0000-0000-0000-000000000041', '82400000-0000-0000-0000-0000000000a1', 'R41', 'Beverage Sales', 'revenue', 'beverage_sales', 'credit'),
  ('82400000-0000-0000-0000-000000000042', '82400000-0000-0000-0000-0000000000a1', 'R42', 'Discounts Given', 'revenue', 'other_income', 'debit'),
  ('82400000-0000-0000-0000-000000000043', '82400000-0000-0000-0000-0000000000a1', 'R43', 'Refunds & Returns', 'revenue', 'other_income', 'debit'),
  ('82400000-0000-0000-0000-000000000044', '82400000-0000-0000-0000-0000000000a1', 'R44', 'Gift Card Redemptions', 'revenue', 'other_income', 'credit'),
  ('82400000-0000-0000-0000-000000000061', '82400000-0000-0000-0000-0000000000a1', 'E61', 'Credit Card Fees', 'expense', 'other_expenses', 'debit'),
  ('82400000-0000-0000-0000-000000000062', '82400000-0000-0000-0000-0000000000a1', 'E62', 'Cash Over / Short', 'expense', 'other_expenses', 'debit');
INSERT INTO ledger_account_roles (restaurant_id, role, qualifier, account_id) VALUES
  ('82400000-0000-0000-0000-0000000000a1', 'sales', '', '82400000-0000-0000-0000-000000000040'),
  ('82400000-0000-0000-0000-0000000000a1', 'sales', 'Drinks', '82400000-0000-0000-0000-000000000041'),
  ('82400000-0000-0000-0000-0000000000a1', 'discounts', '', '82400000-0000-0000-0000-000000000042'),
  ('82400000-0000-0000-0000-0000000000a1', 'refunds', '', '82400000-0000-0000-0000-000000000043'),
  ('82400000-0000-0000-0000-0000000000a1', 'sales_tax_payable', '', '82400000-0000-0000-0000-000000000021'),
  ('82400000-0000-0000-0000-0000000000a1', 'tips_payable', '', '82400000-0000-0000-0000-000000000022'),
  ('82400000-0000-0000-0000-0000000000a1', 'gift_card_liability', '', '82400000-0000-0000-0000-000000000023'),
  ('82400000-0000-0000-0000-0000000000a1', 'card_receivable', '', '82400000-0000-0000-0000-000000000011'),
  ('82400000-0000-0000-0000-0000000000a1', 'cash_receivable', '', '82400000-0000-0000-0000-000000000012'),
  ('82400000-0000-0000-0000-0000000000a1', 'delivery_receivable', '', '82400000-0000-0000-0000-000000000013'),
  ('82400000-0000-0000-0000-0000000000a1', 'card_fees', '', '82400000-0000-0000-0000-000000000061'),
  ('82400000-0000-0000-0000-0000000000a1', 'cash_over_short', '', '82400000-0000-0000-0000-000000000062');

CREATE FUNCTION pg_temp.sale(d date, ext text, nm text, amt numeric, typ text DEFAULT 'sale', adj text DEFAULT NULL, cat uuid DEFAULT NULL, poscat text DEFAULT NULL, src text DEFAULT 'toast', parent uuid DEFAULT NULL)
RETURNS uuid LANGUAGE sql AS $$
  INSERT INTO unified_sales (restaurant_id, pos_system, external_order_id, external_item_id, item_name, quantity, unit_price, total_price, sale_date, item_type, adjustment_type, category_id, is_categorized, pos_category, parent_sale_id)
  VALUES ('82400000-0000-0000-0000-0000000000a1', src, 'o-' || d, ext, nm, 1, amt, amt, d, typ, adj, cat, cat IS NOT NULL, poscat, parent) RETURNING id $$;
CREATE FUNCTION pg_temp.pay(d date, guid text, typ text, amt numeric, tip numeric DEFAULT 0, st text DEFAULT 'CAPTURED')
RETURNS void LANGUAGE sql AS $$
  INSERT INTO toast_payments (restaurant_id, toast_payment_guid, toast_order_guid, payment_type, amount, tip_amount, payment_date, payment_status, raw_json)
  VALUES ('82400000-0000-0000-0000-0000000000a1', guid, 'o-' || d, typ, amt, tip, d, st, '{}') $$;
CREATE FUNCTION pg_temp.post(d date) RETURNS text LANGUAGE sql AS $$
  SELECT string_agg(status, ',') FROM post_pos_sales_days('82400000-0000-0000-0000-0000000000a1', d, d) $$;
CREATE FUNCTION pg_temp.active(d date) RETURNS SETOF journal_entries LANGUAGE sql AS $$
  SELECT * FROM journal_entries WHERE restaurant_id = '82400000-0000-0000-0000-0000000000a1' AND reference_type = 'pos_sales_day'
    AND reference_key LIKE d || ':%' AND reversed_by_entry_id IS NULL AND reverses_entry_id IS NULL $$;
CREATE FUNCTION pg_temp.st(d date) RETURNS text LANGUAGE sql AS $$
  SELECT status FROM pos_sales_days WHERE restaurant_id = '82400000-0000-0000-0000-0000000000a1' AND sale_date = d $$;
-- The debit and the credit of one account in the active entry of a day.
CREATE FUNCTION pg_temp.dr(d date, a text) RETURNS numeric LANGUAGE sql AS $$
  SELECT COALESCE(sum(l.debit_amount), 0) FROM pg_temp.active(d) e JOIN journal_entry_lines l ON l.journal_entry_id = e.id
  WHERE l.account_id = ('82400000-0000-0000-0000-0000000000' || a)::uuid $$;
CREATE FUNCTION pg_temp.cr(d date, a text) RETURNS numeric LANGUAGE sql AS $$
  SELECT COALESCE(sum(l.credit_amount), 0) FROM pg_temp.active(d) e JOIN journal_entry_lines l ON l.journal_entry_id = e.id
  WHERE l.account_id = ('82400000-0000-0000-0000-0000000000' || a)::uuid $$;
CREATE FUNCTION pg_temp.age() RETURNS void LANGUAGE sql AS $$
  UPDATE pos_sales_day_changes SET created_at = now() - interval '1 hour' WHERE restaurant_id = '82400000-0000-0000-0000-0000000000a1' $$;
CREATE FUNCTION pg_temp.marks(d date) RETURNS int LANGUAGE sql AS $$
  SELECT count(*)::int FROM pos_sales_day_changes WHERE restaurant_id = '82400000-0000-0000-0000-0000000000a1' AND sale_date = d $$;

INSERT INTO connected_banks (id, restaurant_id, stripe_financial_account_id, institution_name, status, data_current_through) VALUES
  ('82400000-0000-0000-0000-0000000000c1', '82400000-0000-0000-0000-0000000000a1', 'fa_sales_4', 'Test Bank', 'connected', now());
INSERT INTO deposit_match_rules (id, restaurant_id, pos_source, rail, connected_bank_id, settlement, lag_days_min, lag_days_max, fee_pct_min, fee_pct_max, source_config) VALUES
  ('82400000-0000-0000-0000-0000000000d1', '82400000-0000-0000-0000-0000000000a1', 'toast', 'card', '82400000-0000-0000-0000-0000000000c1', 'net', 1, 3, 1, 4, '{"card_payment_type":"CREDIT"}');
CREATE FUNCTION pg_temp.dep(n text, d timestamptz, amt numeric, cat uuid DEFAULT NULL) RETURNS void LANGUAGE sql AS $$
  INSERT INTO bank_transactions (id, restaurant_id, connected_bank_id, stripe_transaction_id, transaction_date, description, amount, category_id, is_categorized)
  VALUES (('82400000-0000-0000-0000-0000000000' || n)::uuid, '82400000-0000-0000-0000-0000000000a1', '82400000-0000-0000-0000-0000000000c1', 'txn4_' || n, d, 'TOAST DEP', amt, cat, cat IS NOT NULL) $$;
CREATE FUNCTION pg_temp.bal(a text) RETURNS numeric LANGUAGE sql AS $$
  SELECT COALESCE(sum(l.debit_amount - l.credit_amount), 0) FROM journal_entry_lines l WHERE l.account_id = ('82400000-0000-0000-0000-0000000000' || a)::uuid $$;
SELECT set_config('request.jwt.claims', '{"sub":"82400000-0000-0000-0000-000000000001","role":"authenticated"}', true);

-- Monday 2026-03-09: 200 of sales, all on cards. The deposit is 194.00.
SELECT save_sales_posting_settings('82400000-0000-0000-0000-0000000000a1', '2026-03-09', 5);
SELECT pg_temp.sale('2026-03-09', 'a1', 'Pretzel', 200);
SELECT pg_temp.pay('2026-03-09', 'pa1', 'CREDIT', 200);
SELECT pg_temp.dep('e1', '2026-03-10 12:00+00', 194);
SELECT is(pg_temp.post('2026-03-09'), 'posted', 'the sales day posts');
SELECT is(pg_temp.bal('11'), 200.00, 'the card money to collect is 200');
SELECT refresh_deposit_matches('82400000-0000-0000-0000-0000000000a1', '2026-03-09', '2026-03-09');
SELECT is((SELECT status FROM post_card_deposits('82400000-0000-0000-0000-0000000000a1', ARRAY['82400000-0000-0000-0000-0000000000e1']::uuid[])), 'posted', 'the deposit posts');
SELECT is(pg_temp.bal('11'), 0.00, 'the deposit and its fee clear the money to collect');
SELECT is(pg_temp.bal('61'), 6.00, 'the fee is in the fee account');
SELECT is(pg_temp.bal('10'), 194.00, 'the bank has the deposit');
SELECT is((SELECT count(*)::int FROM journal_entry_lines l JOIN journal_entries e ON e.id = l.journal_entry_id JOIN chart_of_accounts a ON a.id = l.account_id WHERE e.reference_type = 'bank_transaction' AND e.restaurant_id = '82400000-0000-0000-0000-0000000000a1' AND a.account_type = 'revenue'), 0, 'the deposit is not revenue');
SELECT is((SELECT status FROM post_card_deposits('82400000-0000-0000-0000-0000000000a1', ARRAY['82400000-0000-0000-0000-0000000000e1']::uuid[])), 'posted', 'a retry has the same result');
SELECT is((SELECT count(*)::int FROM journal_entries WHERE restaurant_id = '82400000-0000-0000-0000-0000000000a1' AND reference_type = 'bank_transaction'), 1, 'a retry adds no entry');

-- One deposit for two days
SELECT pg_temp.sale('2026-03-13', 'b1', 'Pretzel', 100);
SELECT pg_temp.pay('2026-03-13', 'pb1', 'CREDIT', 100);
SELECT pg_temp.sale('2026-03-14', 'b2', 'Pretzel', 300);
SELECT pg_temp.pay('2026-03-14', 'pb2', 'CREDIT', 300);
SELECT pg_temp.dep('e2', '2026-03-16 12:00+00', 391.11);
SELECT post_pos_sales_days('82400000-0000-0000-0000-0000000000a1', '2026-03-13', '2026-03-14');
SELECT refresh_deposit_matches('82400000-0000-0000-0000-0000000000a1', '2026-03-13', '2026-03-14');
SELECT is((SELECT status FROM post_card_deposits('82400000-0000-0000-0000-0000000000a1', ARRAY['82400000-0000-0000-0000-0000000000e2']::uuid[])), 'posted', 'a deposit for two days posts');
SELECT is(pg_temp.bal('11'), 0.00, 'the two days are clear to the cent');
SELECT is(pg_temp.bal('61'), 14.89, 'the fee is the difference');

-- Deposits that a person put in a sales account
SELECT pg_temp.dep('e3', '2026-03-20 12:00+00', 50, '82400000-0000-0000-0000-000000000040');
SELECT pg_temp.dep('e4', '2026-03-05 12:00+00', 60, '82400000-0000-0000-0000-000000000040');
SELECT pg_temp.dep('e5', '2026-03-21 12:00+00', -70, '82400000-0000-0000-0000-000000000040');
SELECT is((SELECT count(*)::int FROM get_deposits_categorized_as_sales('82400000-0000-0000-0000-0000000000a1')), 1, 'the list has only deposits after the start date');
SELECT is((SELECT bank_transaction_id FROM get_deposits_categorized_as_sales('82400000-0000-0000-0000-0000000000a1')), '82400000-0000-0000-0000-0000000000e3'::uuid, 'the list has the deposit in the sales account');
SELECT is((SELECT status FROM post_card_deposits('82400000-0000-0000-0000-0000000000a1', ARRAY['82400000-0000-0000-0000-0000000000e3']::uuid[])), 'no_match', 'a deposit with no match stays for a person');
SELECT is((SELECT status FROM post_card_deposits('82400000-0000-0000-0000-0000000000a1', ARRAY['82400000-0000-0000-0000-0000000000e4']::uuid[])), 'before_start', 'a deposit before the start date does not change');
SELECT is((SELECT category_id FROM bank_transactions WHERE id = '82400000-0000-0000-0000-0000000000e4'), '82400000-0000-0000-0000-000000000040'::uuid, 'its category stays');

-- The cron job
SELECT set_config('request.jwt.claims', '', true);

SELECT pg_temp.dep('e6', '2026-03-24 12:00+00', 97);
-- A posted deposit reads the register rows of its days, so each hand-made day has them.
SELECT pg_temp.pay('2026-03-23', 'pf6', 'CREDIT', 100); SELECT pg_temp.pay('2026-03-25', 'pf8', 'CREDIT', 50); SELECT pg_temp.pay('2026-03-26', 'pf9', 'CREDIT', 50);
INSERT INTO deposit_match_items (id, restaurant_id, rule_id, business_date, expected_amount, received_amount, fee_amount, status) VALUES
  ('82400000-0000-0000-0000-0000000000f6', '82400000-0000-0000-0000-0000000000a1', '82400000-0000-0000-0000-0000000000d1', '2026-03-23', 100, 97, 3, 'matched_net'),
  ('82400000-0000-0000-0000-0000000000f7', '82400000-0000-0000-0000-0000000000a1', '82400000-0000-0000-0000-0000000000d1', '2026-03-24', 50, 48, 2, 'matched_net');
INSERT INTO deposit_match_links (restaurant_id, item_id, bank_transaction_id, allocated_amount, method, state) VALUES
  ('82400000-0000-0000-0000-0000000000a1', '82400000-0000-0000-0000-0000000000f6', '82400000-0000-0000-0000-0000000000e6', 97, 'auto', 'confirmed');
SELECT pg_temp.dep('e7', '2026-03-25 12:00+00', 48, '82400000-0000-0000-0000-000000000040');
INSERT INTO deposit_match_links (restaurant_id, item_id, bank_transaction_id, allocated_amount, method, state) VALUES
  ('82400000-0000-0000-0000-0000000000a1', '82400000-0000-0000-0000-0000000000f7', '82400000-0000-0000-0000-0000000000e7', 48, 'auto', 'confirmed');
SELECT is(post_due_card_deposits(), 1, 'the cron job posts one deposit');
SELECT is((SELECT category_id FROM bank_transactions WHERE id = '82400000-0000-0000-0000-0000000000e6'), '82400000-0000-0000-0000-000000000011'::uuid, 'the deposit is in the card receivable');
SELECT is((SELECT category_id FROM bank_transactions WHERE id = '82400000-0000-0000-0000-0000000000e7'), '82400000-0000-0000-0000-000000000040'::uuid, 'the cron job does not change the choice of a person');
SELECT is(post_due_card_deposits(), 0, 'the next run has nothing to do');

-- The match of a posted deposit changes
UPDATE connected_banks SET status = 'disconnected' WHERE id = '82400000-0000-0000-0000-0000000000c1';
DELETE FROM deposit_match_links WHERE bank_transaction_id = '82400000-0000-0000-0000-0000000000e6';
SELECT is(post_due_card_deposits(), 0, 'a deposit stays when its bank is not connected');
UPDATE connected_banks SET status = 'connected' WHERE id = '82400000-0000-0000-0000-0000000000c1';
SELECT is(post_due_card_deposits(), 0, 'an absent link alone reverses nothing');
SELECT is((SELECT is_categorized FROM bank_transactions WHERE id = '82400000-0000-0000-0000-0000000000e6'), true, 'the deposit keeps its category');
SELECT is((SELECT count(*)::int FROM journal_entries WHERE reference_id = '82400000-0000-0000-0000-0000000000e6' AND reversed_by_entry_id IS NULL AND reverses_entry_id IS NULL), 1, 'it has one active entry after the outage');
SELECT is((SELECT current_balance FROM chart_of_accounts WHERE id = '82400000-0000-0000-0000-000000000011'), pg_temp.bal('11'), 'the cached balance is correct');

-- A fee above the rule, and a line that a person excluded
SELECT pg_temp.pay('2026-03-23', 'pf6b', 'CREDIT', 47);
UPDATE deposit_match_items SET fee_amount = 50, expected_amount = 147 WHERE id = '82400000-0000-0000-0000-0000000000f6';
INSERT INTO deposit_match_links (restaurant_id, item_id, bank_transaction_id, allocated_amount, method, state) VALUES ('82400000-0000-0000-0000-0000000000a1', '82400000-0000-0000-0000-0000000000f6', '82400000-0000-0000-0000-0000000000e6', 97, 'manual', 'confirmed');
SELECT is((SELECT status FROM post_card_deposits('82400000-0000-0000-0000-0000000000a1', ARRAY['82400000-0000-0000-0000-0000000000e6']::uuid[])), 'amount_changed', 'a posted deposit whose amounts no longer agree is reversed');
SELECT is((SELECT status FROM post_card_deposits('82400000-0000-0000-0000-0000000000a1', ARRAY['82400000-0000-0000-0000-0000000000e6']::uuid[])), 'check_fee', 'a fee above the rule needs a person');
UPDATE bank_transactions SET excluded_reason = 'duplicate' WHERE id = '82400000-0000-0000-0000-0000000000e6';
SELECT is((SELECT status FROM post_card_deposits('82400000-0000-0000-0000-0000000000a1', ARRAY['82400000-0000-0000-0000-0000000000e6']::uuid[])), 'excluded', 'an excluded line does not post');

-- The expected amount uses the same payments as the daily entry
SELECT pg_temp.pay('2026-04-01', 'z1', 'CREDIT', 100);
SELECT pg_temp.sale('2026-04-01', 'z1_refund', 'Refund - CREDIT', -5, 'refund');
SELECT is((SELECT expected_amount FROM deposit_match_source_toast('82400000-0000-0000-0000-0000000000a1', '2026-04-01', '2026-04-01', '{"card_payment_type":"CREDIT"}')), 95.00, 'the expected deposit is less the refund');

-- An error in one deposit does not stop the job, and it waits one hour
CREATE FUNCTION pg_temp.fail_one() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'test failure'; END $$;
CREATE TRIGGER sales_test_fail BEFORE INSERT ON journal_entries FOR EACH ROW WHEN (NEW.reference_id = '82400000-0000-0000-0000-0000000000e8') EXECUTE FUNCTION pg_temp.fail_one();
SELECT pg_temp.dep('e8', '2026-03-26 12:00+00', 48);
SELECT pg_temp.dep('e9', '2026-03-27 12:00+00', 49);
INSERT INTO deposit_match_items (id, restaurant_id, rule_id, business_date, expected_amount, received_amount, fee_amount, status) VALUES
  ('82400000-0000-0000-0000-0000000000f8', '82400000-0000-0000-0000-0000000000a1', '82400000-0000-0000-0000-0000000000d1', '2026-03-25', 50, 48, 2, 'matched_net'), ('82400000-0000-0000-0000-0000000000f9', '82400000-0000-0000-0000-0000000000a1', '82400000-0000-0000-0000-0000000000d1', '2026-03-26', 50, 49, 1, 'matched_net');
INSERT INTO deposit_match_links (restaurant_id, item_id, bank_transaction_id, allocated_amount, method, state) VALUES
  ('82400000-0000-0000-0000-0000000000a1', '82400000-0000-0000-0000-0000000000f8', '82400000-0000-0000-0000-0000000000e8', 48, 'auto', 'confirmed'), ('82400000-0000-0000-0000-0000000000a1', '82400000-0000-0000-0000-0000000000f9', '82400000-0000-0000-0000-0000000000e9', 49, 'auto', 'confirmed');
SELECT is(post_due_card_deposits(), 1, 'the other deposit posts');
SELECT is((SELECT status FROM card_deposit_postings WHERE bank_transaction_id = '82400000-0000-0000-0000-0000000000e8'), 'error', 'the error is on record');

-- The error goes away: the deposit posts one hour later
DROP TRIGGER sales_test_fail ON journal_entries;
UPDATE card_deposit_postings SET last_attempt_at = now() - interval '70 minutes' WHERE bank_transaction_id = '82400000-0000-0000-0000-0000000000e8';
SELECT is(post_due_card_deposits(), 1, 'the deposit with the error posts later');
-- A correction that fails, with an old match change
UPDATE card_deposit_postings SET status = 'error', lines = jsonb_set(lines, '{0,credit}', '51'), last_attempt_at = now() - interval '3 hours' WHERE bank_transaction_id = '82400000-0000-0000-0000-0000000000e8';
UPDATE deposit_match_links SET created_at = created_at WHERE bank_transaction_id = '82400000-0000-0000-0000-0000000000e8';
ALTER TABLE deposit_match_links DISABLE TRIGGER USER; ALTER TABLE deposit_match_items DISABLE TRIGGER USER;
UPDATE deposit_match_links SET updated_at = now() - interval '9 hours' WHERE bank_transaction_id = '82400000-0000-0000-0000-0000000000e8';
UPDATE deposit_match_items SET updated_at = now() - interval '9 hours' WHERE id = '82400000-0000-0000-0000-0000000000f8';
ALTER TABLE deposit_match_links ENABLE TRIGGER USER; ALTER TABLE deposit_match_items ENABLE TRIGGER USER;
SELECT is(post_due_card_deposits(), 1, 'a failed correction is tried again without a new match change');
-- A person takes the category away
SELECT reverse_bank_transaction_entries('82400000-0000-0000-0000-0000000000e8', 'test');
UPDATE bank_transactions SET is_categorized = false, category_id = NULL WHERE id = '82400000-0000-0000-0000-0000000000e8';
SELECT is(post_due_card_deposits(), 0, 'a deposit whose category a person cleared does not post again');
SELECT is((SELECT count(*)::int FROM journal_entries WHERE reference_id = '82400000-0000-0000-0000-0000000000e8' AND reversed_by_entry_id IS NULL AND reverses_entry_id IS NULL), 0, 'it has no active entry');
SELECT reverse_bank_transaction_entries('82400000-0000-0000-0000-0000000000e8', 'test');
UPDATE bank_transactions SET is_categorized = false, category_id = NULL WHERE id = '82400000-0000-0000-0000-0000000000e8';
DELETE FROM deposit_match_links WHERE bank_transaction_id = '82400000-0000-0000-0000-0000000000e8';
SELECT post_due_card_deposits();
SELECT set_config('request.jwt.claims', '{"sub":"82400000-0000-0000-0000-000000000001","role":"authenticated"}', true);
SELECT is((SELECT reason FROM get_card_deposits_to_check('82400000-0000-0000-0000-0000000000a1') WHERE bank_transaction_id = '82400000-0000-0000-0000-0000000000e8'), 'person_cleared', 'a line that a person cleared stays on the list, also with no match');
SELECT set_config('request.jwt.claims', '', true);

-- A closed month
SELECT pg_temp.dep('ea', '2026-06-10 12:00+00', 97);
INSERT INTO deposit_match_items (id, restaurant_id, rule_id, business_date, expected_amount, received_amount, fee_amount, status) VALUES ('82400000-0000-0000-0000-0000000000fa', '82400000-0000-0000-0000-0000000000a1', '82400000-0000-0000-0000-0000000000d1', '2026-06-09', 100, 97, 3, 'matched_net');
INSERT INTO deposit_match_links (restaurant_id, item_id, bank_transaction_id, allocated_amount, method, state) VALUES ('82400000-0000-0000-0000-0000000000a1', '82400000-0000-0000-0000-0000000000fa', '82400000-0000-0000-0000-0000000000ea', 97, 'manual', 'confirmed');
INSERT INTO fiscal_periods (restaurant_id, period_start, period_end, is_closed, closed_at) VALUES ('82400000-0000-0000-0000-0000000000a1', '2026-06-01', '2026-06-30', true, now());
SELECT is(post_due_card_deposits(), 0, 'the cron job leaves a deposit in a closed month');
SELECT set_config('request.jwt.claims', '{"sub":"82400000-0000-0000-0000-000000000001","role":"authenticated"}', true);
SELECT is((SELECT status FROM post_card_deposits('82400000-0000-0000-0000-0000000000a1', ARRAY['82400000-0000-0000-0000-0000000000ea']::uuid[])), 'closed_month', 'the user action refuses it');
SELECT ok((SELECT is_categorized IS NOT TRUE AND category_id IS NULL FROM bank_transactions WHERE id = '82400000-0000-0000-0000-0000000000ea')
  AND NOT EXISTS (SELECT 1 FROM journal_entries WHERE reference_id = '82400000-0000-0000-0000-0000000000ea')
  AND NOT EXISTS (SELECT 1 FROM card_deposit_postings WHERE bank_transaction_id = '82400000-0000-0000-0000-0000000000ea' AND status = 'posted'), 'nothing changed');

-- The cron job makes the match. No person opens Deposit Match.
SELECT set_config('request.jwt.claims', '', true);
SELECT pg_temp.sale(CURRENT_DATE - 8, 'q1', 'Pretzel', 400);
SELECT pg_temp.pay(CURRENT_DATE - 8, 'pq1', 'CREDIT', 400);
SELECT pg_temp.dep('eb', (deposit_match_business_days_after(CURRENT_DATE - 8, 1) + time '12:00') AT TIME ZONE 'UTC', 388);
SELECT is(refresh_due_deposit_matches(), 1, 'the cron job refreshes the matches of one restaurant');
SELECT is((SELECT state FROM deposit_match_links WHERE bank_transaction_id = '82400000-0000-0000-0000-0000000000eb'), 'confirmed', 'the deposit has a match');
SELECT is(post_due_card_deposits(), 1, 'the next job posts it');
SELECT set_config('request.jwt.claims', '{"role":"anon"}', true);
SELECT throws_ok($$SELECT refresh_deposit_matches('82400000-0000-0000-0000-0000000000a1', '2026-03-09', '2026-03-09')$$, NULL, NULL, 'an anonymous caller cannot refresh the matches');
SELECT set_config('request.jwt.claims', '{"sub":"82400000-0000-0000-0000-000000000002","role":"authenticated"}', true);
SELECT throws_ok($$SELECT refresh_deposit_matches('82400000-0000-0000-0000-0000000000a1', '2026-03-09', '2026-03-09')$$, NULL, NULL, 'a user of a different restaurant cannot refresh the matches');

SELECT * FROM finish();
ROLLBACK;
