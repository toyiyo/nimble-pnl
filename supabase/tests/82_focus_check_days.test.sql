-- Tests for Focus checks that repeat in daily files. Invented data only.
-- Criteria: docs/accounting/packages/02-sales.md
BEGIN;
SELECT plan(32);
SET LOCAL role TO postgres;

INSERT INTO auth.users (id, email) VALUES ('82600000-0000-0000-0000-000000000001', 'import-owner@example.com'), ('82600000-0000-0000-0000-000000000002', 'import-outsider@example.com'), ('82600000-0000-0000-0000-000000000003', 'import-staff@example.com');
INSERT INTO restaurants (id, name, timezone) VALUES ('82600000-0000-0000-0000-0000000000a1', 'Import Test', 'America/Chicago'), ('82600000-0000-0000-0000-0000000000b1', 'Import Test B', 'America/Chicago');
INSERT INTO user_restaurants (user_id, restaurant_id, role) VALUES ('82600000-0000-0000-0000-000000000001', '82600000-0000-0000-0000-0000000000a1', 'owner'), ('82600000-0000-0000-0000-000000000002', '82600000-0000-0000-0000-0000000000b1', 'owner'), ('82600000-0000-0000-0000-000000000003', '82600000-0000-0000-0000-0000000000a1', 'staff')
ON CONFLICT (user_id, restaurant_id) DO UPDATE SET role = EXCLUDED.role;

INSERT INTO focus_connections (restaurant_id, store_id, api_key, api_secret_encrypted, environment, is_active, connection_status, initial_sync_done)
VALUES ('82600000-0000-0000-0000-0000000000a1', 'TEST-STORE', 'k', 'x', 'production', true, 'connected', true);

-- One check in the file of one day: an item of 20, tax of 2, a discount of 1, and a payment of 24 with a tip of 3.
CREATE FUNCTION pg_temp.file(d date, chk text, opened text, closed text, station text DEFAULT '3') RETURNS void LANGUAGE sql AS $$
  INSERT INTO focus_orders (restaurant_id, business_date, focus_check_id, opened_at_local, closed_at_local, station_opened_id, total, tax_amount)
  VALUES ('82600000-0000-0000-0000-0000000000a1', d, chk, opened, closed, station, 21, 2)
  ON CONFLICT (restaurant_id, business_date, focus_check_id) DO UPDATE SET opened_at_local = EXCLUDED.opened_at_local, closed_at_local = EXCLUDED.closed_at_local;
  INSERT INTO focus_order_items (restaurant_id, business_date, focus_check_id, item_key, name, price, discount_amount)
  VALUES ('82600000-0000-0000-0000-0000000000a1', d, chk, 'i1', 'Test Pretzel', 20, -1) ON CONFLICT DO NOTHING;
  INSERT INTO focus_payments (restaurant_id, business_date, focus_check_id, payment_key, name, amount, tip)
  VALUES ('82600000-0000-0000-0000-0000000000a1', d, chk, 'p1', 'Visa', 24, 3) ON CONFLICT DO NOTHING; $$;
CREATE FUNCTION pg_temp.roll(d1 date, d2 date DEFAULT NULL) RETURNS void LANGUAGE sql AS $$
  SELECT _sync_focus_transactions_to_unified_sales_impl('82600000-0000-0000-0000-0000000000a1', d1, COALESCE(d2, d1)) $$;
CREATE FUNCTION pg_temp.days(chk text) RETURNS text LANGUAGE sql AS $$
  SELECT string_agg(to_char(sale_date, 'MM-DD'), ',' ORDER BY sale_date) FROM unified_sales
  WHERE restaurant_id = '82600000-0000-0000-0000-0000000000a1' AND item_type = 'sale' AND external_order_id LIKE '%-' || chk $$;

-- The error: the same open check in three daily files
SELECT pg_temp.file('2026-03-02', '7', '03/02/2026 11:00:00', NULL);
SELECT pg_temp.file('2026-03-03', '7', '03/02/2026 11:00:00', NULL);
SELECT pg_temp.file('2026-03-04', '7', '03/02/2026 11:00:00', NULL);
SELECT pg_temp.roll('2026-03-02', '2026-03-04');
SELECT is((SELECT count(*)::int FROM unified_sales WHERE restaurant_id = '82600000-0000-0000-0000-0000000000a1'), 0, 'an open check makes no sale, tax, tip or discount row');
SELECT is((SELECT count(*)::int FROM focus_orders WHERE restaurant_id = '82600000-0000-0000-0000-0000000000a1' AND check_status = 'open'), 3, 'each file shows the check as open');

-- It closes on the third day
SELECT pg_temp.file('2026-03-04', '7', '03/02/2026 11:00:00', '03/04/2026 15:00:00');
SELECT pg_temp.roll('2026-03-04');
SELECT is(pg_temp.days('7'), '03-04', 'the check counts one time, on the day that it closes');
SELECT is((SELECT count(*)::int FROM unified_sales WHERE restaurant_id = '82600000-0000-0000-0000-0000000000a1'), 4, 'it has one sale, tax, tip and discount row');
-- An import of the first day again now holds the closed check
SELECT pg_temp.file('2026-03-02', '7', '03/02/2026 11:00:00', '03/04/2026 15:00:00');
SELECT pg_temp.roll('2026-03-02');
SELECT is(pg_temp.days('7'), '03-04', 'an import of an old day again does not add the check');
-- A later file can hold a check that closed long ago, also with a new ID
SELECT pg_temp.file('2026-03-20', '1', '03/02/2026 11:00:00', '03/04/2026 15:00:00');
SELECT pg_temp.roll('2026-03-20');
SELECT is(pg_temp.days('1'), NULL, 'a check of an earlier day does not count in a later file');

-- A normal check, and the same ID on a different day
SELECT pg_temp.file('2026-03-05', '8', '03/05/2026 12:00:00', '03/05/2026 12:10:00');
SELECT pg_temp.file('2026-03-06', '8', '03/06/2026 09:00:00', '03/06/2026 09:10:00');
SELECT pg_temp.roll('2026-03-05', '2026-03-06');
SELECT is(pg_temp.days('8'), '03-05,03-06', 'the same ID on two days with two open times is two checks');

-- A check that crosses midnight
SELECT pg_temp.file('2026-03-07', '9', '03/07/2026 23:50:00', '03/08/2026 00:20:00');
SELECT pg_temp.roll('2026-03-07');
SELECT is(pg_temp.days('9'), '03-07', 'a store whose day ends after midnight: the check counts in the file of its day');
SELECT pg_temp.file('2026-03-08', '9', '03/07/2026 23:50:00', '03/08/2026 00:20:00');
SELECT pg_temp.roll('2026-03-08');
SELECT is(pg_temp.days('9'), '03-07', 'the same check in the next file does not count again');
SELECT pg_temp.file('2026-03-11', '10', '03/10/2026 23:50:00', '03/11/2026 00:20:00');
SELECT pg_temp.roll('2026-03-11');
SELECT is(pg_temp.days('10'), '03-11', 'a store whose day ends at midnight: the check counts in the next file');
SELECT pg_temp.file('2026-03-10', '10', '03/10/2026 23:50:00', '03/11/2026 00:20:00');
SELECT pg_temp.roll('2026-03-10');
SELECT is(pg_temp.days('10'), '03-10', 'a later import of the day before moves the check and leaves no second count');

-- Old lines of a day that is imported again
SELECT pg_temp.file('2026-03-12', '11', '03/12/2026 12:00:00', '03/12/2026 12:10:00');
SELECT pg_temp.file('2026-03-12', '12', '03/12/2026 13:00:00', '03/12/2026 13:10:00');
INSERT INTO focus_order_items (restaurant_id, business_date, focus_check_id, item_key, name, price) VALUES ('82600000-0000-0000-0000-0000000000a1', '2026-03-12', '11', 'i2', 'Second', 6);
SELECT pg_temp.roll('2026-03-12');
SELECT is((SELECT sum(total_price) FROM unified_sales WHERE restaurant_id = '82600000-0000-0000-0000-0000000000a1' AND sale_date = '2026-03-12' AND item_type = 'sale'), 46.00, 'the day has two checks and three items');
INSERT INTO focus_day_feeds (restaurant_id, business_date, fetched_at, checks) VALUES ('82600000-0000-0000-0000-0000000000a1', '2026-03-12', clock_timestamp() + interval '1 minute', '{"11": {"items": ["i1"], "payments": ["p1"]}}');
SELECT pg_temp.roll('2026-03-12');
SELECT is((SELECT sum(total_price) FROM unified_sales WHERE restaurant_id = '82600000-0000-0000-0000-0000000000a1' AND sale_date = '2026-03-12' AND item_type = 'sale'), 20.00, 'an item and a check that left the file do not count');
UPDATE focus_day_feeds SET fetched_at = '2026-01-01', checks = '{}' WHERE restaurant_id = '82600000-0000-0000-0000-0000000000a1';
SELECT pg_temp.file('2026-03-12', '11', '03/12/2026 12:00:00', '03/12/2026 12:10:00');
SELECT pg_temp.roll('2026-03-12');
SELECT is(pg_temp.days('11'), '03-12', 'an old list does not delete the rows of a newer import');

-- A split of a sale does not stop the delete
SELECT pg_temp.file('2026-03-14', '13', '03/14/2026 12:00:00', '03/14/2026 12:10:00');
SELECT pg_temp.roll('2026-03-14');
INSERT INTO unified_sales (restaurant_id, pos_system, external_order_id, external_item_id, item_name, total_price, sale_date, parent_sale_id)
SELECT restaurant_id, pos_system, external_order_id, external_item_id || '_split', 'part', 20, sale_date, id FROM unified_sales WHERE restaurant_id = '82600000-0000-0000-0000-0000000000a1' AND sale_date = '2026-03-14' AND item_type = 'sale';
UPDATE focus_orders SET closed_at_local = NULL WHERE restaurant_id = '82600000-0000-0000-0000-0000000000a1' AND focus_check_id = '13';
SELECT lives_ok($$SELECT pg_temp.roll('2026-03-14')$$, 'a check that opens again can delete a split sale');
SELECT is(pg_temp.days('13'), NULL, 'it has no sale row');

-- Payments, deposits and item reports use the same rule
SELECT is((SELECT sum(amount) FROM pos_sales_day_tenders('82600000-0000-0000-0000-0000000000a1', '2026-03-02', 'focus')), NULL, 'the payment of an open check does not count');
SELECT is((SELECT sum(expected_amount) FROM deposit_match_source_focus('82600000-0000-0000-0000-0000000000a1', '2026-03-02', '2026-03-04', '{"card_tender_names":["Visa"]}')), 24.00, 'the expected card deposit counts the check one time');
SELECT is((SELECT count(*)::int FROM pg_proc WHERE proname IN ('get_item_sales', 'get_commission_lines', 'list_commission_item_candidates', 'list_pos_logins', 'get_returning_guest_trends') AND prosrc LIKE '%check_status%'), 5, 'the item, commission and guest reports use the check status');

-- Days before the rule start do not change without the owner
UPDATE focus_connections SET check_rule_from = '2026-02-01' WHERE restaurant_id = '82600000-0000-0000-0000-0000000000a1';
SELECT pg_temp.file(d::date, '20', '01/05/2026 08:00:00', NULL) FROM generate_series('2026-01-05'::date, '2026-01-07', '1 day') d;
SELECT pg_temp.file('2026-01-06', '21', '01/06/2026 08:00:00', '01/06/2026 08:10:00');
SELECT pg_temp.roll('2026-01-05', '2026-01-07');
SELECT is(pg_temp.days('20'), '01-05,01-06,01-07', 'a day before the rule start keeps its rows');
SELECT set_config('request.jwt.claims', '{"sub":"82600000-0000-0000-0000-000000000001","role":"authenticated"}', true);

SELECT is((SELECT day_count || ':' || first_day || ':' || last_day || ':' || total || ':' || extra_total FROM get_focus_repeated_checks('82600000-0000-0000-0000-0000000000a1', '2026-01-01', '2026-01-31')), '3:2026-01-05:2026-01-07:60.00:60.00', 'the report shows the check that repeats, its count and its totals');
SELECT is((repair_pos_import('82600000-0000-0000-0000-0000000000a1')->>'focus_checks')::int, 3, 'the preview counts the rows that the repair deletes');
SELECT is(pg_temp.days('20'), '01-05,01-06,01-07', 'the preview changes nothing');
SELECT is(repair_pos_import('82600000-0000-0000-0000-0000000000a1', true)->>'changed', 'true', 'the confirm argument makes the change');
SELECT is((SELECT day_count || ':' || extra_total FROM get_focus_repeated_checks('82600000-0000-0000-0000-0000000000a1', '2026-01-01', '2026-01-31')), '3:0.00', 'after the repair nothing extra counts');
SELECT ok(pg_temp.days('20') IS NULL AND pg_temp.days('21') = '01-06', 'the repair deletes the open check and keeps the normal check');
SELECT set_config('request.jwt.claims', '{"sub":"82600000-0000-0000-0000-000000000002","role":"authenticated"}', true);
SELECT throws_ok($$SELECT * FROM get_focus_repeated_checks('82600000-0000-0000-0000-0000000000a1', '2026-01-01', '2026-01-31')$$, '42501', NULL, 'a user of a different restaurant cannot read the report');
SELECT throws_ok($$SELECT repair_pos_import('82600000-0000-0000-0000-0000000000a1', true)$$, '42501', NULL, 'a user of a different restaurant cannot repair');
SELECT set_config('request.jwt.claims', '{"sub":"82600000-0000-0000-0000-000000000003","role":"authenticated"}', true);
SELECT throws_ok($$SELECT * FROM get_toast_refund_differences('82600000-0000-0000-0000-0000000000a1', '2026-01-01', '2026-01-31')$$, '42501', NULL, 'a staff member cannot read the refund report');
SELECT throws_ok($$SELECT repair_pos_import('82600000-0000-0000-0000-0000000000a1', true)$$, '42501', NULL, 'a staff member cannot repair');
SELECT set_config('request.jwt.claims', '{"role":"anon"}', true);
SELECT throws_ok($$SELECT repair_pos_import('82600000-0000-0000-0000-0000000000a1', true)$$, '42501', NULL, 'an anonymous caller cannot repair');
SELECT ok(NOT has_table_privilege('authenticated', 'focus_day_feeds', 'select'), 'a client cannot read the file lists');

SELECT * FROM finish();
ROLLBACK;
