-- Tests for Focus checks that repeat in daily files. Invented data only.
-- Criteria: docs/accounting/packages/02-sales.md
BEGIN;
SELECT plan(58);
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

-- The store sends close times: a normal check on an earlier day
SELECT pg_temp.file('2026-02-20', '99', '02/20/2026 08:00:00', '02/20/2026 08:10:00');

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

-- Focus can give the check a new ID in the next file
SELECT pg_temp.file('2026-03-16', '57', '03/16/2026 23:40:00', '03/17/2026 00:10:00');
SELECT pg_temp.file('2026-03-17', '3', '03/16/2026 23:40:00', '03/17/2026 00:10:00');
SELECT pg_temp.roll('2026-03-16', '2026-03-17');
SELECT ok(pg_temp.days('57') = '03-16' AND pg_temp.days('3') IS NULL, 'a check with a new ID in the next file counts one time');
-- A close after noon on the next day, for a store whose day ends late
SELECT pg_temp.file('2026-05-07', '61', '05/07/2026 22:00:00', '05/08/2026 13:00:00');
SELECT pg_temp.file('2026-05-08', '1', '05/08/2026 14:00:00', '05/08/2026 14:10:00');
SELECT pg_temp.roll('2026-05-07', '2026-05-08');
SELECT is(pg_temp.days('61'), '05-07', 'a closed check is not lost when the next file does not have it');

-- A check can reach its first file days after it closes. The register counts it in that file.
SELECT pg_temp.file('2026-04-10', '30', '04/10/2026 12:00:00', '04/10/2026 12:10:00');
SELECT pg_temp.file('2026-04-14', '2', '04/10/2026 21:40:00', '04/10/2026 21:41:00');
SELECT pg_temp.roll('2026-04-10', '2026-04-14');
SELECT is(pg_temp.days('2'), '04-14', 'a check that no file of its day has counts in the later file');
SELECT is(pos_sales_day_register_total('82600000-0000-0000-0000-0000000000a1', '2026-04-14', 'focus'), 21.00, 'the register total of that day has the late check');
SELECT pg_temp.file('2026-04-18', '4', '04/10/2026 21:40:00', '04/10/2026 21:41:00');
SELECT pg_temp.roll('2026-04-18');
SELECT ok(pg_temp.days('2') = '04-14' AND pg_temp.days('4') IS NULL, 'a second late file does not count the check again');
-- The file of the correct day arrives last
SELECT pg_temp.file('2026-04-10', '31', '04/10/2026 21:40:00', '04/10/2026 21:41:00');
SELECT pg_temp.roll('2026-04-10');
SELECT ok(pg_temp.days('31') = '04-10' AND pg_temp.days('2') IS NULL AND pg_temp.days('4') IS NULL, 'the file of the correct day takes the check from each later file');
SELECT is((SELECT count(DISTINCT business_date)::int FROM focus_orders WHERE opened_at_local = '04/10/2026 21:40:00' AND check_status = 'counted'), 1, 'only one file counts');
-- Then an import of that day no longer has it
INSERT INTO focus_day_feeds (restaurant_id, business_date, fetched_at, checks) VALUES ('82600000-0000-0000-0000-0000000000a1', '2026-04-10', clock_timestamp() + interval '1 minute', '{"30": {"items": ["i1"], "payments": ["p1"]}}');
SELECT pg_temp.roll('2026-04-10');
SELECT ok(pg_temp.days('31') IS NULL AND pg_temp.days('2') = '04-14', 'a later file counts again when the correct file loses the check');

-- The two files write the same times in different formats
SELECT pg_temp.file('2026-06-14', '51', '2026-06-10T21:40:00', '2026-06-10T21:41:00');
SELECT pg_temp.roll('2026-06-14');
SELECT is(pg_temp.days('51'), '06-14', 'a late check with a different time format counts');
SELECT pg_temp.file('2026-06-10', '50', '06/10/2026 21:40:00', ' 06/10/2026 21:41:00');
SELECT pg_temp.roll('2026-06-10');
SELECT ok(pg_temp.days('50') = '06-10' AND pg_temp.days('51') IS NULL, 'the same check in two time formats counts one time');

-- The lines of a check differ from the register: the file has no quantity
SELECT pg_temp.file('2026-04-20', '40', '04/20/2026 12:00:00', '04/20/2026 12:10:00');
SELECT pg_temp.roll('2026-04-20');
CREATE FUNCTION pg_temp.fix() RETURNS numeric LANGUAGE sql AS $$
  SELECT sum(total_price) FROM unified_sales WHERE restaurant_id = '82600000-0000-0000-0000-0000000000a1' AND item_name = 'Register correction' AND sale_date = '2026-04-20' $$;
SELECT is(pg_temp.fix(), NULL, 'lines that agree with the register get no correction');
UPDATE focus_orders SET total = 61 WHERE restaurant_id = '82600000-0000-0000-0000-0000000000a1' AND business_date = '2026-04-20';
SELECT pg_temp.roll('2026-04-20'); SELECT pg_temp.roll('2026-04-20');
SELECT is(pg_temp.fix(), 40.00, 'the missing quantity is one correction, also after two syncs');
UPDATE focus_orders SET total = -21, tax_amount = -2 WHERE restaurant_id = '82600000-0000-0000-0000-0000000000a1' AND business_date = '2026-04-20';
SELECT pg_temp.roll('2026-04-20');
SELECT is((SELECT sum(total_price) FROM unified_sales WHERE restaurant_id = '82600000-0000-0000-0000-0000000000a1' AND sale_date = '2026-04-20' AND item_type IN ('sale', 'discount', 'tax')), -21.00, 'a refund makes the sales lower');
UPDATE focus_orders SET total = 0, tax_amount = 0 WHERE restaurant_id = '82600000-0000-0000-0000-0000000000a1' AND business_date = '2026-04-20';
SELECT pg_temp.roll('2026-04-20');
SELECT is(pg_temp.fix(), -19.00, 'a check that the register sets to zero is no sale');
DELETE FROM focus_payments WHERE restaurant_id = '82600000-0000-0000-0000-0000000000a1' AND business_date = '2026-04-20';
SELECT pg_temp.roll('2026-04-20');
SELECT is(pg_temp.fix(), NULL, 'a check with no total and no payment keeps its lines');
UPDATE focus_orders SET total = 61, tax_amount = 2 WHERE restaurant_id = '82600000-0000-0000-0000-0000000000a1' AND business_date = '2026-04-20';
UPDATE focus_connections SET check_rule_from = '2026-04-21' WHERE restaurant_id = '82600000-0000-0000-0000-0000000000a1';
SELECT pg_temp.roll('2026-04-20');
SELECT is(pg_temp.fix(), NULL, 'a day before the rule start gets no correction');
-- A copy before the rule start keeps its status
SELECT pg_temp.file('2026-04-19', '41', '04/22/2026 09:00:00', '04/22/2026 09:10:00');
SELECT pg_temp.file('2026-04-22', '42', '04/22/2026 09:00:00', '04/22/2026 09:10:00');
SELECT pg_temp.roll('2026-04-22');
SELECT is((SELECT check_status FROM focus_orders WHERE focus_check_id = '41' AND business_date = '2026-04-19'), 'counted', 'a copy before the rule start keeps its status');
UPDATE focus_connections SET check_rule_from = '-infinity' WHERE restaurant_id = '82600000-0000-0000-0000-0000000000a1';
SELECT pg_temp.roll('2026-04-19');
SELECT ok(pg_temp.days('41') IS NULL AND pg_temp.days('42') = '04-22', 'after the rule start moves back, only one copy counts');

-- Two imports of one day at the same time: the older file must not win
CREATE FUNCTION pg_temp.import(at timestamptz, closed text, item text) RETURNS void LANGUAGE sql AS $$
  INSERT INTO focus_orders (restaurant_id, business_date, focus_check_id, opened_at_local, closed_at_local, feed_fetched_at)
  VALUES ('82600000-0000-0000-0000-0000000000a1', '2026-05-20', '70', '05/20/2026 10:00:00', closed, at)
  ON CONFLICT (restaurant_id, business_date, focus_check_id) DO UPDATE SET closed_at_local = EXCLUDED.closed_at_local, feed_fetched_at = EXCLUDED.feed_fetched_at;
  INSERT INTO focus_order_items (restaurant_id, business_date, focus_check_id, item_key, name, price, feed_fetched_at)
  VALUES ('82600000-0000-0000-0000-0000000000a1', '2026-05-20', '70', item, 'Test Pretzel', 20, at)
  ON CONFLICT (restaurant_id, business_date, focus_check_id, item_key) DO UPDATE SET feed_fetched_at = EXCLUDED.feed_fetched_at;
  INSERT INTO focus_day_feeds (restaurant_id, business_date, fetched_at, checks)
  VALUES ('82600000-0000-0000-0000-0000000000a1', '2026-05-20', at, jsonb_build_object('70', jsonb_build_object('items', jsonb_build_array(item), 'payments', '[]'::jsonb)))
  ON CONFLICT (restaurant_id, business_date) DO UPDATE SET fetched_at = EXCLUDED.fetched_at, checks = EXCLUDED.checks; $$;
SELECT pg_temp.import('2026-05-20 17:01+00', '05/20/2026 10:05:00', 'new');
SELECT pg_temp.import('2026-05-20 17:00+00', NULL, 'old');
SELECT pg_temp.roll('2026-05-20');
SELECT is((SELECT string_agg(external_item_id, ',') FROM unified_sales WHERE restaurant_id = '82600000-0000-0000-0000-0000000000a1' AND sale_date = '2026-05-20'), 'focus-TEST-STORE-20260520-70__new', 'a late write of an older file changes nothing');

-- Old lines of a day that is imported again
SELECT pg_temp.file('2026-03-12', '11', '03/12/2026 12:00:00', '03/12/2026 12:10:00');
SELECT pg_temp.file('2026-03-12', '12', '03/12/2026 13:00:00', '03/12/2026 13:10:00');
INSERT INTO focus_order_items (restaurant_id, business_date, focus_check_id, item_key, name, price) VALUES ('82600000-0000-0000-0000-0000000000a1', '2026-03-12', '11', 'i2', 'Second', 6);
UPDATE focus_orders SET total = 27 WHERE restaurant_id = '82600000-0000-0000-0000-0000000000a1' AND business_date = '2026-03-12' AND focus_check_id = '11';
SELECT pg_temp.roll('2026-03-12');
SELECT is((SELECT sum(total_price) FROM unified_sales WHERE restaurant_id = '82600000-0000-0000-0000-0000000000a1' AND sale_date = '2026-03-12' AND item_type = 'sale'), 46.00, 'the day has two checks and three items');
UPDATE focus_orders SET total = 21 WHERE restaurant_id = '82600000-0000-0000-0000-0000000000a1' AND business_date = '2026-03-12' AND focus_check_id = '11';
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
SELECT is(repair_pos_import('82600000-0000-0000-0000-0000000000a1', true, '2000-01-01', repair_pos_import('82600000-0000-0000-0000-0000000000a1')->>'preview_token')->>'changed', 'true', 'the confirm argument makes the change');
SELECT is((SELECT day_count || ':' || extra_total FROM get_focus_repeated_checks('82600000-0000-0000-0000-0000000000a1', '2026-01-01', '2026-01-31')), '3:0.00', 'after the repair nothing extra counts');
SELECT pg_temp.file('2026-01-22', '22', '01/22/2026 08:00:00', '01/25/2026 15:00:00');
SELECT pg_temp.roll('2026-01-22');
SELECT is(pg_temp.days('22'), '01-22', 'a closed check counts when only an earlier file has it');
SELECT is((SELECT count(*)::int FROM get_focus_repeated_checks('82600000-0000-0000-0000-0000000000a1', '2026-01-01', '2026-01-31') WHERE is_lost), 0, 'the report shows no lost check');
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

-- A store that never sends a close time keeps its sales. The last file wins.
SELECT set_config('request.jwt.claims', '', true);
INSERT INTO restaurants (id, name, timezone) VALUES ('82600000-0000-0000-0000-0000000000d1', 'No Close Time', 'America/Chicago');
INSERT INTO focus_connections (restaurant_id, store_id, api_key, api_secret_encrypted, environment, is_active, connection_status, initial_sync_done)
VALUES ('82600000-0000-0000-0000-0000000000d1', 'S2', 'k', 'x', 'production', true, 'connected', true);
CREATE FUNCTION pg_temp.nofile(d date, chk text, opened text, closed text DEFAULT NULL) RETURNS void LANGUAGE sql AS $$
  INSERT INTO focus_orders (restaurant_id, business_date, focus_check_id, opened_at_local, closed_at_local) VALUES ('82600000-0000-0000-0000-0000000000d1', d, chk, opened, closed);
  INSERT INTO focus_order_items (restaurant_id, business_date, focus_check_id, item_key, name, price) VALUES ('82600000-0000-0000-0000-0000000000d1', d, chk, 'i1', 'Test Pretzel', 20) $$;
CREATE FUNCTION pg_temp.nodays() RETURNS text LANGUAGE sql AS $$
  SELECT string_agg(to_char(sale_date, 'MM-DD') || '/' || split_part(external_order_id, '-', 4), ',' ORDER BY sale_date, external_order_id)
  FROM unified_sales WHERE restaurant_id = '82600000-0000-0000-0000-0000000000d1' AND item_type = 'sale' $$;
SELECT pg_temp.nofile('2026-03-02', '1', '03/02/2026 09:00:00');
SELECT pg_temp.nofile('2026-03-02', '2', '03/02/2026 10:00:00');
SELECT _sync_focus_transactions_to_unified_sales_impl('82600000-0000-0000-0000-0000000000d1', '2026-03-02', '2026-03-02');
SELECT is(pg_temp.nodays(), '03-02/1,03-02/2', 'a store with no close time keeps its sales');
SELECT pg_temp.nofile('2026-03-09', '2', '03/02/2026 10:00:00');
SELECT _sync_focus_transactions_to_unified_sales_impl('82600000-0000-0000-0000-0000000000d1', '2026-03-09', '2026-03-09');
SELECT is(pg_temp.nodays(), '03-02/1,03-09/2', 'a check that repeats counts one time, in the last file');
SELECT is((repair_pos_import('82600000-0000-0000-0000-0000000000d1')->>'focus_no_close_times')::boolean, true, 'the preview of the repair names such a store');
SELECT pg_temp.nofile('2026-03-20', '5', '03/20/2026 10:00:00', '03/20/2026 10:10:00');
SELECT _sync_focus_transactions_to_unified_sales_impl('82600000-0000-0000-0000-0000000000d1', '2026-03-20', '2026-03-20');
SELECT is(pg_temp.nodays(), '03-20/5', 'after the first close time, the normal rule also applies to the earlier days');

-- Speed: 9,000 checks
INSERT INTO focus_orders (restaurant_id, business_date, focus_check_id, opened_at_local, closed_at_local)
SELECT '82600000-0000-0000-0000-0000000000b1', '2026-04-01'::date + g / 200, 'n' || g, to_char('2026-04-01'::timestamp + (g / 200) * interval '1 day' + (g % 200) * interval '7 minutes', 'MM/DD/YYYY HH24:MI:SS'),
  to_char('2026-04-01'::timestamp + (g / 200) * interval '1 day' + (g % 200) * interval '7 minutes' + interval '5 minutes', 'MM/DD/YYYY HH24:MI:SS') FROM generate_series(0, 8999) g;
SET LOCAL statement_timeout = '2s';
SELECT is((SELECT count(*)::int FROM focus_check_statuses('82600000-0000-0000-0000-0000000000b1', NULL, NULL) WHERE status = 'counted'), 9000, 'the status of 9,000 checks takes less than 2 seconds');
SET LOCAL statement_timeout = 0;

SELECT * FROM finish();
ROLLBACK;
