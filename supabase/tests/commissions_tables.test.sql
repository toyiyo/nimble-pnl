-- ============================================================================
-- Tests for 20261215120000_commissions_tables.sql
--
-- 1. public.commission_item_key: the match key for an item name.
-- 2. commission_rules: columns, CHECKs, generated item_key, RLS, the
--    key-column trigger, no DELETE, and the upsert on conflict.
-- 3. pos_employee_links: the same rules, plus the employee must be in the
--    same restaurant.
-- ============================================================================

BEGIN;
SELECT plan(62);

-- ---------------------------------------------------------------------------
-- Fixtures
-- ---------------------------------------------------------------------------
INSERT INTO auth.users (id, email) VALUES
  ('e7000000-0000-0000-0000-0000000000a1', 'commissions-owner@example.test'),
  ('e7000000-0000-0000-0000-0000000000a2', 'commissions-manager@example.test'),
  ('e7000000-0000-0000-0000-0000000000a3', 'commissions-accountant@example.test'),
  ('e7000000-0000-0000-0000-0000000000a4', 'commissions-chef@example.test'),
  ('e7000000-0000-0000-0000-0000000000a5', 'commissions-other-owner@example.test')
ON CONFLICT (id) DO NOTHING;

INSERT INTO restaurants (id, name) VALUES
  ('e7000000-0000-0000-0000-000000000001', 'Commissions Test Restaurant'),
  ('e7000000-0000-0000-0000-000000000002', 'Commissions Other Restaurant')
ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name;

INSERT INTO user_restaurants (user_id, restaurant_id, role) VALUES
  ('e7000000-0000-0000-0000-0000000000a1', 'e7000000-0000-0000-0000-000000000001', 'owner'),
  ('e7000000-0000-0000-0000-0000000000a2', 'e7000000-0000-0000-0000-000000000001', 'manager'),
  ('e7000000-0000-0000-0000-0000000000a3', 'e7000000-0000-0000-0000-000000000001', 'collaborator_accountant'),
  ('e7000000-0000-0000-0000-0000000000a4', 'e7000000-0000-0000-0000-000000000001', 'chef'),
  ('e7000000-0000-0000-0000-0000000000a5', 'e7000000-0000-0000-0000-000000000002', 'owner')
ON CONFLICT (user_id, restaurant_id) DO UPDATE SET role = EXCLUDED.role;

INSERT INTO employees (id, restaurant_id, name, position, status, compensation_type, hourly_rate)
VALUES
  ('e7000000-0000-0000-0000-000000000010', 'e7000000-0000-0000-0000-000000000001',
   'Commission Server', 'Server', 'active', 'hourly', 1000),
  ('e7000000-0000-0000-0000-000000000011', 'e7000000-0000-0000-0000-000000000001',
   'Second Server', 'Server', 'active', 'hourly', 1000),
  ('e7000000-0000-0000-0000-000000000020', 'e7000000-0000-0000-0000-000000000002',
   'Other Restaurant Server', 'Server', 'active', 'hourly', 1000);

-- ---------------------------------------------------------------------------
-- 1. commission_item_key
-- ---------------------------------------------------------------------------
SELECT has_function('public', 'commission_item_key', ARRAY['text'],
  'commission_item_key(text) exists');

SELECT is(
  (SELECT provolatile::text FROM pg_proc WHERE oid = 'public.commission_item_key(text)'::regprocedure),
  'i',
  'commission_item_key is IMMUTABLE'
);

SELECT is(
  public.commission_item_key(E'  Grilled   SALMON\t Plate  '),
  'grilled salmon plate',
  'commission_item_key trims, lowers, and collapses inner white space'
);

-- ---------------------------------------------------------------------------
-- 2. Structure
-- ---------------------------------------------------------------------------
SELECT has_table('public', 'commission_rules', 'commission_rules exists');
SELECT has_table('public', 'pos_employee_links', 'pos_employee_links exists');

SELECT columns_are('public', 'commission_rules', ARRAY[
  'id', 'restaurant_id', 'item_name', 'item_key', 'rate_type', 'rate',
  'effective_from', 'created_by', 'updated_by', 'created_at', 'updated_at'
], 'commission_rules has the D1 columns');

SELECT columns_are('public', 'pos_employee_links', ARRAY[
  'id', 'restaurant_id', 'pos_system', 'pos_employee_id', 'pos_employee_name',
  'employee_id', 'earns_commission', 'effective_from',
  'created_by', 'updated_by', 'created_at', 'updated_at'
], 'pos_employee_links has the D2 columns');

SELECT is(
  (SELECT attgenerated::text FROM pg_attribute
   WHERE attrelid = 'public.commission_rules'::regclass AND attname = 'item_key'),
  's',
  'commission_rules.item_key is a stored generated column'
);

SELECT col_type_is('public', 'commission_rules', 'rate', 'numeric(10,3)',
  'commission_rules.rate is numeric(10,3)');

SELECT ok(
  EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.commission_rules'::regclass AND contype = 'u'
      AND pg_get_constraintdef(oid) = 'UNIQUE (restaurant_id, item_key, effective_from)'
  ),
  'commission_rules is UNIQUE on (restaurant_id, item_key, effective_from)'
);

SELECT ok(
  EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.pos_employee_links'::regclass AND contype = 'u'
      AND pg_get_constraintdef(oid) = 'UNIQUE (restaurant_id, pos_system, pos_employee_id, effective_from)'
  ),
  'pos_employee_links is UNIQUE on (restaurant_id, pos_system, pos_employee_id, effective_from)'
);

SELECT ok(
  EXISTS (
    SELECT 1 FROM pg_index i
    JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = i.indkey[0]
    WHERE i.indrelid = 'public.pos_employee_links'::regclass
      AND a.attname = 'employee_id'
  ),
  'pos_employee_links has an index that starts with employee_id'
);

SELECT ok(
  (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.commission_rules'::regclass),
  'RLS is enabled on commission_rules'
);
SELECT ok(
  (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.pos_employee_links'::regclass),
  'RLS is enabled on pos_employee_links'
);

SELECT policies_are('public', 'commission_rules', ARRAY[
  'Payroll viewers can view commission rules',
  'Payroll editors can insert commission rules',
  'Payroll editors can update commission rules', 'tax_preparer_no_access'
], 'commission_rules has SELECT, INSERT and UPDATE policies only (no DELETE)');

SELECT policies_are('public', 'pos_employee_links', ARRAY[
  'Payroll viewers can view POS employee links',
  'Payroll editors can insert POS employee links',
  'Payroll editors can update POS employee links', 'tax_preparer_no_access'
], 'pos_employee_links has SELECT, INSERT and UPDATE policies only (no DELETE)');

-- Grants
SELECT ok(NOT has_table_privilege('anon', 'public.commission_rules', 'SELECT'),
  'anon cannot read commission_rules');
SELECT ok(NOT has_table_privilege('anon', 'public.pos_employee_links', 'SELECT'),
  'anon cannot read pos_employee_links');
SELECT ok(has_table_privilege('authenticated', 'public.commission_rules', 'SELECT,INSERT,UPDATE'),
  'authenticated has SELECT, INSERT, UPDATE on commission_rules');
SELECT ok(NOT has_table_privilege('authenticated', 'public.commission_rules', 'DELETE'),
  'authenticated has no DELETE on commission_rules');
SELECT ok(NOT has_table_privilege('authenticated', 'public.pos_employee_links', 'DELETE'),
  'authenticated has no DELETE on pos_employee_links');

-- ---------------------------------------------------------------------------
-- 3. CHECK constraints (as the table owner, so RLS does not apply)
-- ---------------------------------------------------------------------------
SELECT throws_ok(
  $$INSERT INTO commission_rules (restaurant_id, item_name, rate_type, rate, effective_from)
    VALUES ('e7000000-0000-0000-0000-000000000001', 'Wine', 'flat', 0, '2026-01-01')$$,
  '23514', NULL, 'a flat rate of 0 fails the CHECK');
SELECT throws_ok(
  $$INSERT INTO commission_rules (restaurant_id, item_name, rate_type, rate, effective_from)
    VALUES ('e7000000-0000-0000-0000-000000000001', 'Wine', 'flat', 1000.001, '2026-01-01')$$,
  '23514', NULL, 'a flat rate over 1000 fails the CHECK');
SELECT throws_ok(
  $$INSERT INTO commission_rules (restaurant_id, item_name, rate_type, rate, effective_from)
    VALUES ('e7000000-0000-0000-0000-000000000001', 'Wine', 'percent', 100.5, '2026-01-01')$$,
  '23514', NULL, 'a percent rate over 100 fails the CHECK');
SELECT throws_ok(
  $$INSERT INTO commission_rules (restaurant_id, item_name, rate_type, rate, effective_from)
    VALUES ('e7000000-0000-0000-0000-000000000001', 'Wine', 'off', 5, '2026-01-01')$$,
  '23514', NULL, 'an off rule with a rate other than 0 fails the CHECK');
SELECT throws_ok(
  $$INSERT INTO commission_rules (restaurant_id, item_name, rate_type, rate, effective_from)
    VALUES ('e7000000-0000-0000-0000-000000000001', 'Wine', 'bonus', 5, '2026-01-01')$$,
  '23514', NULL, 'an unknown rate_type fails the CHECK');
SELECT throws_ok(
  $$INSERT INTO commission_rules (restaurant_id, item_name, rate_type, rate, effective_from)
    VALUES ('e7000000-0000-0000-0000-000000000001', '   ', 'flat', 1, '2026-01-01')$$,
  '23514', NULL, 'a blank item_name fails the CHECK');
SELECT throws_ok(
  $$INSERT INTO commission_rules (restaurant_id, item_name, rate_type, rate, effective_from)
    VALUES ('e7000000-0000-0000-0000-000000000001', repeat('x', 201), 'flat', 1, '2026-01-01')$$,
  '23514', NULL, 'an item_name over 200 characters fails the CHECK');
SELECT throws_ok(
  $$INSERT INTO pos_employee_links (restaurant_id, pos_system, pos_employee_id, effective_from)
    VALUES ('e7000000-0000-0000-0000-000000000001', 'square', '42', '-infinity')$$,
  '23514', NULL, 'a pos_system other than focus or toast fails the CHECK');
SELECT lives_ok(
  $$INSERT INTO pos_employee_links (restaurant_id, pos_system, pos_employee_id, effective_from)
    VALUES ('e7000000-0000-0000-0000-000000000001', 'toast', 'toast-guid-1', '-infinity')$$,
  'a pos_system of toast is allowed');
SELECT throws_ok(
  $$INSERT INTO pos_employee_links (restaurant_id, pos_system, pos_employee_id, effective_from)
    VALUES ('e7000000-0000-0000-0000-000000000001', 'focus', repeat('9', 101), '-infinity')$$,
  '23514', NULL, 'a pos_employee_id over 100 characters fails the CHECK');
SELECT throws_ok(
  $$INSERT INTO pos_employee_links (restaurant_id, pos_system, pos_employee_id, pos_employee_name, effective_from)
    VALUES ('e7000000-0000-0000-0000-000000000001', 'focus', '42', repeat('N', 201), '-infinity')$$,
  '23514', NULL, 'a pos_employee_name over 200 characters fails the CHECK');

-- ---------------------------------------------------------------------------
-- 4. commission_rules as an owner
-- ---------------------------------------------------------------------------
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claims = '{"sub":"e7000000-0000-0000-0000-0000000000a1","role":"authenticated"}';

SELECT lives_ok(
  $$INSERT INTO commission_rules (id, restaurant_id, item_name, rate_type, rate, effective_from)
    VALUES ('e7000000-0000-0000-0000-000000000100', 'e7000000-0000-0000-0000-000000000001',
            '  Grilled   Salmon ', 'flat', 2.5, '2026-01-01')$$,
  'an owner can insert a commission rule');

SELECT is(
  (SELECT item_key FROM commission_rules WHERE id = 'e7000000-0000-0000-0000-000000000100'),
  'grilled salmon',
  'item_key collapses the spaces of item_name'
);

SELECT is(
  (SELECT created_by::text || '|' || updated_by::text FROM commission_rules
   WHERE id = 'e7000000-0000-0000-0000-000000000100'),
  'e7000000-0000-0000-0000-0000000000a1|e7000000-0000-0000-0000-0000000000a1',
  'the trigger stamps created_by and updated_by with auth.uid()'
);

SELECT throws_ok(
  $$UPDATE commission_rules SET effective_from = '2026-02-01'
    WHERE id = 'e7000000-0000-0000-0000-000000000100'$$,
  '22023', NULL, 'the trigger rejects a change to effective_from');
SELECT throws_ok(
  $$UPDATE commission_rules SET item_name = 'Salmon Plate'
    WHERE id = 'e7000000-0000-0000-0000-000000000100'$$,
  '22023', NULL, 'the trigger rejects a change to item_name');
SELECT throws_ok(
  $$UPDATE commission_rules SET restaurant_id = 'e7000000-0000-0000-0000-000000000002'
    WHERE id = 'e7000000-0000-0000-0000-000000000100'$$,
  '22023', NULL, 'the trigger rejects a change to restaurant_id');

SELECT lives_ok(
  $$UPDATE commission_rules SET rate = 3 WHERE id = 'e7000000-0000-0000-0000-000000000100'$$,
  'an owner can change the rate of a version');

SELECT throws_ok(
  $$DELETE FROM commission_rules WHERE id = 'e7000000-0000-0000-0000-000000000100'$$,
  '42501', NULL, 'an owner cannot delete a commission rule');

-- ---------------------------------------------------------------------------
-- 5. commission_rules upsert as a manager
-- ---------------------------------------------------------------------------
SET LOCAL request.jwt.claims = '{"sub":"e7000000-0000-0000-0000-0000000000a2","role":"authenticated"}';

SELECT lives_ok(
  $$INSERT INTO commission_rules (restaurant_id, item_name, rate_type, rate, effective_from)
    VALUES ('e7000000-0000-0000-0000-000000000001', 'GRILLED SALMON', 'percent', 5, '2026-01-01')
    ON CONFLICT (restaurant_id, item_key, effective_from)
    DO UPDATE SET rate_type = EXCLUDED.rate_type, rate = EXCLUDED.rate$$,
  'a manager can upsert a commission rule on conflict');

SELECT is(
  (SELECT count(*) FROM commission_rules
   WHERE restaurant_id = 'e7000000-0000-0000-0000-000000000001' AND item_key = 'grilled salmon'),
  1::bigint,
  'the upsert replaces the version on the same date'
);

SELECT is(
  (SELECT rate_type || ' ' || rate::text || ' ' || updated_by::text || ' ' || created_by::text
   FROM commission_rules WHERE id = 'e7000000-0000-0000-0000-000000000100'),
  'percent 5.000 e7000000-0000-0000-0000-0000000000a2 e7000000-0000-0000-0000-0000000000a1',
  'the upsert changes the rate and updated_by, and keeps created_by'
);

-- ---------------------------------------------------------------------------
-- 6. commission_rules for other roles
-- ---------------------------------------------------------------------------
SET LOCAL request.jwt.claims = '{"sub":"e7000000-0000-0000-0000-0000000000a3","role":"authenticated"}';

SELECT is((SELECT count(*) FROM commission_rules), 1::bigint,
  'an accountant (view:payroll) can read commission rules');
SELECT throws_ok(
  $$INSERT INTO commission_rules (restaurant_id, item_name, rate_type, rate, effective_from)
    VALUES ('e7000000-0000-0000-0000-000000000001', 'Wine', 'flat', 1, '2026-01-01')$$,
  '42501', NULL, 'an accountant cannot insert a commission rule');
UPDATE commission_rules SET rate = 9 WHERE id = 'e7000000-0000-0000-0000-000000000100';

SET LOCAL request.jwt.claims = '{"sub":"e7000000-0000-0000-0000-0000000000a4","role":"authenticated"}';

SELECT is((SELECT count(*) FROM commission_rules), 0::bigint,
  'a chef cannot read commission rules');
SELECT throws_ok(
  $$INSERT INTO commission_rules (restaurant_id, item_name, rate_type, rate, effective_from)
    VALUES ('e7000000-0000-0000-0000-000000000001', 'Wine', 'flat', 1, '2026-01-01')$$,
  '42501', NULL, 'a chef cannot insert a commission rule');

SET LOCAL request.jwt.claims = '{"sub":"e7000000-0000-0000-0000-0000000000a5","role":"authenticated"}';

SELECT is((SELECT count(*) FROM commission_rules), 0::bigint,
  'an owner of another restaurant cannot read commission rules');
SELECT throws_ok(
  $$INSERT INTO commission_rules (restaurant_id, item_name, rate_type, rate, effective_from)
    VALUES ('e7000000-0000-0000-0000-000000000001', 'Wine', 'flat', 1, '2026-01-01')$$,
  '42501', NULL, 'an owner of another restaurant cannot insert a commission rule');

RESET ROLE;
RESET request.jwt.claims;

SELECT is(
  (SELECT rate FROM commission_rules WHERE id = 'e7000000-0000-0000-0000-000000000100'),
  5.000::numeric(10,3),
  'an accountant UPDATE changes no row'
);

-- ---------------------------------------------------------------------------
-- 7. pos_employee_links
-- ---------------------------------------------------------------------------
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claims = '{"sub":"e7000000-0000-0000-0000-0000000000a1","role":"authenticated"}';

SELECT lives_ok(
  $$INSERT INTO pos_employee_links (id, restaurant_id, pos_system, pos_employee_id,
                                    pos_employee_name, employee_id, effective_from)
    VALUES ('e7000000-0000-0000-0000-000000000200', 'e7000000-0000-0000-0000-000000000001',
            'focus', '42', 'SERVER 42', 'e7000000-0000-0000-0000-000000000010', '-infinity')$$,
  'an owner can link a POS login to an employee of the same restaurant');

SELECT is(
  (SELECT created_by::text || '|' || earns_commission::text FROM pos_employee_links
   WHERE id = 'e7000000-0000-0000-0000-000000000200'),
  'e7000000-0000-0000-0000-0000000000a1|true',
  'the link trigger stamps created_by, and earns_commission defaults to true'
);

SELECT throws_ok(
  $$INSERT INTO pos_employee_links (restaurant_id, pos_system, pos_employee_id, employee_id, effective_from)
    VALUES ('e7000000-0000-0000-0000-000000000001', 'focus', '43',
            'e7000000-0000-0000-0000-000000000020', '-infinity')$$,
  '42501', NULL, 'a link to an employee of another restaurant fails');

SELECT throws_ok(
  $$UPDATE pos_employee_links SET employee_id = 'e7000000-0000-0000-0000-000000000020'
    WHERE id = 'e7000000-0000-0000-0000-000000000200'$$,
  '42501', NULL, 'an update to an employee of another restaurant fails');

SELECT throws_ok(
  $$UPDATE pos_employee_links SET pos_employee_id = '99'
    WHERE id = 'e7000000-0000-0000-0000-000000000200'$$,
  '22023', NULL, 'the link trigger rejects a change to pos_employee_id');

SELECT throws_ok(
  $$UPDATE pos_employee_links SET effective_from = '2026-03-01'
    WHERE id = 'e7000000-0000-0000-0000-000000000200'$$,
  '22023', NULL, 'the link trigger rejects a change to effective_from');

SELECT lives_ok(
  $$UPDATE pos_employee_links SET employee_id = NULL, earns_commission = false
    WHERE id = 'e7000000-0000-0000-0000-000000000200'$$,
  'an owner can unmatch a link and switch off its commission');

SELECT throws_ok(
  $$DELETE FROM pos_employee_links WHERE id = 'e7000000-0000-0000-0000-000000000200'$$,
  '42501', NULL, 'an owner cannot delete a POS employee link');

SET LOCAL request.jwt.claims = '{"sub":"e7000000-0000-0000-0000-0000000000a2","role":"authenticated"}';

SELECT lives_ok(
  $$INSERT INTO pos_employee_links (restaurant_id, pos_system, pos_employee_id, employee_id, effective_from)
    VALUES ('e7000000-0000-0000-0000-000000000001', 'focus', '42',
            'e7000000-0000-0000-0000-000000000011', '-infinity')
    ON CONFLICT (restaurant_id, pos_system, pos_employee_id, effective_from)
    DO UPDATE SET employee_id = EXCLUDED.employee_id, earns_commission = EXCLUDED.earns_commission$$,
  'a manager can upsert a POS employee link on conflict');

SELECT is(
  (SELECT employee_id::text || '|' || earns_commission::text || '|' || updated_by::text
   FROM pos_employee_links WHERE id = 'e7000000-0000-0000-0000-000000000200'),
  'e7000000-0000-0000-0000-000000000011|true|e7000000-0000-0000-0000-0000000000a2',
  'the link upsert replaces the version on the same date'
);

SET LOCAL request.jwt.claims = '{"sub":"e7000000-0000-0000-0000-0000000000a3","role":"authenticated"}';
SELECT is((SELECT count(*) FROM pos_employee_links), 2::bigint,
  'an accountant can read POS employee links (the focus link and the toast link)');

SET LOCAL request.jwt.claims = '{"sub":"e7000000-0000-0000-0000-0000000000a4","role":"authenticated"}';
SELECT is((SELECT count(*) FROM pos_employee_links), 0::bigint,
  'a chef cannot read POS employee links');

RESET ROLE;
RESET request.jwt.claims;

SELECT * FROM finish();
ROLLBACK;
