-- ============================================================================
-- Tests for 20261208000000_archived_tip_split_lock.sql
--
-- An archived (payroll-locked) tip split and its items are read-only.
-- A cascade from a restaurant or employee delete stays allowed.
-- ============================================================================

BEGIN;
SELECT plan(16);

INSERT INTO restaurants (id, name) VALUES
  ('e2000000-0000-0000-0000-000000000001', 'Archived Lock Test Restaurant'),
  ('e2000000-0000-0000-0000-000000000002', 'Archived Lock Cascade Restaurant')
ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name;

INSERT INTO employees (id, restaurant_id, name, position, status, compensation_type, hourly_rate)
VALUES
  ('e2000000-0000-0000-0000-000000000010', 'e2000000-0000-0000-0000-000000000001',
   'Lock Server A', 'Server', 'active', 'hourly', 1000),
  ('e2000000-0000-0000-0000-000000000011', 'e2000000-0000-0000-0000-000000000001',
   'Lock Server B', 'Server', 'active', 'hourly', 1000),
  ('e2000000-0000-0000-0000-000000000012', 'e2000000-0000-0000-0000-000000000001',
   'Lock Server C', 'Server', 'active', 'hourly', 1000),
  ('e2000000-0000-0000-0000-000000000020', 'e2000000-0000-0000-0000-000000000002',
   'Cascade Server', 'Server', 'active', 'hourly', 1000);

INSERT INTO tip_splits (id, restaurant_id, split_date, total_amount, status)
VALUES
  ('e2000000-0000-0000-0000-000000000100', 'e2000000-0000-0000-0000-000000000001', '2026-12-01', 10000, 'approved'),
  ('e2000000-0000-0000-0000-000000000101', 'e2000000-0000-0000-0000-000000000001', '2026-12-02', 10000, 'approved'),
  ('e2000000-0000-0000-0000-000000000200', 'e2000000-0000-0000-0000-000000000002', '2026-12-01', 5000, 'archived');

-- Insert the items while the split is approved, then lock it.
INSERT INTO tip_split_items (tip_split_id, employee_id, amount, hours_worked)
VALUES
  ('e2000000-0000-0000-0000-000000000100', 'e2000000-0000-0000-0000-000000000010', 6000, 6),
  ('e2000000-0000-0000-0000-000000000100', 'e2000000-0000-0000-0000-000000000012', 4000, 4),
  ('e2000000-0000-0000-0000-000000000101', 'e2000000-0000-0000-0000-000000000010', 10000, 8);
SELECT lives_ok(
  $$ UPDATE tip_splits SET status = 'archived' WHERE id = 'e2000000-0000-0000-0000-000000000100' $$,
  'an approved split can be locked (approved -> archived)'
);

-- ---------------------------------------------------------------------------
-- 1. tip_splits
-- ---------------------------------------------------------------------------
SELECT throws_ok(
  $$ UPDATE tip_splits SET total_amount = 1 WHERE id = 'e2000000-0000-0000-0000-000000000100' $$,
  'P0001', NULL,
  'an archived split cannot change its amount'
);
SELECT throws_ok(
  $$ UPDATE tip_splits SET notes = 'late note' WHERE id = 'e2000000-0000-0000-0000-000000000100' $$,
  'P0001', NULL,
  'an archived split cannot change its notes'
);
SELECT throws_ok(
  $$ UPDATE tip_splits SET status = 'draft' WHERE id = 'e2000000-0000-0000-0000-000000000100' $$,
  'P0001', NULL,
  'an archived split cannot go back to draft'
);
SELECT throws_ok(
  $$ DELETE FROM tip_splits WHERE id = 'e2000000-0000-0000-0000-000000000100' $$,
  'P0001', NULL,
  'an archived split cannot be deleted'
);
SELECT lives_ok(
  $$ UPDATE tip_splits SET notes = 'open note' WHERE id = 'e2000000-0000-0000-0000-000000000101' $$,
  'an approved split can still change'
);

-- ---------------------------------------------------------------------------
-- 2. tip_split_items
-- ---------------------------------------------------------------------------
SELECT throws_ok(
  $$ INSERT INTO tip_split_items (tip_split_id, employee_id, amount)
     VALUES ('e2000000-0000-0000-0000-000000000100', 'e2000000-0000-0000-0000-000000000011', 500) $$,
  'P0001', NULL,
  'no item can be added to an archived split'
);
SELECT throws_ok(
  $$ UPDATE tip_split_items SET amount = 1
     WHERE tip_split_id = 'e2000000-0000-0000-0000-000000000100' $$,
  'P0001', NULL,
  'an item of an archived split cannot change'
);
SELECT throws_ok(
  $$ UPDATE tip_split_items SET tip_split_id = 'e2000000-0000-0000-0000-000000000100'
     WHERE tip_split_id = 'e2000000-0000-0000-0000-000000000101' $$,
  'P0001', NULL,
  'an item cannot move into an archived split'
);
SELECT throws_ok(
  $$ DELETE FROM tip_split_items WHERE tip_split_id = 'e2000000-0000-0000-0000-000000000100' $$,
  'P0001', NULL,
  'an item of an archived split cannot be deleted'
);
SELECT lives_ok(
  $$ UPDATE tip_split_items SET amount = 9000
     WHERE tip_split_id = 'e2000000-0000-0000-0000-000000000101' $$,
  'an item of an approved split can still change'
);
SELECT is(
  (SELECT count(*)::int FROM tip_split_items WHERE tip_split_id = 'e2000000-0000-0000-0000-000000000100'),
  2,
  'the archived split keeps its items'
);

-- ---------------------------------------------------------------------------
-- 3. Cascades stay allowed
-- ---------------------------------------------------------------------------
SELECT lives_ok(
  $$ DELETE FROM employees WHERE id = 'e2000000-0000-0000-0000-000000000012' $$,
  'an employee delete cascades to the items of an archived split'
);
SELECT is(
  (SELECT count(*)::int FROM tip_split_items WHERE tip_split_id = 'e2000000-0000-0000-0000-000000000100'),
  1,
  'the cascade removed only the item of the deleted employee'
);

-- Give the cascade restaurant one item on its archived split. The fixture
-- turns off the guard for this one insert.
ALTER TABLE tip_split_items DISABLE TRIGGER tip_split_items_guard_archived;
INSERT INTO tip_split_items (tip_split_id, employee_id, amount)
VALUES ('e2000000-0000-0000-0000-000000000200', 'e2000000-0000-0000-0000-000000000020', 5000);
ALTER TABLE tip_split_items ENABLE TRIGGER tip_split_items_guard_archived;

SELECT lives_ok(
  $$ DELETE FROM restaurants WHERE id = 'e2000000-0000-0000-0000-000000000002' $$,
  'a restaurant delete cascades to its archived split and the items'
);
SELECT is(
  (SELECT count(*)::int FROM tip_splits WHERE id = 'e2000000-0000-0000-0000-000000000200'),
  0,
  'the cascade removed the archived split'
);

SELECT * FROM finish();
ROLLBACK;
