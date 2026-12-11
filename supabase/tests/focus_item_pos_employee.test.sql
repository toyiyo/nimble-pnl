-- Tests for the POS login columns and the owner backfill columns
-- Migration: 20261210120000_focus_item_pos_employee.sql
--
-- Test plan (14 tests):
--  1-4   focus_order_items has pos_employee_id and pos_employee_name (text)
--  5-8   both login columns are nullable and have no default
--  9-14  focus_connections has owner_backfill_cursor (int, NOT NULL, DEFAULT 0)
--        and owner_backfill_done (boolean, NOT NULL, DEFAULT false)

BEGIN;
SELECT plan(14);

SELECT has_column('public', 'focus_order_items', 'pos_employee_id',
  'focus_order_items has pos_employee_id');
SELECT col_type_is('public', 'focus_order_items', 'pos_employee_id', 'text',
  'pos_employee_id is text');
SELECT has_column('public', 'focus_order_items', 'pos_employee_name',
  'focus_order_items has pos_employee_name');
SELECT col_type_is('public', 'focus_order_items', 'pos_employee_name', 'text',
  'pos_employee_name is text');
SELECT col_is_null('public', 'focus_order_items', 'pos_employee_id',
  'pos_employee_id is nullable');
SELECT col_is_null('public', 'focus_order_items', 'pos_employee_name',
  'pos_employee_name is nullable');
SELECT col_hasnt_default('public', 'focus_order_items', 'pos_employee_id',
  'pos_employee_id has no default');
SELECT col_hasnt_default('public', 'focus_order_items', 'pos_employee_name',
  'pos_employee_name has no default');

SELECT col_type_is('public', 'focus_connections', 'owner_backfill_cursor', 'integer',
  'owner_backfill_cursor is integer');
SELECT col_not_null('public', 'focus_connections', 'owner_backfill_cursor',
  'owner_backfill_cursor is NOT NULL');
SELECT col_default_is('public', 'focus_connections', 'owner_backfill_cursor', '0',
  'owner_backfill_cursor defaults to 0');
SELECT col_type_is('public', 'focus_connections', 'owner_backfill_done', 'boolean',
  'owner_backfill_done is boolean');
SELECT col_not_null('public', 'focus_connections', 'owner_backfill_done',
  'owner_backfill_done is NOT NULL');
SELECT col_default_is('public', 'focus_connections', 'owner_backfill_done', 'false',
  'owner_backfill_done defaults to false');

SELECT * FROM finish();
ROLLBACK;
