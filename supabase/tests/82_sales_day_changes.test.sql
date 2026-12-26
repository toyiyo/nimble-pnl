-- Tests for the change queue, the start date and the closed month. Invented data only.
-- Criteria: docs/accounting/packages/02-sales.md
BEGIN;
SELECT plan(51);
SET LOCAL role TO postgres;

INSERT INTO auth.users (id, email) VALUES
  ('82200000-0000-0000-0000-000000000001', 'sales2-owner@example.com'),
  ('82200000-0000-0000-0000-000000000002', 'sales2-outsider@example.com'),
  ('82200000-0000-0000-0000-000000000003', 'sales2-staff@example.com');
INSERT INTO restaurants (id, name, timezone) VALUES
  ('82200000-0000-0000-0000-0000000000a1', 'Sales Test A2', 'America/Chicago'),
  ('82200000-0000-0000-0000-0000000000b1', 'Sales Test B2', 'America/Chicago');
INSERT INTO user_restaurants (user_id, restaurant_id, role) VALUES
  ('82200000-0000-0000-0000-000000000001', '82200000-0000-0000-0000-0000000000a1', 'owner'), ('82200000-0000-0000-0000-000000000002', '82200000-0000-0000-0000-0000000000b1', 'owner'), ('82200000-0000-0000-0000-000000000003', '82200000-0000-0000-0000-0000000000a1', 'staff')
ON CONFLICT (user_id, restaurant_id) DO UPDATE SET role = EXCLUDED.role;
DELETE FROM chart_of_accounts WHERE restaurant_id IN ('82200000-0000-0000-0000-0000000000a1', '82200000-0000-0000-0000-0000000000b1');
-- The account codes are not the usual codes. The code must not read them.
INSERT INTO chart_of_accounts (id, restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance) VALUES
  ('82200000-0000-0000-0000-000000000010', '82200000-0000-0000-0000-0000000000a1', '1000', 'Test Bank Cash', 'asset', 'cash', 'debit'),
  ('82200000-0000-0000-0000-000000000011', '82200000-0000-0000-0000-0000000000a1', 'A11', 'Card Payments Receivable', 'asset', 'accounts_receivable', 'debit'),
  ('82200000-0000-0000-0000-000000000012', '82200000-0000-0000-0000-0000000000a1', 'A12', 'Undeposited Funds', 'asset', 'cash', 'debit'),
  ('82200000-0000-0000-0000-000000000013', '82200000-0000-0000-0000-0000000000a1', 'A13', 'Delivery Partner Receivable', 'asset', 'accounts_receivable', 'debit'),
  ('82200000-0000-0000-0000-000000000021', '82200000-0000-0000-0000-0000000000a1', 'L21', 'Sales Tax Payable', 'liability', 'other_liabilities', 'credit'),
  ('82200000-0000-0000-0000-000000000022', '82200000-0000-0000-0000-0000000000a1', 'L22', 'Tips Payable', 'liability', 'payroll_liabilities', 'credit'),
  ('82200000-0000-0000-0000-000000000023', '82200000-0000-0000-0000-0000000000a1', 'L23', 'Gift Card Liability', 'liability', 'deferred_revenue', 'credit'),
  ('82200000-0000-0000-0000-000000000040', '82200000-0000-0000-0000-0000000000a1', 'R40', 'Food Sales', 'revenue', 'food_sales', 'credit'),
  ('82200000-0000-0000-0000-000000000041', '82200000-0000-0000-0000-0000000000a1', 'R41', 'Beverage Sales', 'revenue', 'beverage_sales', 'credit'),
  ('82200000-0000-0000-0000-000000000042', '82200000-0000-0000-0000-0000000000a1', 'R42', 'Discounts Given', 'revenue', 'other_income', 'debit'),
  ('82200000-0000-0000-0000-000000000043', '82200000-0000-0000-0000-0000000000a1', 'R43', 'Refunds & Returns', 'revenue', 'other_income', 'debit'),
  ('82200000-0000-0000-0000-000000000044', '82200000-0000-0000-0000-0000000000a1', 'R44', 'Gift Card Redemptions', 'revenue', 'other_income', 'credit'),
  ('82200000-0000-0000-0000-000000000061', '82200000-0000-0000-0000-0000000000a1', 'E61', 'Credit Card Fees', 'expense', 'other_expenses', 'debit'),
  ('82200000-0000-0000-0000-000000000062', '82200000-0000-0000-0000-0000000000a1', 'E62', 'Cash Over / Short', 'expense', 'other_expenses', 'debit');
INSERT INTO ledger_account_roles (restaurant_id, role, qualifier, account_id) VALUES
  ('82200000-0000-0000-0000-0000000000a1', 'sales', '', '82200000-0000-0000-0000-000000000040'),
  ('82200000-0000-0000-0000-0000000000a1', 'sales', 'Drinks', '82200000-0000-0000-0000-000000000041'),
  ('82200000-0000-0000-0000-0000000000a1', 'discounts', '', '82200000-0000-0000-0000-000000000042'),
  ('82200000-0000-0000-0000-0000000000a1', 'refunds', '', '82200000-0000-0000-0000-000000000043'),
  ('82200000-0000-0000-0000-0000000000a1', 'sales_tax_payable', '', '82200000-0000-0000-0000-000000000021'),
  ('82200000-0000-0000-0000-0000000000a1', 'tips_payable', '', '82200000-0000-0000-0000-000000000022'),
  ('82200000-0000-0000-0000-0000000000a1', 'gift_card_liability', '', '82200000-0000-0000-0000-000000000023'),
  ('82200000-0000-0000-0000-0000000000a1', 'card_receivable', '', '82200000-0000-0000-0000-000000000011'),
  ('82200000-0000-0000-0000-0000000000a1', 'cash_receivable', '', '82200000-0000-0000-0000-000000000012'),
  ('82200000-0000-0000-0000-0000000000a1', 'delivery_receivable', '', '82200000-0000-0000-0000-000000000013'),
  ('82200000-0000-0000-0000-0000000000a1', 'card_fees', '', '82200000-0000-0000-0000-000000000061'),
  ('82200000-0000-0000-0000-0000000000a1', 'cash_over_short', '', '82200000-0000-0000-0000-000000000062');

CREATE FUNCTION pg_temp.sale(d date, ext text, nm text, amt numeric, typ text DEFAULT 'sale', adj text DEFAULT NULL, cat uuid DEFAULT NULL, poscat text DEFAULT NULL, src text DEFAULT 'toast', parent uuid DEFAULT NULL)
RETURNS uuid LANGUAGE sql AS $$
  INSERT INTO unified_sales (restaurant_id, pos_system, external_order_id, external_item_id, item_name, quantity, unit_price, total_price, sale_date, item_type, adjustment_type, category_id, is_categorized, pos_category, parent_sale_id)
  VALUES ('82200000-0000-0000-0000-0000000000a1', src, 'o-' || d, ext, nm, 1, amt, amt, d, typ, adj, cat, cat IS NOT NULL, poscat, parent) RETURNING id $$;
CREATE FUNCTION pg_temp.pay(d date, guid text, typ text, amt numeric, tip numeric DEFAULT 0, st text DEFAULT 'CAPTURED')
RETURNS void LANGUAGE sql AS $$
  INSERT INTO toast_payments (restaurant_id, toast_payment_guid, toast_order_guid, payment_type, amount, tip_amount, payment_date, payment_status, raw_json)
  VALUES ('82200000-0000-0000-0000-0000000000a1', guid, 'o-' || d, typ, amt, tip, d, st, '{}') $$;
CREATE FUNCTION pg_temp.post(d date) RETURNS text LANGUAGE sql AS $$
  SELECT string_agg(status, ',') FROM post_pos_sales_days('82200000-0000-0000-0000-0000000000a1', d, d) $$;
CREATE FUNCTION pg_temp.active(d date) RETURNS SETOF journal_entries LANGUAGE sql AS $$
  SELECT * FROM journal_entries WHERE restaurant_id = '82200000-0000-0000-0000-0000000000a1' AND reference_type = 'pos_sales_day'
    AND reference_key LIKE d || ':%' AND reversed_by_entry_id IS NULL AND reverses_entry_id IS NULL $$;
CREATE FUNCTION pg_temp.st(d date) RETURNS text LANGUAGE sql AS $$
  SELECT status FROM pos_sales_days WHERE restaurant_id = '82200000-0000-0000-0000-0000000000a1' AND sale_date = d $$;
-- The debit and the credit of one account in the active entry of a day.
CREATE FUNCTION pg_temp.dr(d date, a text) RETURNS numeric LANGUAGE sql AS $$
  SELECT COALESCE(sum(l.debit_amount), 0) FROM pg_temp.active(d) e JOIN journal_entry_lines l ON l.journal_entry_id = e.id
  WHERE l.account_id = ('82200000-0000-0000-0000-0000000000' || a)::uuid $$;
CREATE FUNCTION pg_temp.cr(d date, a text) RETURNS numeric LANGUAGE sql AS $$
  SELECT COALESCE(sum(l.credit_amount), 0) FROM pg_temp.active(d) e JOIN journal_entry_lines l ON l.journal_entry_id = e.id
  WHERE l.account_id = ('82200000-0000-0000-0000-0000000000' || a)::uuid $$;
CREATE FUNCTION pg_temp.age() RETURNS void LANGUAGE sql AS $$
  UPDATE pos_sales_day_changes SET created_at = now() - interval '1 hour' WHERE restaurant_id = '82200000-0000-0000-0000-0000000000a1' $$;
CREATE FUNCTION pg_temp.marks(d date) RETURNS int LANGUAGE sql AS $$
  SELECT count(*)::int FROM pos_sales_day_changes WHERE restaurant_id = '82200000-0000-0000-0000-0000000000a1' AND sale_date = d $$;

CREATE FUNCTION pg_temp.cron() RETURNS void LANGUAGE sql AS $$ SELECT post_due_pos_sales_days() $$;
SELECT set_config('request.jwt.claims', '{"sub":"82200000-0000-0000-0000-000000000001","role":"authenticated"}', true);

SELECT pg_temp.sale('2026-04-01', 'a1', 'Pretzel', 10);
SELECT pg_temp.pay('2026-04-01', 'pa1', 'CASH', 10);
SELECT pg_temp.sale('2026-04-10', 'b1', 'Pretzel', 20);
SELECT pg_temp.pay('2026-04-10', 'pb1', 'CASH', 20);
SELECT is((SELECT count(*)::int FROM pos_sales_day_changes WHERE restaurant_id = '82200000-0000-0000-0000-0000000000a1'), 0, 'a restaurant with no start date has no queue');
SELECT save_sales_posting_settings('82200000-0000-0000-0000-0000000000a1', '2026-04-05', 1);
SELECT is(pg_temp.marks('2026-04-10'), 1, 'the start date marks the days that have sales');
SELECT is(pg_temp.marks('2026-04-01'), 0, 'a day before the start date is not marked');
SELECT set_config('request.jwt.claims', '', true);

SELECT pg_temp.cron();
SELECT is(pg_temp.st('2026-04-10'), NULL, 'the cron job waits until the source is quiet');
SELECT pg_temp.age();
SELECT pg_temp.cron();
SELECT is(pg_temp.st('2026-04-10'), 'posted', 'the cron job posts a due day');
SELECT is(pg_temp.marks('2026-04-10'), 0, 'the post empties the queue of the day');
SELECT is((SELECT entry_source FROM pg_temp.active('2026-04-10')), 'system', 'the source of the entry is system');

-- A write with the same values does not make the day due
UPDATE unified_sales SET synced_at = now(), raw_data = '{"a":1}', total_price = 20.00 WHERE restaurant_id = '82200000-0000-0000-0000-0000000000a1';
UPDATE toast_payments SET synced_at = now(), amount = 20 WHERE restaurant_id = '82200000-0000-0000-0000-0000000000a1' AND toast_payment_guid = 'pb1';
SELECT is(pg_temp.marks('2026-04-10'), 0, 'a sync with the same values adds no mark');
SELECT pg_temp.sale('2026-04-02', 'a2', 'Pretzel', 10);
SELECT is(pg_temp.marks('2026-04-02'), 0, 'a change before the start date adds no mark');
SELECT set_config('request.jwt.claims', '{"sub":"82200000-0000-0000-0000-000000000001","role":"authenticated"}', true);

SELECT is((SELECT count(*)::int FROM post_pos_sales_days('82200000-0000-0000-0000-0000000000a1', '2026-04-01', '2026-04-04')), 0, 'the user action does not post a day before the start date');
SELECT is((SELECT count(*)::int FROM pg_temp.active('2026-04-01')), 0, 'no entry exists before the start date');
SELECT set_config('request.jwt.claims', '', true);

-- Each kind of change makes the day due
UPDATE unified_sales SET total_price = 21 WHERE restaurant_id = '82200000-0000-0000-0000-0000000000a1' AND external_item_id = 'b1';
SELECT is(pg_temp.marks('2026-04-10'), 1, 'a changed amount adds a mark');
UPDATE unified_sales SET category_id = '82200000-0000-0000-0000-000000000041', is_categorized = true WHERE restaurant_id = '82200000-0000-0000-0000-0000000000a1' AND external_item_id = 'b1';
SELECT is(pg_temp.marks('2026-04-10'), 2, 'a changed category adds a mark');
UPDATE toast_payments SET amount = 21 WHERE restaurant_id = '82200000-0000-0000-0000-0000000000a1' AND toast_payment_guid = 'pb1';
SELECT is(pg_temp.marks('2026-04-10'), 3, 'a changed payment adds a mark');
UPDATE unified_sales SET sale_date = '2026-04-11' WHERE restaurant_id = '82200000-0000-0000-0000-0000000000a1' AND external_item_id = 'b1';
SELECT ok(pg_temp.marks('2026-04-10') = 4 AND pg_temp.marks('2026-04-11') = 1, 'a changed date marks the old day and the new day');
UPDATE toast_payments SET payment_date = '2026-04-11' WHERE restaurant_id = '82200000-0000-0000-0000-0000000000a1' AND toast_payment_guid = 'pb1';
SELECT pg_temp.age();
SELECT pg_temp.cron();
SELECT is(pg_temp.st('2026-04-10'), 'empty', 'a day that lost all its sales is empty');
SELECT is((SELECT count(*)::int FROM pg_temp.active('2026-04-10')), 0, 'the entry of an empty day is reversed');
SELECT is(pg_temp.cr('2026-04-11', '41'), 21.00, 'the new day has the sale');
DELETE FROM unified_sales WHERE restaurant_id = '82200000-0000-0000-0000-0000000000a1' AND external_item_id = 'b1';
SELECT is(pg_temp.marks('2026-04-11'), 1, 'a deleted sale adds a mark');
SELECT is((SELECT count(*)::int FROM (SELECT unnest(ARRAY['focus_payments','focus_orders','square_payments','square_refunds','revel_payments','shift4_charges','shift4_refunds','toast_payments','unified_sales']) t EXCEPT SELECT event_object_table FROM information_schema.triggers WHERE trigger_name LIKE 'pos_sales_day_change_%') x), 0, 'each payment table has the change trigger');

-- A bulk import of 5,000 rows in one statement
INSERT INTO unified_sales (restaurant_id, pos_system, external_order_id, external_item_id, item_name, total_price, sale_date)
SELECT '82200000-0000-0000-0000-0000000000a1', 'toast', 'bulk' || g, 'bulk' || g, 'Bulk', 1, '2026-04-20'::date + g % 2 FROM generate_series(1, 5000) g;
SELECT ok(pg_temp.marks('2026-04-20') = 1 AND pg_temp.marks('2026-04-21') = 1, 'a statement of 5,000 rows adds one mark for each day');
DELETE FROM unified_sales WHERE item_name = 'Bulk' AND restaurant_id = '82200000-0000-0000-0000-0000000000a1';

-- A closed month
SELECT pg_temp.sale('2026-05-04', 'c1', 'Pretzel', 30);
SELECT pg_temp.pay('2026-05-04', 'pc1', 'CASH', 30);
SELECT pg_temp.age();
SELECT pg_temp.cron();
SELECT is(pg_temp.st('2026-05-04'), 'posted', 'the day posts in an open month');
INSERT INTO fiscal_periods (restaurant_id, period_start, period_end, is_closed, closed_at) VALUES ('82200000-0000-0000-0000-0000000000a1', '2026-05-01', '2026-05-31', true, now());
UPDATE unified_sales SET item_name = 'Soft Pretzel' WHERE restaurant_id = '82200000-0000-0000-0000-0000000000a1' AND external_item_id = 'c1';
SELECT pg_temp.age();
SELECT pg_temp.cron();
SELECT is(pg_temp.st('2026-05-04'), 'posted', 'a change that does not change the books does not wait');
UPDATE unified_sales SET total_price = 35 WHERE restaurant_id = '82200000-0000-0000-0000-0000000000a1' AND external_item_id = 'c1';
UPDATE toast_payments SET amount = 35 WHERE restaurant_id = '82200000-0000-0000-0000-0000000000a1' AND toast_payment_guid = 'pc1';
SELECT pg_temp.age();
SELECT pg_temp.cron();
SELECT is(pg_temp.st('2026-05-04'), 'waiting_closed_month', 'a late change in a closed month goes on the list');
SELECT is(pg_temp.cr('2026-05-04', '40'), 30.00, 'the closed month does not change');
SELECT is(pg_temp.marks('2026-05-04'), 0, 'the waiting day does not stay in the queue');
SELECT pg_temp.cron();
SELECT is(pg_temp.st('2026-05-04'), 'waiting_closed_month', 'the day waits while the month is closed');
UPDATE fiscal_periods SET is_closed = false WHERE restaurant_id = '82200000-0000-0000-0000-0000000000a1';
SELECT pg_temp.cron();
SELECT is(pg_temp.st('2026-05-04'), 'posted', 'the day posts after the month opens');
SELECT is(pg_temp.cr('2026-05-04', '40'), 35.00, 'the open month shows the late change');

-- A missing account, then the owner adds it
DELETE FROM ledger_account_roles WHERE restaurant_id = '82200000-0000-0000-0000-0000000000a1' AND role = 'cash_receivable';
SELECT pg_temp.sale('2026-05-05', 'd1', 'Pretzel', 12);
SELECT pg_temp.pay('2026-05-05', 'pd1', 'CASH', 12);
SELECT pg_temp.age();
SELECT pg_temp.cron();
SELECT is(pg_temp.st('2026-05-05'), 'waiting_setup', 'a day with no account waits');
INSERT INTO ledger_account_roles (restaurant_id, role, account_id) VALUES ('82200000-0000-0000-0000-0000000000a1', 'cash_receivable', '82200000-0000-0000-0000-000000000012');
SELECT pg_temp.cron();
SELECT is(pg_temp.st('2026-05-05'), 'posted', 'a new account makes the day due again');

-- An error in one day does not stop the other days, and the day is not lost
CREATE FUNCTION pg_temp.fail_one_day() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'test failure'; END $$;
CREATE TRIGGER sales_test_fail BEFORE INSERT ON journal_entries FOR EACH ROW
  WHEN (NEW.entry_date = '2026-05-06') EXECUTE FUNCTION pg_temp.fail_one_day();
DELETE FROM ledger_account_roles WHERE restaurant_id = '82200000-0000-0000-0000-0000000000a1' AND role = 'cash_receivable';
SELECT pg_temp.sale('2026-05-06', 'f1', 'Pretzel', 7);
SELECT pg_temp.pay('2026-05-06', 'pf1', 'CASH', 7);
SELECT pg_temp.sale('2026-05-07', 'f2', 'Pretzel', 8);
SELECT pg_temp.pay('2026-05-07', 'pf2', 'CASH', 8);
SELECT pg_temp.age();
SELECT pg_temp.cron();
INSERT INTO ledger_account_roles (restaurant_id, role, account_id) VALUES ('82200000-0000-0000-0000-0000000000a1', 'cash_receivable', '82200000-0000-0000-0000-000000000012');
SELECT pg_temp.cron();
SELECT ok(pg_temp.st('2026-05-06') = 'error' AND pg_temp.st('2026-05-07') = 'posted', 'an error in one day does not stop a different day');
DROP TRIGGER sales_test_fail ON journal_entries;
UPDATE pos_sales_days SET last_attempt_at = now() - interval '2 hours' WHERE status = 'error';
SELECT pg_temp.cron();
SELECT is(pg_temp.st('2026-05-06'), 'posted', 'the day with the error posts later, also with no queue row');

-- The current day
SELECT pg_temp.sale((now() AT TIME ZONE 'America/Chicago')::date, 'e1', 'Pretzel', 5);
SELECT pg_temp.age();
SELECT pg_temp.cron();
SELECT is(pg_temp.st((now() AT TIME ZONE 'America/Chicago')::date), NULL, 'the current day does not post');
SELECT is(pg_temp.marks((now() AT TIME ZONE 'America/Chicago')::date), 1, 'the current day stays in the queue');

-- The start date
SELECT set_config('request.jwt.claims', '{"sub":"82200000-0000-0000-0000-000000000001","role":"authenticated"}', true);

SELECT throws_ok($$SELECT save_sales_posting_settings('82200000-0000-0000-0000-0000000000a1', '2026-05-05', 1)$$, 'P0001', NULL, 'a start date after a posted day is refused');
SELECT lives_ok($$SELECT save_sales_posting_settings('82200000-0000-0000-0000-0000000000a1', '2026-04-01', 1)$$, 'an earlier start date is permitted');
SELECT is(pg_temp.marks('2026-04-01'), 1, 'an earlier start date marks the new days');

-- An inactive account that becomes active again
SELECT pg_temp.sale('2026-05-08', 'g1', 'Pretzel', 9);
SELECT pg_temp.pay('2026-05-08', 'pg1', 'CASH', 9);
UPDATE chart_of_accounts SET is_active = false WHERE id = '82200000-0000-0000-0000-000000000012';
SELECT pg_temp.age();
SELECT pg_temp.cron();
SELECT is(pg_temp.st('2026-05-08'), 'waiting_setup', 'a day with an inactive account waits');
UPDATE chart_of_accounts SET is_active = true WHERE id = '82200000-0000-0000-0000-000000000012';
SELECT pg_temp.cron();
SELECT is(pg_temp.st('2026-05-08'), 'posted', 'the active account makes the day due again');

-- A Square payment moves to the day of its order when the order closes
INSERT INTO square_orders (restaurant_id, order_id, location_id, state, created_at) VALUES ('82200000-0000-0000-0000-0000000000a1', 'sq9', 'loc', 'OPEN', '2026-05-11 18:00+00');
INSERT INTO square_payments (restaurant_id, payment_id, order_id, location_id, status, amount_money, created_at, raw_json) VALUES ('82200000-0000-0000-0000-0000000000a1', 'sp9', 'sq9', 'loc', 'COMPLETED', 50, '2026-05-11 18:00+00', '{"source_type":"CARD"}');
SELECT is(pg_temp.marks('2026-05-11'), 1, 'the payment marks its own day');
UPDATE square_orders SET service_date = '2026-05-13', state = 'COMPLETED' WHERE restaurant_id = '82200000-0000-0000-0000-0000000000a1' AND order_id = 'sq9';
SELECT ok(pg_temp.marks('2026-05-11') = 2 AND pg_temp.marks('2026-05-13') = 1, 'the closed order marks the old day and the new day');
SELECT is((SELECT count(*)::int FROM pos_sales_day_tenders('82200000-0000-0000-0000-0000000000a1', '2026-05-11', 'square')), 0, 'the payment does not count on the old day');


-- A sale that a chef adds waits for a person who can edit transactions
INSERT INTO auth.users (id, email) VALUES ('82200000-0000-0000-0000-000000000004', 'sales2-chef@example.com');
INSERT INTO user_restaurants (user_id, restaurant_id, role) VALUES ('82200000-0000-0000-0000-000000000004', '82200000-0000-0000-0000-0000000000a1', 'chef') ON CONFLICT (user_id, restaurant_id) DO UPDATE SET role = 'chef';
INSERT INTO pos_tender_kinds (restaurant_id, pos_source, tender_name, kind) VALUES ('82200000-0000-0000-0000-0000000000a1', 'manual', '', 'cash');
SELECT set_config('request.jwt.claims', '{"sub":"82200000-0000-0000-0000-000000000004","role":"authenticated"}', true);
SET LOCAL role TO authenticated;
SELECT lives_ok($$INSERT INTO unified_sales (restaurant_id, pos_system, external_order_id, external_item_id, item_name, total_price, sale_date, unaccepted_by)
  VALUES ('82200000-0000-0000-0000-0000000000a1', 'manual', 'm1', 'm1', 'Catering', 500, '2026-06-15', NULL)$$, 'a chef can still add a sale');
SET LOCAL role TO postgres;
SELECT set_config('request.jwt.claims', '', true);
SELECT pg_temp.age();
SELECT pg_temp.cron();
SELECT is(pg_temp.st('2026-06-15'), 'waiting_acceptance', 'the cron job does not post it');
SELECT is((SELECT count(*)::int FROM pg_temp.active('2026-06-15')), 0, 'the day has no entry');
SELECT set_config('request.jwt.claims', '{"sub":"82200000-0000-0000-0000-000000000004","role":"authenticated"}', true);
SELECT throws_ok($$SELECT accept_added_sales('82200000-0000-0000-0000-0000000000a1', '2026-06-15', 'manual')$$, '42501', NULL, 'the chef cannot accept the day');
SELECT set_config('request.jwt.claims', '{"sub":"82200000-0000-0000-0000-000000000001","role":"authenticated"}', true);
SELECT is((SELECT status FROM post_pos_sales_days('82200000-0000-0000-0000-0000000000a1', '2026-06-15', '2026-06-15')), 'waiting_acceptance', 'Post now does not accept the day');
SELECT is(accept_added_sales('82200000-0000-0000-0000-0000000000a1', '2026-06-15', 'manual')->>'status', 'posted', 'the owner accepts the day');
SET LOCAL role TO authenticated;
INSERT INTO unified_sales (restaurant_id, pos_system, external_order_id, external_item_id, item_name, total_price, sale_date) VALUES ('82200000-0000-0000-0000-0000000000a1', 'manual', 'm2', 'm2', 'Catering', 40, '2026-06-16');
SET LOCAL role TO postgres;
SELECT set_config('request.jwt.claims', '', true);
SELECT pg_temp.age();
SELECT pg_temp.cron();
SELECT is(pg_temp.st('2026-06-16'), 'posted', 'a sale that the owner adds posts');

SELECT lives_ok($$DELETE FROM restaurants WHERE id = '82200000-0000-0000-0000-0000000000b1'$$, 'a restaurant can be deleted');

SELECT * FROM finish();
ROLLBACK;
