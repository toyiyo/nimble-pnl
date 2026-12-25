-- ============================================================================
-- Tests for 20261207000000_labor_tip_fixes.sql
--
-- 1. employees: a change away from salary clears the stale salary fields.
-- 2. tip_split_exclusions: the table, its RLS, the reason check, and the
--    server-side excluded_by stamp.
-- 3. tip_splits: an archived (payroll-locked) split cannot change status.
-- ============================================================================

BEGIN;
SELECT plan(33);

INSERT INTO auth.users (id, email) VALUES
  ('d1000000-0000-0000-0000-0000000000aa', 'labor-tip-fixes-a@example.test'),
  ('d1000000-0000-0000-0000-0000000000bb', 'labor-tip-fixes-b@example.test'),
  ('d1000000-0000-0000-0000-0000000000cc', 'labor-tip-fixes-ops@example.test'),
  ('d1000000-0000-0000-0000-0000000000dd', 'labor-tip-fixes-staff@example.test'),
  ('d1000000-0000-0000-0000-0000000000ee', 'labor-tip-fixes-manager@example.test')
ON CONFLICT (id) DO NOTHING;

INSERT INTO restaurants (id, name) VALUES
  ('d1000000-0000-0000-0000-000000000001', 'Labor Tip Fixes Test Restaurant')
ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name;
INSERT INTO restaurants (id, name) VALUES
  ('d1000000-0000-0000-0000-000000000002', 'Labor Tip Fixes Other Restaurant')
ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name;

INSERT INTO user_restaurants (user_id, restaurant_id, role) VALUES
  ('d1000000-0000-0000-0000-0000000000cc', 'd1000000-0000-0000-0000-000000000001', 'operations_manager'),
  ('d1000000-0000-0000-0000-0000000000dd', 'd1000000-0000-0000-0000-000000000001', 'staff'),
  ('d1000000-0000-0000-0000-0000000000ee', 'd1000000-0000-0000-0000-000000000001', 'manager')
ON CONFLICT (user_id, restaurant_id) DO UPDATE SET role = EXCLUDED.role;

INSERT INTO employees (id, restaurant_id, name, position, status, compensation_type,
                       hourly_rate, salary_amount, pay_period_type, allocate_daily)
VALUES
  ('d1000000-0000-0000-0000-000000000010', 'd1000000-0000-0000-0000-000000000001',
   'Salaried Then Hourly', 'Manager', 'active', 'salary', 1000, 60000, 'weekly', true),
  ('d1000000-0000-0000-0000-000000000011', 'd1000000-0000-0000-0000-000000000001',
   'Hourly Rate Change', 'Server', 'active', 'hourly', 1000, NULL, NULL, NULL),
  ('d1000000-0000-0000-0000-000000000012', 'd1000000-0000-0000-0000-000000000001',
   'Salaried Ops Change', 'Manager', 'active', 'salary', 0, 50000, 'bi-weekly', true),
  ('d1000000-0000-0000-0000-000000000013', 'd1000000-0000-0000-0000-000000000001',
   'Hourly With Old Salary Row', 'Server', 'active', 'hourly', 1000, NULL, 'weekly', NULL),
  ('d1000000-0000-0000-0000-000000000014', 'd1000000-0000-0000-0000-000000000001',
   'Salaried Period Change', 'Manager', 'active', 'salary', 0, 50000, 'weekly', true),
  ('d1000000-0000-0000-0000-000000000030', 'd1000000-0000-0000-0000-000000000002',
   'Other Restaurant Server', 'Server', 'active', 'hourly', 1000, NULL, NULL, NULL);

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
  (SELECT allocate_daily FROM employees WHERE id = 'd1000000-0000-0000-0000-000000000010'),
  NULL::boolean,
  'salary -> hourly clears allocate_daily'
);
SELECT is(
  (SELECT hourly_rate FROM employees WHERE id = 'd1000000-0000-0000-0000-000000000010'),
  1000,
  'salary -> hourly keeps hourly_rate'
);

-- An operations_manager can update employees, but not the history table.
-- The trigger runs as SECURITY DEFINER, so the copy still occurs.
SELECT ok(
  (SELECT prosecdef FROM pg_proc WHERE oid = 'public.clear_stale_salary_fields()'::regprocedure),
  'clear_stale_salary_fields is SECURITY DEFINER'
);
INSERT INTO employee_compensation_history
  (employee_id, restaurant_id, compensation_type, amount_cents, pay_period_type, effective_date)
VALUES
  ('d1000000-0000-0000-0000-000000000012', 'd1000000-0000-0000-0000-000000000001',
   'salary', 50000, NULL, '2026-01-01');

SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claims = '{"sub":"d1000000-0000-0000-0000-0000000000cc","role":"authenticated"}';
UPDATE employees SET compensation_type = 'hourly', hourly_rate = 1500
WHERE id = 'd1000000-0000-0000-0000-000000000012';
RESET ROLE;
RESET request.jwt.claims;

SELECT is(
  (SELECT compensation_type FROM employees WHERE id = 'd1000000-0000-0000-0000-000000000012'),
  'hourly',
  'an operations_manager can change the pay type (the update is not a silent no-op)'
);
SELECT is(
  (SELECT pay_period_type FROM employee_compensation_history
   WHERE employee_id = 'd1000000-0000-0000-0000-000000000012' AND effective_date = '2026-01-01'),
  'bi-weekly',
  'an operations_manager change still copies pay_period_type onto the salary history'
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

-- A same-type save that clears the period still copies it onto an older
-- salary history row with none.
INSERT INTO employee_compensation_history
  (employee_id, restaurant_id, compensation_type, amount_cents, pay_period_type, effective_date)
VALUES
  ('d1000000-0000-0000-0000-000000000013', 'd1000000-0000-0000-0000-000000000001',
   'salary', 40000, NULL, '2026-01-01'),
  ('d1000000-0000-0000-0000-000000000013', 'd1000000-0000-0000-0000-000000000001',
   'hourly', 1000, NULL, '2026-06-01'),
  ('d1000000-0000-0000-0000-000000000014', 'd1000000-0000-0000-0000-000000000001',
   'salary', 50000, NULL, '2026-01-01');

UPDATE employees SET pay_period_type = NULL
WHERE id = 'd1000000-0000-0000-0000-000000000013';
SELECT is(
  (SELECT pay_period_type FROM employee_compensation_history
   WHERE employee_id = 'd1000000-0000-0000-0000-000000000013' AND compensation_type = 'salary'),
  'weekly',
  'an hourly save that clears pay_period_type copies it onto the old salary history row'
);

UPDATE employees SET pay_period_type = 'monthly'
WHERE id = 'd1000000-0000-0000-0000-000000000014';
SELECT is(
  (SELECT pay_period_type FROM employee_compensation_history
   WHERE employee_id = 'd1000000-0000-0000-0000-000000000014' AND effective_date = '2026-01-01'),
  'weekly',
  'a salary period change keeps the old period on the earlier salary history row'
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
    'Tip editors can delete tip split exclusions', 'tax_preparer_no_access'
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
-- auth.uid() reads request.jwt.claim.sub first. Clear both claims, so the
-- role sections below act as the user they name.
RESET "request.jwt.claim.sub";
RESET request.jwt.claims;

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

-- 20261208000000_archived_tip_split_lock.sql locks every column of an
-- archived split (see archived_tip_split_lock.test.sql).
SELECT throws_ok(
  $$ UPDATE tip_splits SET notes = 'note' WHERE id = 'd1000000-0000-0000-0000-000000000021' $$,
  'P0001',
  NULL,
  'an archived split cannot change fields other than status'
);

INSERT INTO tip_splits (id, restaurant_id, split_date, total_amount, status)
VALUES ('d1000000-0000-0000-0000-000000000022', 'd1000000-0000-0000-0000-000000000001', '2026-12-03', 10000, 'approved');
SELECT lives_ok(
  $$ UPDATE tip_splits SET status = 'archived' WHERE id = 'd1000000-0000-0000-0000-000000000022' $$,
  'an approved split can be locked (approved -> archived)'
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

-- ---------------------------------------------------------------------------
-- 5. Policy behavior, as the authenticated role with RLS active
-- ---------------------------------------------------------------------------
-- Fixture (as postgres, BYPASSRLS): one exclusion on the archived split.
INSERT INTO tip_split_exclusions (tip_split_id, restaurant_id, employee_id, reason)
VALUES ('d1000000-0000-0000-0000-000000000021', 'd1000000-0000-0000-0000-000000000001',
        'd1000000-0000-0000-0000-000000000011', 'Locked with the split');

-- Staff: no view:tips.
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claims = '{"sub":"d1000000-0000-0000-0000-0000000000dd","role":"authenticated"}';
SELECT is(
  (SELECT count(*)::int FROM tip_split_exclusions),
  0,
  'a user without view:tips reads no exclusions'
);

-- Manager: view:tips and edit:tips.
SET LOCAL request.jwt.claims = '{"sub":"d1000000-0000-0000-0000-0000000000ee","role":"authenticated"}';
SELECT is(
  (SELECT count(*)::int FROM tip_split_exclusions
    WHERE restaurant_id = 'd1000000-0000-0000-0000-000000000001'),
  2,
  'a manager reads the exclusions of the restaurant'
);
SELECT throws_ok(
  $$
    INSERT INTO tip_split_exclusions (tip_split_id, restaurant_id, employee_id, reason)
    VALUES ('d1000000-0000-0000-0000-000000000021', 'd1000000-0000-0000-0000-000000000001',
            'd1000000-0000-0000-0000-000000000010', 'Too late')
  $$,
  '42501',
  NULL,
  'a manager cannot add an exclusion to an archived split'
);
SELECT throws_ok(
  $$
    INSERT INTO tip_split_exclusions (tip_split_id, restaurant_id, employee_id, reason)
    VALUES ('d1000000-0000-0000-0000-000000000020', 'd1000000-0000-0000-0000-000000000001',
            'd1000000-0000-0000-0000-000000000030', 'Not ours')
  $$,
  '42501',
  NULL,
  'a manager cannot exclude an employee of a different restaurant'
);
DELETE FROM tip_split_exclusions WHERE tip_split_id = 'd1000000-0000-0000-0000-000000000021';
DELETE FROM tip_split_exclusions WHERE tip_split_id = 'd1000000-0000-0000-0000-000000000020';
RESET ROLE;
RESET request.jwt.claims;

SELECT is(
  (SELECT count(*)::int FROM tip_split_exclusions WHERE tip_split_id = 'd1000000-0000-0000-0000-000000000021'),
  1,
  'a delete on an archived split removes no row'
);
SELECT is(
  (SELECT count(*)::int FROM tip_split_exclusions WHERE tip_split_id = 'd1000000-0000-0000-0000-000000000020'),
  0,
  'a delete on an open split removes its rows'
);

SELECT * FROM finish();
ROLLBACK;
