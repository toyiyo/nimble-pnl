-- Tests for Toast refunds, tip refunds, service charges and void orders. Invented data only.
-- Criteria: docs/accounting/packages/02-sales.md
BEGIN;
SELECT plan(21);
SET LOCAL role TO postgres;

INSERT INTO auth.users (id, email) VALUES ('82800000-0000-0000-0000-000000000001', 'refund-owner@example.com'), ('82800000-0000-0000-0000-000000000002', 'refund-outsider@example.com'), ('82800000-0000-0000-0000-000000000003', 'refund-staff@example.com');
INSERT INTO restaurants (id, name, timezone) VALUES ('82800000-0000-0000-0000-0000000000a1', 'Import Test', 'America/Chicago'), ('82800000-0000-0000-0000-0000000000b1', 'Import Test B', 'America/Chicago');
INSERT INTO user_restaurants (user_id, restaurant_id, role) VALUES ('82800000-0000-0000-0000-000000000001', '82800000-0000-0000-0000-0000000000a1', 'owner'), ('82800000-0000-0000-0000-000000000002', '82800000-0000-0000-0000-0000000000b1', 'owner'), ('82800000-0000-0000-0000-000000000003', '82800000-0000-0000-0000-0000000000a1', 'staff')
ON CONFLICT (user_id, restaurant_id) DO UPDATE SET role = EXCLUDED.role;

INSERT INTO toast_orders (restaurant_id, toast_order_guid, toast_restaurant_guid, order_date, total_amount, tax_amount, raw_json) VALUES
  ('82800000-0000-0000-0000-0000000000a1', 'o1', 'g', '2026-03-02', 58, 0, '{"checks":[{"appliedServiceCharges":[{"guid":"s1","name":"Large Party","chargeAmount":8.00}]},{"voided":true,"appliedServiceCharges":[{"chargeAmount":5.00}]}]}');
INSERT INTO toast_payments (restaurant_id, toast_payment_guid, toast_order_guid, payment_type, amount, tip_amount, payment_date, payment_status, raw_json) VALUES
  ('82800000-0000-0000-0000-0000000000a1', 'p1', 'o1', 'CREDIT', 50.00, 6.00, '2026-03-02', 'CAPTURED', '{"refundStatus":"FULL","refund":{"refundAmount":50.00,"tipRefundAmount":6.00}}'),
  ('82800000-0000-0000-0000-0000000000a1', 'p2', 'o1', 'CREDIT', 40.00, 4.00, '2026-03-02', NULL, '{"refundStatus":"PARTIAL","refund":{"refundAmount":6.36}}');
CREATE FUNCTION pg_temp.amt(ext text) RETURNS numeric LANGUAGE sql AS $$
  SELECT total_price FROM unified_sales WHERE restaurant_id = '82800000-0000-0000-0000-0000000000a1' AND external_item_id = ext $$;
SELECT sync_toast_to_unified_sales('82800000-0000-0000-0000-0000000000a1', '2026-03-01', '2026-03-03');
SELECT is(pg_temp.amt('p1_refund'), -50.00, 'a payment of 50.00 with a FULL refund of 50.00 gives a refund row of -50.00');
SELECT is(pg_temp.amt('p2_refund'), -6.36, 'a partial refund is in dollars');
SELECT is(pg_temp.amt('p1_tip_refund'), -6.00, 'a tip refund reduces the tips, not the sales');
SELECT is(pg_temp.amt('p2_tip'), 4.00, 'a tip counts when the payment has no status');
SELECT is(pg_temp.amt('o1_service_charge'), 8.00, 'the service charge of the check arrives');
SELECT is((SELECT sum(amount) FROM pos_sales_day_tenders('82800000-0000-0000-0000-0000000000a1', '2026-03-02', 'toast')), 37.64, 'the card money is the payments and tips less the refunds');
SELECT is((SELECT sum(amount) FROM pos_sales_day_facts('82800000-0000-0000-0000-0000000000a1', '2026-03-02', 'toast') WHERE kind = 'tip'), 4.00, 'the tips owed are the tips less the tip refund');
DELETE FROM unified_sales WHERE restaurant_id = '82800000-0000-0000-0000-0000000000a1';
SELECT sync_toast_to_unified_sales('82800000-0000-0000-0000-0000000000a1');
SELECT is(pg_temp.amt('p1_refund'), -50.00, 'the function for all days also uses dollars');
SELECT is(pg_temp.amt('p1_tip_refund'), -6.00, 'and it also writes the tip refund');
UPDATE toast_payments SET raw_json = '{"refundStatus":"NONE"}' WHERE restaurant_id = '82800000-0000-0000-0000-0000000000a1' AND toast_payment_guid = 'p1';
UPDATE toast_orders SET raw_json = '{"checks":[]}' WHERE restaurant_id = '82800000-0000-0000-0000-0000000000a1';
SELECT sync_toast_to_unified_sales('82800000-0000-0000-0000-0000000000a1', '2026-03-01', '2026-03-03');
SELECT ok(pg_temp.amt('p1_refund') IS NULL AND pg_temp.amt('p1_tip_refund') IS NULL AND pg_temp.amt('o1_service_charge') IS NULL, 'rows with no source go away');

-- An order that is void, with items that are not marked void
INSERT INTO toast_orders (restaurant_id, toast_order_guid, toast_restaurant_guid, order_date, total_amount, tax_amount, raw_json) VALUES ('82800000-0000-0000-0000-0000000000a1', 'o2', 'g', '2026-03-03', 9, 1, '{}');
INSERT INTO toast_order_items (restaurant_id, toast_order_id, toast_item_guid, toast_order_guid, item_name, quantity, unit_price, total_price, is_voided)
SELECT '82800000-0000-0000-0000-0000000000a1', id, 'it2', 'o2', 'Pretzel', 1, 8, 8, false FROM toast_orders WHERE toast_order_guid = 'o2';
SELECT sync_toast_to_unified_sales('82800000-0000-0000-0000-0000000000a1', '2026-03-03', '2026-03-03');
SELECT is(pg_temp.amt('it2'), 8.00, 'the item of a normal order counts');
UPDATE toast_orders SET raw_json = '{"voided": true}' WHERE toast_order_guid = 'o2';
SELECT sync_toast_to_unified_sales('82800000-0000-0000-0000-0000000000a1', '2026-03-03', '2026-03-03');
SELECT ok(pg_temp.amt('it2') IS NULL AND pg_temp.amt('o2_tax') IS NULL, 'the items and the tax of a void order do not count');

-- The check that proves the unit, and the repair of old rows
UPDATE toast_payments SET raw_json = '{"refundStatus":"FULL","refund":{"refundAmount":50.00}}' WHERE restaurant_id = '82800000-0000-0000-0000-0000000000a1' AND toast_payment_guid = 'p1';
SELECT sync_toast_to_unified_sales('82800000-0000-0000-0000-0000000000a1', '2026-03-01', '2026-03-03');
SELECT set_config('request.jwt.claims', '{"sub":"82800000-0000-0000-0000-000000000001","role":"authenticated"}', true);

SELECT is((SELECT count(*)::int FROM get_toast_refund_differences('82800000-0000-0000-0000-0000000000a1', '2026-03-01', '2026-03-31')), 0, 'correct refunds are not on the list');
UPDATE unified_sales SET total_price = -0.50, unit_price = -0.50 WHERE restaurant_id = '82800000-0000-0000-0000-0000000000a1' AND external_item_id = 'p1_refund';
SELECT is((SELECT problem || ':' || booked_amount || ':' || refund_amount FROM get_toast_refund_differences('82800000-0000-0000-0000-0000000000a1', '2026-03-01', '2026-03-31')), 'booked_amount:0.50:50.00', 'an old refund that is 100 times too small is on the list');
SELECT is((repair_pos_import('82800000-0000-0000-0000-0000000000a1')->>'toast_refunds')::int, 1, 'the preview counts it');
SELECT is(pg_temp.amt('p1_refund'), -0.50, 'the preview changes nothing');
SELECT is(repair_pos_import('82800000-0000-0000-0000-0000000000a1', true, '2000-01-01', repair_pos_import('82800000-0000-0000-0000-0000000000a1')->>'preview_token')->>'changed', 'true', 'the confirm argument makes the change');
SELECT is(pg_temp.amt('p1_refund'), -50.00, 'the old refund is correct');
-- The preview shows each change, not only the refunds
DELETE FROM unified_sales WHERE restaurant_id = '82800000-0000-0000-0000-0000000000a1' AND external_item_id = 'p2_tip';
SELECT is(repair_pos_import('82800000-0000-0000-0000-0000000000a1')->'changes'->'toast tip', '{"before": 0.00, "after": 4.00}'::jsonb || jsonb_build_object('before', (SELECT COALESCE(sum(total_price), 0) FROM unified_sales WHERE restaurant_id = '82800000-0000-0000-0000-0000000000a1' AND item_type = 'tip'), 'after', (SELECT COALESCE(sum(total_price), 0) + 4 FROM unified_sales WHERE restaurant_id = '82800000-0000-0000-0000-0000000000a1' AND item_type = 'tip')), 'the preview shows a tip that is missing');
SELECT is(pg_temp.amt('p2_tip'), NULL, 'the preview leaves the row out');
UPDATE toast_payments SET raw_json = '{"refundStatus":"FULL","refund":{"refundAmount":5000}}' WHERE restaurant_id = '82800000-0000-0000-0000-0000000000a1' AND toast_payment_guid = 'p1';
SELECT ok(EXISTS (SELECT 1 FROM get_toast_refund_differences('82800000-0000-0000-0000-0000000000a1', '2026-03-01', '2026-03-31') WHERE problem = 'full_refund_is_not_the_payment'), 'a FULL refund that is not the payment is on the list');

SELECT * FROM finish();
ROLLBACK;
