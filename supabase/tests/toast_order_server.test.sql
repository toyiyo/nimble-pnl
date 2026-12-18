-- ============================================================================
-- Tests for the Toast order server schema (task 1):
--   20261217120000_toast_orders_server_guid.sql
--   20261217120100_toast_employees.sql
-- ============================================================================

BEGIN;
SELECT plan(14);

-- Fixtures
INSERT INTO auth.users (id, email) VALUES
  ('e8000000-0000-0000-0000-0000000000a1', 'tos-manager@example.test'),
  ('e8000000-0000-0000-0000-0000000000a2', 'tos-kiosk@example.test')
ON CONFLICT (id) DO NOTHING;

INSERT INTO restaurants (id, name) VALUES
  ('e8000000-0000-0000-0000-000000000001', 'Toast Order Server Test')
ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name;

INSERT INTO user_restaurants (user_id, restaurant_id, role) VALUES
  ('e8000000-0000-0000-0000-0000000000a1', 'e8000000-0000-0000-0000-000000000001', 'manager'),
  ('e8000000-0000-0000-0000-0000000000a2', 'e8000000-0000-0000-0000-000000000001', 'kiosk')
ON CONFLICT (user_id, restaurant_id) DO UPDATE SET role = EXCLUDED.role;

INSERT INTO toast_orders (id, restaurant_id, toast_order_guid, toast_restaurant_guid, order_date, raw_json) VALUES
  ('e8000000-0000-0000-0000-000000000101', 'e8000000-0000-0000-0000-000000000001', 'o-1', 'r-1', '2026-12-01', '{"server":{"guid":"g-1"}}'),
  ('e8000000-0000-0000-0000-000000000102', 'e8000000-0000-0000-0000-000000000001', 'o-2', 'r-1', '2026-12-01', '{"server":{"guid":""}}'),
  ('e8000000-0000-0000-0000-000000000103', 'e8000000-0000-0000-0000-000000000001', 'o-3', 'r-1', '2026-12-01', '{}'),
  ('e8000000-0000-0000-0000-000000000104', 'e8000000-0000-0000-0000-000000000001', 'o-4', 'r-1', '2026-12-01', '{"voided":true}'),
  ('e8000000-0000-0000-0000-000000000105', 'e8000000-0000-0000-0000-000000000001', 'o-5', 'r-1', '2026-12-01', '{"deleted":true}');

INSERT INTO toast_connections (restaurant_id, client_id, client_secret_encrypted, toast_restaurant_guid)
VALUES ('e8000000-0000-0000-0000-000000000001', 'cid', 'secret', 'r-1');

-- D1 generated columns
SELECT is((SELECT server_guid FROM toast_orders WHERE toast_order_guid = 'o-1' AND restaurant_id = 'e8000000-0000-0000-0000-000000000001'),
  'g-1', 'server_guid reads server.guid');
SELECT is((SELECT server_guid FROM toast_orders WHERE toast_order_guid = 'o-2' AND restaurant_id = 'e8000000-0000-0000-0000-000000000001'),
  NULL, 'server_guid is NULL for an empty guid');
SELECT is((SELECT server_guid FROM toast_orders WHERE toast_order_guid = 'o-3' AND restaurant_id = 'e8000000-0000-0000-0000-000000000001'),
  NULL, 'server_guid is NULL for an empty object');
SELECT is((SELECT order_voided FROM toast_orders WHERE toast_order_guid = 'o-4' AND restaurant_id = 'e8000000-0000-0000-0000-000000000001'),
  true, 'order_voided is true for voided');
SELECT is((SELECT order_voided FROM toast_orders WHERE toast_order_guid = 'o-5' AND restaurant_id = 'e8000000-0000-0000-0000-000000000001'),
  true, 'order_voided is true for deleted');
SELECT is((SELECT order_voided FROM toast_orders WHERE toast_order_guid = 'o-3' AND restaurant_id = 'e8000000-0000-0000-0000-000000000001'),
  false, 'order_voided is false for an empty object');

-- D2 CHECK
SELECT throws_ok(
  $$INSERT INTO toast_employees (restaurant_id, toast_employee_guid, display_name)
    VALUES ('e8000000-0000-0000-0000-000000000001', 'emp-bad', '')$$,
  '23514', NULL, 'an empty display_name fails the CHECK');

INSERT INTO toast_employees (restaurant_id, toast_employee_guid, display_name)
VALUES ('e8000000-0000-0000-0000-000000000001', 'emp-1', 'Ana Lopez');

-- D3 status CHECK
SELECT throws_ok(
  $$UPDATE toast_connections SET employees_sync_status = 'bad'
    WHERE restaurant_id = 'e8000000-0000-0000-0000-000000000001'$$,
  '23514', NULL, 'a bad employees_sync_status fails the CHECK');

-- RLS
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claims = '{"sub":"e8000000-0000-0000-0000-0000000000a2","role":"authenticated"}';
SELECT is((SELECT count(*) FROM toast_employees), 0::bigint, 'a kiosk member sees no names');

SET LOCAL request.jwt.claims = '{"sub":"e8000000-0000-0000-0000-0000000000a1","role":"authenticated"}';
SELECT is((SELECT count(*) FROM toast_employees), 1::bigint, 'a manager sees the names');

SELECT throws_ok(
  $$INSERT INTO toast_employees (restaurant_id, toast_employee_guid, display_name)
    VALUES ('e8000000-0000-0000-0000-000000000001', 'emp-2', 'Bo')$$,
  '42501', NULL, 'authenticated cannot insert');
SELECT throws_ok(
  $$UPDATE toast_employees SET display_name = 'X'$$,
  '42501', NULL, 'authenticated cannot update');
SELECT throws_ok(
  $$DELETE FROM toast_employees$$,
  '42501', NULL, 'authenticated cannot delete');

RESET ROLE;
SELECT has_column('public', 'toast_connections', 'employees_synced_at', 'employees_synced_at exists');

SELECT * FROM finish();
ROLLBACK;
