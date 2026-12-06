-- ============================================================================
-- Tests for 20261207000000_labor_tip_fixes.sql
--
-- 1. employees: a change away from salary clears the stale salary fields.
-- 2. tip_split_exclusions: the table, its RLS, the reason check, and the
--    server-side excluded_by stamp.
-- 3. tip_splits: an archived (payroll-locked) split cannot change status.
-- ============================================================================

BEGIN;
SELECT plan(20);

INSERT INTO auth.users (id, email) VALUES
  ('d1000000-0000-0000-0000-0000000000aa', 'labor-tip-fixes-a@example.test'),
  ('d1000000-0000-0000-0000-0000000000bb', 'labor-tip-fixes-b@example.test')
ON CONFLICT (id) DO NOTHING;

INSERT INTO restaurants (id, name) VALUES
  ('d1000000-0000-0000-0000-000000000001', 'Labor Tip Fixes Test Restaurant')
ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name;

INSERT INTO employees (id, restaurant_id, name, position, status, compensation_type,
                       hourly_rate, salary_amount, pay_period_type, allocate_daily)
VALUES
  ('d1000000-0000-0000-0000-000000000010', 'd1000000-0000-0000-0000-000000000001',
   'Salaried Then Hourly', 'Manager', 'active', 'salary', 1000, 60000, 'weekly', true),
  ('d1000000-0000-0000-0000-000000000011', 'd1000000-0000-0000-0000-000000000001',
   'Hourly Rate Change', 'Server', 'active', 'hourly', 1000, NULL, NULL, NULL);

-- ---------------------------------------------------------------------------
-- 1. employees trigger
-- ---------------------------------------------------------------------------
-- History: one salary row with no period, one with its own period.
INSERT INTO employee_compensation_history
  (employee_id, restaurant_id, compensation_type, amount_cents, pay_period_type, effective_date)
VALUES
  ('d1000000-0000-0000-0000-000000000010', 'd1000000-0000-0000-0000-000000000001',
   'salary', 60000, NULL, '2026-01-01'),
  ('d1000000-0000-0000-0000-000000000010', 'd1000000-0000-0000-0000-000000000001',
   'salary', 80000, 'monthly', '2026-06-01');

UPDATE employees SET compensation_type = 'hourly'
WHERE id = 'd1000000-0000-0000-0000-000000000010';

SELECT is(
  (SELECT pay_period_type FROM employee_compensation_history
   WHERE employee_id = 'd1000000-0000-0000-0000-000000000010' AND effective_date = '2026-01-01'),
  'weekly',
  'salary -> hourly copies the old pay_period_type onto a salary history row with none'
);
SELECT is(
  (SELECT pay_period_type FROM employee_compensation_history
   WHERE employee_id = 'd1000000-0000-0000-0000-000000000010' AND effective_date = '2026-06-01'),
  'monthly',
  'salary -> hourly keeps the pay_period_type of a history row that has one'
);

SELECT is(
  (SELECT salary_amount FROM employees WHERE id = 'd1000000-0000-0000-0000-000000000010'),
  NULL::integer,
  'salary -> hourly clears salary_amount'
);
SELECT is(
  (SELECT pay_period_type FROM employees WHERE id = 'd1000000-0000-0000-0000-000000000010'),
  NULL::text,
  'salary -> hourly clears pay_period_type'
);
SELECT is(
  (SELECT hourly_rate FROM employees WHERE id = 'd1000000-0000-0000-0000-000000000010'),
  1000,
  'salary -> hourly keeps hourly_rate'
);

UPDATE employees SET hourly_rate = 1200, salary_amount = 5
WHERE id = 'd1000000-0000-0000-0000-000000000011';
SELECT is(
  (SELECT salary_amount FROM employees WHERE id = 'd1000000-0000-0000-0000-000000000011'),
  5,
  'an update with no type change does not touch salary_amount'
);

UPDATE employees SET compensation_type = 'salary', salary_amount = 70000, pay_period_type = 'weekly'
WHERE id = 'd1000000-0000-0000-0000-000000000011';
SELECT is(
  (SELECT salary_amount FROM employees WHERE id = 'd1000000-0000-0000-0000-000000000011'),
  70000,
  'a change TO salary keeps the new salary_amount'
);

-- ---------------------------------------------------------------------------
-- 2. tip_split_exclusions
-- ---------------------------------------------------------------------------
SELECT has_table('public', 'tip_split_exclusions', 'tip_split_exclusions exists');

SELECT ok(
  (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.tip_split_exclusions'::regclass),
  'RLS is enabled on tip_split_exclusions'
);

SELECT policies_are(
  'public',
  'tip_split_exclusions',
  ARRAY[
    'Tip managers can view tip split exclusions',
    'Tip editors can insert tip split exclusions',
    'Tip editors can delete tip split exclusions'
  ],
  'tip_split_exclusions has only the manager policies (no staff read)'
);

INSERT INTO tip_splits (id, restaurant_id, split_date, total_amount, status)
VALUES
  ('d1000000-0000-0000-0000-000000000020', 'd1000000-0000-0000-0000-000000000001', '2026-12-01', 10000, 'approved'),
  ('d1000000-0000-0000-0000-000000000021', 'd1000000-0000-0000-0000-000000000001', '2026-12-02', 10000, 'archived');

SELECT throws_ok(
  $$
    INSERT INTO tip_split_exclusions (tip_split_id, restaurant_id, employee_id, reason)
    VALUES ('d1000000-0000-0000-0000-000000000020', 'd1000000-0000-0000-0000-000000000001',
            'd1000000-0000-0000-0000-000000000011', '   ')
  $$,
  '23514',
  NULL,
  'a blank reason is rejected'
);

-- A forged excluded_by is replaced with the caller.
SELECT set_config('request.jwt.claim.sub', 'd1000000-0000-0000-0000-0000000000aa', true);
SELECT set_config('request.jwt.claims', '{"sub":"d1000000-0000-0000-0000-0000000000aa"}', true);
INSERT INTO tip_split_exclusions (tip_split_id, restaurant_id, employee_id, reason, excluded_by)
VALUES ('d1000000-0000-0000-0000-000000000020', 'd1000000-0000-0000-0000-000000000001',
        'd1000000-0000-0000-0000-000000000011', 'Trainee shift, not tipped', 'd1000000-0000-0000-0000-0000000000bb');

SELECT is(
  (SELECT excluded_by FROM tip_split_exclusions
    WHERE tip_split_id = 'd1000000-0000-0000-0000-000000000020'),
  'd1000000-0000-0000-0000-0000000000aa'::uuid,
  'excluded_by is set from auth.uid(), not from the client'
);

SELECT throws_ok(
  $$
    INSERT INTO tip_split_exclusions (tip_split_id, restaurant_id, employee_id, reason)
    VALUES ('d1000000-0000-0000-0000-000000000020', 'd1000000-0000-0000-0000-000000000001',
            'd1000000-0000-0000-0000-000000000011', 'second row')
  $$,
  '23505',
  NULL,
  'one exclusion per employee per split'
);

-- ---------------------------------------------------------------------------
-- 3. archived guard
-- ---------------------------------------------------------------------------
SELECT throws_ok(
  $$ UPDATE tip_splits SET status = 'draft' WHERE id = 'd1000000-0000-0000-0000-000000000021' $$,
  'P0001',
  NULL,
  'an archived split cannot go back to draft'
);

SELECT lives_ok(
  $$ UPDATE tip_splits SET status = 'draft' WHERE id = 'd1000000-0000-0000-0000-000000000020' $$,
  'an approved split can reopen to draft'
);

SELECT lives_ok(
  $$ UPDATE tip_splits SET notes = 'note' WHERE id = 'd1000000-0000-0000-0000-000000000021' $$,
  'an archived split can change fields other than status'
);

-- ---------------------------------------------------------------------------
-- 4. Policy scope: the employee is in the restaurant, and an archived split
--    keeps its exclusions.
-- ---------------------------------------------------------------------------
SELECT ok(
  (SELECT with_check FROM pg_policies
    WHERE tablename = 'tip_split_exclusions'
      AND policyname = 'Tip editors can insert tip split exclusions') ~ 'employees',
  'the insert policy checks that the employee is in the restaurant'
);
SELECT ok(
  (SELECT with_check FROM pg_policies
    WHERE tablename = 'tip_split_exclusions'
      AND policyname = 'Tip editors can insert tip split exclusions') ~ 'archived',
  'the insert policy refuses an archived split'
);
SELECT ok(
  (SELECT qual FROM pg_policies
    WHERE tablename = 'tip_split_exclusions'
      AND policyname = 'Tip editors can delete tip split exclusions') ~ 'archived',
  'the delete policy refuses an archived split'
);
SELECT has_index('public', 'tip_split_exclusions', 'idx_tip_split_exclusions_employee',
  'tip_split_exclusions has an index on employee_id');

SELECT * FROM finish();
ROLLBACK;
