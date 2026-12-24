-- Payroll in the ledger (accounting package 7).
-- Design: docs/accounting/packages/07-payroll.md. Model: specs/tla/ledger-payroll/.
-- These tables hold department totals only. They hold no data about a person.

-- ---------------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------------

CREATE TABLE public.payroll_imports (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id         uuid NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  provider              text NOT NULL CHECK (provider IN ('gusto')),
  run_type              text NOT NULL CHECK (run_type IN ('regular', 'off_cycle', 'bonus', 'correction', 'termination')),
  period_start          date NOT NULL,
  period_end            date NOT NULL,
  check_date            date NOT NULL,
  departments           jsonb NOT NULL DEFAULT '[]',
  net_pay               numeric(15,2) NOT NULL DEFAULT 0,
  taxes                 numeric(15,2) NOT NULL DEFAULT 0,
  deductions            numeric(15,2) NOT NULL DEFAULT 0,
  -- The payable accounts of the entry. The bank match uses the same accounts,
  -- also after somebody changes a role.
  net_pay_account_id    uuid,
  taxes_account_id      uuid,
  deductions_account_id uuid,
  journal_entry_id      uuid REFERENCES public.journal_entries(id),
  status                text NOT NULL DEFAULT 'posted' CHECK (status IN ('posted', 'reversed')),
  -- 0 means that the row is new in this transaction.
  revision              integer NOT NULL DEFAULT 0,
  created_by            uuid,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  CHECK (period_start <= period_end),
  FOREIGN KEY (net_pay_account_id, restaurant_id)    REFERENCES public.chart_of_accounts (id, restaurant_id),
  FOREIGN KEY (taxes_account_id, restaurant_id)      REFERENCES public.chart_of_accounts (id, restaurant_id),
  FOREIGN KEY (deductions_account_id, restaurant_id) REFERENCES public.chart_of_accounts (id, restaurant_id),
  CONSTRAINT payroll_imports_identity_uniq
    UNIQUE (restaurant_id, provider, period_start, period_end, check_date, run_type)
);
CREATE INDEX idx_payroll_imports_check_date ON public.payroll_imports (restaurant_id, check_date DESC);

CREATE TABLE public.payroll_bank_matches (
  bank_transaction_id uuid NOT NULL REFERENCES public.bank_transactions(id) ON DELETE CASCADE,
  payroll_import_id   uuid NOT NULL REFERENCES public.payroll_imports(id) ON DELETE CASCADE,
  kind                text NOT NULL CHECK (kind IN ('net_pay', 'taxes', 'deductions')),
  restaurant_id       uuid NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  amount              numeric(15,2) NOT NULL CHECK (amount > 0),
  -- The match counts only while this entry is active.
  journal_entry_id    uuid NOT NULL REFERENCES public.journal_entries(id) ON DELETE CASCADE,
  created_by          uuid,
  created_at          timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (bank_transaction_id, payroll_import_id, kind)
);
CREATE INDEX idx_payroll_bank_matches_import ON public.payroll_bank_matches (payroll_import_id);
CREATE INDEX idx_payroll_bank_matches_restaurant ON public.payroll_bank_matches (restaurant_id);

ALTER TABLE public.payroll_imports      ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payroll_bank_matches ENABLE ROW LEVEL SECURITY;
-- No write policy: only the functions below write.
CREATE POLICY "Members view payroll imports" ON public.payroll_imports FOR SELECT TO authenticated
  USING (public.user_has_capability(restaurant_id, 'view:payroll')
     AND public.user_has_capability(restaurant_id, 'view:transactions'));
CREATE POLICY "Members view payroll bank matches" ON public.payroll_bank_matches FOR SELECT TO authenticated
  USING (public.user_has_capability(restaurant_id, 'view:payroll')
     AND public.user_has_capability(restaurant_id, 'view:transactions'));
REVOKE ALL ON public.payroll_imports, public.payroll_bank_matches FROM anon;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.payroll_imports, public.payroll_bank_matches FROM authenticated;

-- ---------------------------------------------------------------------------
-- 2. Helpers. Clients cannot call them.
-- ---------------------------------------------------------------------------

CREATE FUNCTION public.payroll_assert_access(p_restaurant_id uuid, p_capability text DEFAULT 'edit:transactions')
RETURNS void LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  PERFORM ledger_assert_access(p_restaurant_id, p_capability);
  PERFORM ledger_assert_access(p_restaurant_id, 'view:payroll');
END $$;

-- A department is a label, not a person. No message repeats the value.
CREATE FUNCTION public.payroll_department_name(p_restaurant_id uuid, p_value jsonb)
RETURNS text LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_name text := btrim(p_value #>> '{}');
BEGIN
  IF p_value IS NULL OR jsonb_typeof(p_value) <> 'string' OR v_name = '' OR length(v_name) > 60 THEN
    RAISE EXCEPTION 'A department needs a name of 60 characters or less' USING ERRCODE = 'LG001';
  END IF;
  IF EXISTS (SELECT 1 FROM employees
             WHERE restaurant_id = p_restaurant_id AND lower(btrim(name)) = lower(v_name)) THEN
    RAISE EXCEPTION 'A department has the name of an employee' USING ERRCODE = 'LG001';
  END IF;
  RETURN v_name;
END $$;

-- Whole cents, or an error with no value in it.
CREATE FUNCTION public.payroll_amount(p_value jsonb)
RETURNS numeric LANGUAGE plpgsql IMMUTABLE SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  IF p_value IS NULL THEN RETURN 0; END IF;
  IF jsonb_typeof(p_value) <> 'number' OR (p_value)::numeric <> round((p_value)::numeric, 2)
     OR abs((p_value)::numeric) >= 1e12 THEN
    RAISE EXCEPTION 'A payroll amount is not a number in whole cents' USING ERRCODE = 'LG001';
  END IF;
  RETURN (p_value)::numeric;
END $$;

-- Check the payload and return one fixed form of it. Two payloads with the
-- same content give the same jsonb.
CREATE FUNCTION public.normalize_payroll(p_restaurant_id uuid, p_payroll jsonb)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  c_fields CONSTANT text[] := ARRAY['paycheck_tips', 'cash_tips', 'employer_taxes', 'employee_taxes',
                                    'employer_contributions', 'deductions', 'reimbursements', 'net_pay'];
  c_wages  CONSTANT text[] := ARRAY['regular', 'overtime', 'double_overtime', 'salary', 'pto', 'sick',
                                    'holiday', 'bonus', 'commission', 'correction', 'other'];
  c_date   CONSTANT text := '^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$';
  v_department jsonb;
  v_wages      jsonb;
  v_amounts    jsonb;
  v_result     jsonb := '{}';
  v_name       text;
  v_total      numeric;
  v_number     integer := 0;
BEGIN
  IF p_payroll IS NULL OR jsonb_typeof(p_payroll) <> 'object'
     OR COALESCE(jsonb_typeof(p_payroll->'departments'), '') <> 'array'
     OR jsonb_array_length(p_payroll->'departments') = 0 THEN
    RAISE EXCEPTION 'The payroll has no departments' USING ERRCODE = 'LG001';
  END IF;
  IF p_payroll - ARRAY['provider', 'run_type', 'period_start', 'period_end', 'check_date', 'departments'] <> '{}' THEN
    RAISE EXCEPTION 'The payroll has a field that is not permitted' USING ERRCODE = 'LG001';
  END IF;
  IF COALESCE(p_payroll->>'provider', '') NOT IN ('gusto')
     OR COALESCE(p_payroll->>'run_type', '') NOT IN ('regular', 'off_cycle', 'bonus', 'correction', 'termination') THEN
    RAISE EXCEPTION 'The payroll provider or the run type is not correct' USING ERRCODE = 'LG001';
  END IF;
  IF COALESCE(p_payroll->>'period_start', '') !~ c_date OR COALESCE(p_payroll->>'period_end', '') !~ c_date
     OR COALESCE(p_payroll->>'check_date', '') !~ c_date
     OR (p_payroll->>'period_start')::date > (p_payroll->>'period_end')::date THEN
    RAISE EXCEPTION 'The payroll dates are not correct' USING ERRCODE = 'LG001';
  END IF;

  FOR v_department IN SELECT value FROM jsonb_array_elements(p_payroll->'departments') LOOP
    v_number := v_number + 1;
    IF jsonb_typeof(v_department) <> 'object'
       OR jsonb_typeof(COALESCE(v_department->'wages', '{}')) <> 'object' THEN
      RAISE EXCEPTION 'The payroll has a field that is not permitted' USING ERRCODE = 'LG001';
    END IF;
    IF v_department - (c_fields || ARRAY['department', 'wages']) <> '{}'
       OR COALESCE(v_department->'wages', '{}') - c_wages <> '{}' THEN
      RAISE EXCEPTION 'The payroll has a field that is not permitted' USING ERRCODE = 'LG001';
    END IF;
    v_name := payroll_department_name(p_restaurant_id, v_department->'department');
    IF EXISTS (SELECT 1 FROM jsonb_object_keys(v_result) k WHERE lower(k) = lower(v_name)) THEN
      RAISE EXCEPTION 'The payroll has the same department two times' USING ERRCODE = 'LG001';
    END IF;

    SELECT COALESCE(jsonb_object_agg(key, payroll_amount(value)) FILTER (WHERE payroll_amount(value) <> 0), '{}'),
           COALESCE(sum(payroll_amount(value)), 0)
      INTO v_wages, v_total
    FROM jsonb_each(COALESCE(v_department->'wages', '{}'));
    SELECT jsonb_object_agg(f, payroll_amount(v_department->f)) INTO v_amounts FROM unnest(c_fields) f;

    IF (v_amounts->>'net_pay')::numeric <> v_total + (v_amounts->>'paycheck_tips')::numeric
         + (v_amounts->>'reimbursements')::numeric - (v_amounts->>'employee_taxes')::numeric
         - (v_amounts->>'deductions')::numeric THEN
      RAISE EXCEPTION 'The net pay of department % does not agree with its other amounts', v_number
        USING ERRCODE = 'LG001';
    END IF;
    v_result := v_result || jsonb_build_object(v_name,
      v_amounts || jsonb_build_object('department', v_name, 'wages', v_wages));
  END LOOP;

  RETURN (p_payroll - 'departments') || jsonb_build_object(
    'departments', (SELECT jsonb_agg(value ORDER BY key COLLATE "C") FROM jsonb_each(v_result)));
END $$;

-- The account for a role. A payable or a tip role must be a liability, so it
-- cannot reach the income statement.
CREATE FUNCTION public.payroll_liability_account(p_restaurant_id uuid, p_role text)
RETURNS uuid LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_account uuid := get_ledger_account(p_restaurant_id, p_role);
BEGIN
  IF NOT EXISTS (SELECT 1 FROM chart_of_accounts WHERE id = v_account AND account_type = 'liability') THEN
    RAISE EXCEPTION 'The account for % must be a liability', p_role USING ERRCODE = 'LG004';
  END IF;
  RETURN v_account;
END $$;

-- The lines of the payroll entry. A negative amount uses the other side.
CREATE FUNCTION public.payroll_entry_lines(
  p_restaurant_id uuid, p_departments jsonb,
  p_net_pay_account uuid, p_taxes_account uuid, p_deductions_account uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  WITH d AS (
    SELECT x.* FROM jsonb_to_recordset(p_departments) AS x(
      department text, wages jsonb, paycheck_tips numeric, employer_taxes numeric, employee_taxes numeric,
      employer_contributions numeric, deductions numeric, reimbursements numeric, net_pay numeric)
  ), debits AS (
    SELECT 1 AS section, d.department, w.key AS label, 'wages' AS role, w.value::numeric AS amount
      FROM d, jsonb_each_text(d.wages) w
    UNION ALL SELECT 2, department, 'employer taxes', 'employer_taxes', employer_taxes FROM d
    UNION ALL SELECT 3, department, 'employer contributions', 'employee_benefits', employer_contributions FROM d
    UNION ALL SELECT 4, department, 'reimbursements', 'reimbursements', reimbursements FROM d
    UNION ALL SELECT 5, department, 'paycheck tips', 'tips_payable', paycheck_tips FROM d
  ), lines AS (
    SELECT section, department || ': ' || replace(label, '_', ' ') AS description, amount,
           CASE role WHEN 'tips_payable' THEN payroll_liability_account(p_restaurant_id, role)
                     ELSE get_ledger_account(p_restaurant_id, role, department) END AS account_id
      FROM debits WHERE amount <> 0
    UNION ALL
    SELECT c.section, c.description, -c.amount, c.account_id
      FROM (SELECT sum(net_pay) AS net_pay, sum(employee_taxes + employer_taxes) AS taxes,
                   sum(deductions + employer_contributions) AS deductions FROM d) t,
           LATERAL (VALUES (6, 'Net pay to pay', t.net_pay, p_net_pay_account),
                           (7, 'Payroll taxes to pay', t.taxes, p_taxes_account),
                           (8, 'Deductions to pay', t.deductions, p_deductions_account))
             AS c(section, description, amount, account_id)
      WHERE c.amount <> 0
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'account_id', account_id, 'description', description,
           'debit', greatest(amount, 0), 'credit', greatest(-amount, 0))
         ORDER BY section, description), '[]')
  FROM lines;
$$;

-- What the active bank entries paid on one payroll.
CREATE FUNCTION public.payroll_paid_amount(p_import_id uuid, p_kind text, p_except_transaction uuid DEFAULT NULL)
RETURNS numeric LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT COALESCE(sum(m.amount), 0)
  FROM payroll_bank_matches m JOIN journal_entries e ON e.id = m.journal_entry_id
  WHERE m.payroll_import_id = p_import_id AND m.kind = p_kind
    AND e.reversed_by_entry_id IS NULL
    AND m.bank_transaction_id IS DISTINCT FROM p_except_transaction;
$$;

-- ---------------------------------------------------------------------------
-- 3. Account setup
-- ---------------------------------------------------------------------------

-- Give each payroll role an account. An account with the same name and type is
-- used again. The owner can change each role later. Returns the number of new roles.
CREATE FUNCTION public.setup_payroll_accounts(p_restaurant_id uuid)
RETURNS integer LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_role    record;
  v_account uuid;
  v_code    integer;
  v_added   integer := 0;
BEGIN
  PERFORM payroll_assert_access(p_restaurant_id, 'edit:chart_of_accounts');
  PERFORM ledger_lock_reference(p_restaurant_id, 'payroll_setup', NULL, 'setup');
  FOR v_role IN
    SELECT * FROM (VALUES
      ('wages',                      'Salaries & Wages',           6003, 'expense',   'labor'),
      ('employer_taxes',             'Payroll Taxes',              6010, 'expense',   'labor'),
      ('employee_benefits',          'Employee Benefits',          6011, 'expense',   'labor'),
      ('reimbursements',             'Employee Reimbursements',    6013, 'expense',   'other_expenses'),
      ('payroll_taxes_payable',      'Payroll Taxes Payable',      2005, 'liability', 'payroll_liabilities'),
      ('accrued_payroll',            'Accrued Payroll',            2006, 'liability', 'payroll_liabilities'),
      ('net_pay_payable',            'Net Pay Payable',            2008, 'liability', 'payroll_liabilities'),
      ('payroll_deductions_payable', 'Payroll Deductions Payable', 2009, 'liability', 'payroll_liabilities')
    ) AS r(role, account_name, code, account_type, account_subtype)
    WHERE NOT EXISTS (SELECT 1 FROM ledger_account_roles x
                      WHERE x.restaurant_id = p_restaurant_id AND x.role = r.role AND x.qualifier = '')
  LOOP
    SELECT id INTO v_account FROM chart_of_accounts
    WHERE restaurant_id = p_restaurant_id AND is_active
      AND account_type::text = v_role.account_type AND lower(account_name) = lower(v_role.account_name)
    ORDER BY created_at, id LIMIT 1;
    IF v_account IS NULL THEN
      v_code := v_role.code;
      WHILE EXISTS (SELECT 1 FROM chart_of_accounts
                    WHERE restaurant_id = p_restaurant_id AND account_code = v_code::text) LOOP
        v_code := v_code + 1;
      END LOOP;
      INSERT INTO chart_of_accounts
        (restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance)
      VALUES (p_restaurant_id, v_code::text, v_role.account_name, v_role.account_type::account_type_enum,
              v_role.account_subtype::account_subtype_enum,
              CASE v_role.account_type WHEN 'expense' THEN 'debit' ELSE 'credit' END)
      RETURNING id INTO v_account;
    END IF;
    INSERT INTO ledger_account_roles (restaurant_id, role, account_id, updated_by)
    VALUES (p_restaurant_id, v_role.role, v_account, auth.uid());
    v_added := v_added + 1;
  END LOOP;
  RETURN v_added;
END $$;

-- ---------------------------------------------------------------------------
-- 4. Import
-- ---------------------------------------------------------------------------

-- Returns {action, import_id, revision, changes, lines, totals}.
-- action: new (preview only) | posted | unchanged | needs_confirm | replaced.
-- To confirm a change, send back the revision from needs_confirm.
CREATE FUNCTION public.import_payroll(
  p_restaurant_id     uuid,
  p_payroll           jsonb,
  p_expected_revision integer DEFAULT NULL,
  p_dry_run           boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_new        jsonb;
  v_row        payroll_imports%ROWTYPE;
  v_action     text;
  v_changes    jsonb := '[]';
  v_net        numeric;
  v_taxes      numeric;
  v_deductions numeric;
  v_lines      jsonb;
  v_result     jsonb;
BEGIN
  PERFORM payroll_assert_access(p_restaurant_id);
  v_new := normalize_payroll(p_restaurant_id, p_payroll);

  IF NOT p_dry_run THEN
    -- The unique key makes a second import wait here, then find the first row.
    INSERT INTO payroll_imports (restaurant_id, provider, run_type, period_start, period_end, check_date, created_by)
    VALUES (p_restaurant_id, v_new->>'provider', v_new->>'run_type', (v_new->>'period_start')::date,
            (v_new->>'period_end')::date, (v_new->>'check_date')::date, auth.uid())
    ON CONFLICT ON CONSTRAINT payroll_imports_identity_uniq DO NOTHING;
  END IF;
  SELECT * INTO v_row FROM payroll_imports
  WHERE restaurant_id = p_restaurant_id AND provider = v_new->>'provider' AND run_type = v_new->>'run_type'
    AND period_start = (v_new->>'period_start')::date AND period_end = (v_new->>'period_end')::date
    AND check_date = (v_new->>'check_date')::date
  FOR UPDATE;

  SELECT sum(x.net_pay), sum(x.employee_taxes + x.employer_taxes), sum(x.deductions + x.employer_contributions)
    INTO v_net, v_taxes, v_deductions
  FROM jsonb_to_recordset(v_new->'departments') AS x(net_pay numeric, employee_taxes numeric,
    employer_taxes numeric, deductions numeric, employer_contributions numeric);

  IF v_row.id IS NULL OR v_row.revision = 0 THEN
    v_action := 'new';
  ELSIF v_row.status = 'posted' AND v_row.departments = v_new->'departments' THEN
    RETURN jsonb_build_object('action', 'unchanged', 'import_id', v_row.id, 'revision', v_row.revision,
                              'journal_entry_id', v_row.journal_entry_id, 'changes', v_changes);
  ELSIF p_expected_revision IS DISTINCT FROM v_row.revision
        AND (v_row.status = 'posted' OR p_expected_revision IS NOT NULL) THEN
    v_action := 'needs_confirm';
  ELSIF v_row.status = 'reversed' THEN
    v_action := 'new';
  ELSE
    v_action := CASE WHEN p_dry_run THEN 'needs_confirm' ELSE 'replaced' END;
  END IF;

  IF v_row.revision > 0 AND v_row.status = 'posted' THEN
    WITH fields AS (
      SELECT s.side, d->>'department' AS department, f.key AS field, f.value::numeric AS amount
      FROM (VALUES ('old', v_row.departments), ('new', v_new->'departments')) s(side, departments),
           jsonb_array_elements(s.departments) d,
           LATERAL (SELECT * FROM jsonb_each_text((d - 'department' - 'wages') || (d->'wages'))) f
    ), pairs AS (
      SELECT department, field, COALESCE(sum(amount) FILTER (WHERE side = 'old'), 0) AS old,
             COALESCE(sum(amount) FILTER (WHERE side = 'new'), 0) AS new
      FROM fields GROUP BY department, field
    )
    SELECT COALESCE(jsonb_agg(jsonb_build_object('department', department, 'field', field, 'old', old, 'new', new)
                              ORDER BY department COLLATE "C", field COLLATE "C"), '[]')
      INTO v_changes FROM pairs WHERE old <> new;
  ELSE
    -- A first post, or a post after a reversal, uses the accounts of today.
    v_row.net_pay_account_id := NULL;
    v_row.taxes_account_id := NULL;
    v_row.deductions_account_id := NULL;
  END IF;

  IF v_net <> 0 AND v_row.net_pay_account_id IS NULL THEN
    v_row.net_pay_account_id := payroll_liability_account(p_restaurant_id, 'net_pay_payable');
  END IF;
  IF v_taxes <> 0 AND v_row.taxes_account_id IS NULL THEN
    v_row.taxes_account_id := payroll_liability_account(p_restaurant_id, 'payroll_taxes_payable');
  END IF;
  IF v_deductions <> 0 AND v_row.deductions_account_id IS NULL THEN
    v_row.deductions_account_id := payroll_liability_account(p_restaurant_id, 'payroll_deductions_payable');
  END IF;
  v_lines := payroll_entry_lines(p_restaurant_id, v_new->'departments', v_row.net_pay_account_id,
                                 v_row.taxes_account_id, v_row.deductions_account_id);

  IF p_dry_run OR v_action = 'needs_confirm' THEN
    RETURN jsonb_build_object(
      'action', v_action, 'import_id', v_row.id, 'revision', COALESCE(v_row.revision, 0), 'changes', v_changes,
      'totals', jsonb_build_object('net_pay', v_net, 'taxes', v_taxes, 'deductions', v_deductions),
      'lines', (SELECT jsonb_agg(l || jsonb_build_object('account_code', a.account_code, 'account_name', a.account_name)
                                 ORDER BY n)
                FROM jsonb_array_elements(v_lines) WITH ORDINALITY AS t(l, n)
                JOIN chart_of_accounts a ON a.id = (l->>'account_id')::uuid));
  END IF;

  v_result := replace_journal_entry(
    p_restaurant_id, (v_new->>'check_date')::date,
    format('Payroll %s to %s', v_new->>'period_start', v_new->>'period_end'),
    v_lines, 'payroll', v_row.id, '', 'import', 'standard', 'The payroll file changed');

  UPDATE payroll_imports SET
    departments = v_new->'departments', net_pay = v_net, taxes = v_taxes, deductions = v_deductions,
    net_pay_account_id = v_row.net_pay_account_id, taxes_account_id = v_row.taxes_account_id,
    deductions_account_id = v_row.deductions_account_id,
    journal_entry_id = (v_result->>'journal_entry_id')::uuid,
    status = 'posted', revision = v_row.revision + 1, updated_at = now()
  WHERE id = v_row.id;

  v_action := CASE v_action WHEN 'new' THEN 'posted' ELSE v_action END;
  PERFORM log_ledger_event(p_restaurant_id, 'payroll_' || v_action, 'payroll_import', v_row.id,
    CASE WHEN v_action = 'replaced' THEN jsonb_build_object('departments', v_row.departments) END, v_new, NULL, 'import');
  RETURN jsonb_build_object('action', v_action, 'import_id', v_row.id, 'revision', v_row.revision + 1,
                            'journal_entry_id', v_result->'journal_entry_id', 'changes', v_changes);
END $$;

CREATE FUNCTION public.reverse_payroll_import(p_import_id uuid, p_reason text, p_reversal_date date DEFAULT NULL)
RETURNS uuid LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_row      payroll_imports%ROWTYPE;
  v_reversal uuid;
BEGIN
  PERFORM payroll_assert_access((SELECT restaurant_id FROM payroll_imports WHERE id = p_import_id));
  SELECT * INTO v_row FROM payroll_imports WHERE id = p_import_id FOR UPDATE;
  IF v_row.id IS NULL THEN
    RAISE EXCEPTION 'Payroll not found' USING ERRCODE = 'LG006';
  END IF;
  IF payroll_paid_amount(p_import_id, 'net_pay') + payroll_paid_amount(p_import_id, 'taxes')
     + payroll_paid_amount(p_import_id, 'deductions') > 0 THEN
    RAISE EXCEPTION 'This payroll has a bank match. Undo the match first' USING ERRCODE = 'LG006';
  END IF;
  v_reversal := reverse_journal_entry(v_row.journal_entry_id, p_reason, p_reversal_date);
  IF v_row.status = 'posted' THEN
    UPDATE payroll_imports SET status = 'reversed', revision = revision + 1, updated_at = now() WHERE id = p_import_id;
    PERFORM log_ledger_event(v_row.restaurant_id, 'payroll_reversed', 'payroll_import', p_import_id, NULL, NULL, p_reason);
  END IF;
  RETURN v_reversal;
END $$;

CREATE FUNCTION public.get_payroll_imports(p_restaurant_id uuid, p_limit integer DEFAULT 100)
RETURNS TABLE (id uuid, provider text, run_type text, period_start date, period_end date, check_date date,
               revision integer, departments jsonb, net_pay numeric, taxes numeric, deductions numeric,
               net_pay_open numeric, taxes_open numeric, deductions_open numeric, matches jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  PERFORM payroll_assert_access(p_restaurant_id, 'view:transactions');
  RETURN QUERY
  SELECT p.id, p.provider, p.run_type, p.period_start, p.period_end, p.check_date, p.revision, p.departments,
         p.net_pay, p.taxes, p.deductions,
         p.net_pay - m.net_pay, p.taxes - m.taxes, p.deductions - m.deductions, m.matches
  FROM payroll_imports p
  CROSS JOIN LATERAL (
    SELECT COALESCE(sum(b.amount) FILTER (WHERE b.kind = 'net_pay'), 0) AS net_pay,
           COALESCE(sum(b.amount) FILTER (WHERE b.kind = 'taxes'), 0) AS taxes,
           COALESCE(sum(b.amount) FILTER (WHERE b.kind = 'deductions'), 0) AS deductions,
           COALESCE(jsonb_agg(jsonb_build_object('bank_transaction_id', b.bank_transaction_id, 'kind', b.kind,
             'amount', b.amount, 'entry_date', e.entry_date) ORDER BY e.entry_date, b.bank_transaction_id, b.kind)
             FILTER (WHERE b.kind IS NOT NULL), '[]') AS matches
    FROM payroll_bank_matches b JOIN journal_entries e ON e.id = b.journal_entry_id
    WHERE b.payroll_import_id = p.id AND e.reversed_by_entry_id IS NULL
  ) m
  WHERE p.restaurant_id = p_restaurant_id AND p.status = 'posted'
  ORDER BY p.check_date DESC, p.id
  LIMIT least(greatest(p_limit, 1), 500);
END $$;

-- ---------------------------------------------------------------------------
-- 5. Bank match
-- ---------------------------------------------------------------------------

-- p_allocations: [{"payroll_import_id": uuid, "kind": text, "amount": n}]
-- The amounts add up to the full bank line.
CREATE FUNCTION public.match_payroll_bank_transaction(p_bank_transaction_id uuid, p_allocations jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_restaurant uuid;
  v_txn        bank_transactions%ROWTYPE;
  v_imports    uuid[];
  v_count      integer;
  v_result     jsonb;
  v_lines      jsonb;
  v_entry      uuid;
BEGIN
  SELECT restaurant_id INTO v_restaurant FROM bank_transactions WHERE id = p_bank_transaction_id;
  PERFORM payroll_assert_access(v_restaurant);
  IF p_allocations IS NULL OR jsonb_typeof(p_allocations) <> 'array' OR jsonb_array_length(p_allocations) = 0 THEN
    RAISE EXCEPTION 'A match needs one or more amounts' USING ERRCODE = 'LG001';
  END IF;

  -- Lock order: payroll rows by id, the bank line, then the kernel.
  SELECT array_agg(DISTINCT x.payroll_import_id) INTO v_imports
  FROM jsonb_to_recordset(p_allocations) AS x(payroll_import_id uuid);
  PERFORM 1 FROM payroll_imports
  WHERE id = ANY (v_imports) AND restaurant_id = v_restaurant ORDER BY id FOR UPDATE;
  SELECT count(*) INTO v_count FROM payroll_imports
  WHERE id = ANY (v_imports) AND restaurant_id = v_restaurant AND status = 'posted';
  IF v_count <> cardinality(array_remove(v_imports, NULL)) OR array_position(v_imports, NULL) IS NOT NULL THEN
    RAISE EXCEPTION 'Payroll not found' USING ERRCODE = 'LG006';
  END IF;
  SELECT * INTO v_txn FROM bank_transactions WHERE id = p_bank_transaction_id FOR UPDATE;

  IF v_txn.is_reconciled THEN
    RAISE EXCEPTION 'This bank line is reconciled. Undo that first' USING ERRCODE = 'LG006';
  END IF;
  IF v_txn.is_transfer THEN
    RAISE EXCEPTION 'This bank line is a transfer. Undo that first' USING ERRCODE = 'LG006';
  END IF;
  IF v_txn.amount >= 0 THEN
    RAISE EXCEPTION 'Only a withdrawal can pay a payroll' USING ERRCODE = 'LG001';
  END IF;
  IF EXISTS (
    SELECT 1 FROM jsonb_to_recordset(p_allocations) AS x(payroll_import_id uuid, kind text, amount numeric)
    WHERE x.kind IS NULL OR x.kind NOT IN ('net_pay', 'taxes', 'deductions')
       OR x.amount IS NULL OR x.amount <= 0 OR x.amount <> round(x.amount, 2)
  ) OR (SELECT count(*) <> count(DISTINCT (x.payroll_import_id, x.kind)) OR sum(x.amount) <> -v_txn.amount
        FROM jsonb_to_recordset(p_allocations) AS x(payroll_import_id uuid, kind text, amount numeric)) THEN
    RAISE EXCEPTION 'The amounts must add up to the bank line' USING ERRCODE = 'LG001';
  END IF;
  IF EXISTS (
    SELECT 1 FROM jsonb_to_recordset(p_allocations) AS x(payroll_import_id uuid, kind text, amount numeric)
    JOIN payroll_imports p ON p.id = x.payroll_import_id
    WHERE x.amount > CASE x.kind WHEN 'net_pay' THEN p.net_pay WHEN 'taxes' THEN p.taxes ELSE p.deductions END
                     - payroll_paid_amount(p.id, x.kind, p_bank_transaction_id)
  ) THEN
    RAISE EXCEPTION 'The match is more than the amount to pay' USING ERRCODE = 'LG001';
  END IF;

  SELECT jsonb_agg(jsonb_build_object(
           'account_id', CASE x.kind WHEN 'net_pay' THEN p.net_pay_account_id
                                     WHEN 'taxes' THEN p.taxes_account_id ELSE p.deductions_account_id END,
           'debit', x.amount, 'credit', 0,
           'description', CASE x.kind WHEN 'net_pay' THEN 'Net pay' WHEN 'taxes' THEN 'Payroll taxes'
                                      ELSE 'Payroll deductions' END || ' for ' || p.check_date)
         ORDER BY p.id, x.kind)
    INTO v_lines
  FROM jsonb_to_recordset(p_allocations) AS x(payroll_import_id uuid, kind text, amount numeric)
  JOIN payroll_imports p ON p.id = x.payroll_import_id;

  v_result := post_bank_transaction_entry(p_bank_transaction_id, v_lines, 'Payroll withdrawal');
  v_entry := (v_result->>'journal_entry_id')::uuid;

  DELETE FROM payroll_bank_matches WHERE bank_transaction_id = p_bank_transaction_id;
  INSERT INTO payroll_bank_matches
    (bank_transaction_id, payroll_import_id, kind, restaurant_id, amount, journal_entry_id, created_by)
  SELECT p_bank_transaction_id, x.payroll_import_id, x.kind, v_restaurant, x.amount, v_entry, auth.uid()
  FROM jsonb_to_recordset(p_allocations) AS x(payroll_import_id uuid, kind text, amount numeric);

  -- The bank page shows one category, or a split.
  v_count := jsonb_array_length(v_lines);
  DELETE FROM bank_transaction_splits WHERE transaction_id = p_bank_transaction_id;
  IF v_count > 1 THEN
    INSERT INTO bank_transaction_splits (transaction_id, category_id, amount, description)
    SELECT p_bank_transaction_id, x.account_id, x.debit, x.description
    FROM jsonb_to_recordset(v_lines) AS x(account_id uuid, debit numeric, description text);
  END IF;
  UPDATE bank_transactions SET
    is_categorized = true, is_split = v_count > 1,
    category_id = CASE WHEN v_count = 1 THEN (v_lines->0->>'account_id')::uuid END,
    updated_at = now()
  WHERE id = p_bank_transaction_id;
  RETURN v_result;
END $$;

CREATE FUNCTION public.unmatch_payroll_bank_transaction(p_bank_transaction_id uuid, p_reason text)
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_txn bank_transactions%ROWTYPE;
BEGIN
  PERFORM payroll_assert_access((SELECT restaurant_id FROM bank_transactions WHERE id = p_bank_transaction_id));
  SELECT * INTO v_txn FROM bank_transactions WHERE id = p_bank_transaction_id FOR UPDATE;
  -- A match that no longer counts must not undo the newer category of the line.
  IF NOT EXISTS (SELECT 1 FROM payroll_bank_matches m JOIN journal_entries e ON e.id = m.journal_entry_id
                 WHERE m.bank_transaction_id = p_bank_transaction_id AND e.reversed_by_entry_id IS NULL) THEN
    RETURN;
  END IF;
  IF v_txn.is_reconciled THEN
    RAISE EXCEPTION 'This bank line is reconciled. Undo that first' USING ERRCODE = 'LG006';
  END IF;
  PERFORM reverse_bank_transaction_entries(p_bank_transaction_id, p_reason);
  DELETE FROM payroll_bank_matches WHERE bank_transaction_id = p_bank_transaction_id;
  DELETE FROM bank_transaction_splits WHERE transaction_id = p_bank_transaction_id;
  UPDATE bank_transactions SET is_categorized = false, is_split = false, category_id = NULL, updated_at = now()
  WHERE id = p_bank_transaction_id;
END $$;

-- Withdrawals near the check date. kinds is set when the amount is exact.
CREATE FUNCTION public.suggest_payroll_withdrawals(p_import_id uuid)
RETURNS TABLE (bank_transaction_id uuid, entry_day date, description text, amount numeric, kinds text[])
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_row        payroll_imports%ROWTYPE;
  v_net        numeric;
  v_taxes      numeric;
  v_deductions numeric;
  v_timezone   text;
BEGIN
  SELECT * INTO v_row FROM payroll_imports WHERE id = p_import_id;
  PERFORM payroll_assert_access(v_row.restaurant_id, 'view:transactions');
  v_net        := v_row.net_pay    - payroll_paid_amount(p_import_id, 'net_pay');
  v_taxes      := v_row.taxes      - payroll_paid_amount(p_import_id, 'taxes');
  v_deductions := v_row.deductions - payroll_paid_amount(p_import_id, 'deductions');
  SELECT timezone INTO v_timezone FROM restaurants WHERE id = v_row.restaurant_id;

  RETURN QUERY
  SELECT c.* FROM (
    SELECT t.id, bank_txn_entry_day(t.transaction_date, v_timezone) AS day, t.description, -t.amount,
           (SELECT o.kinds FROM (VALUES
              (1, ARRAY['net_pay'],                        v_net,                         v_net),
              (2, ARRAY['taxes'],                          v_taxes,                       v_taxes),
              (3, ARRAY['deductions'],                     v_deductions,                  v_deductions),
              (4, ARRAY['net_pay', 'taxes'],               v_net + v_taxes,               least(v_net, v_taxes)),
              (5, ARRAY['taxes', 'deductions'],            v_taxes + v_deductions,        least(v_taxes, v_deductions)),
              (6, ARRAY['net_pay', 'taxes', 'deductions'], v_net + v_taxes + v_deductions, least(v_net, v_taxes, v_deductions))
            ) AS o(n, kinds, total, smallest)
            WHERE o.total = -t.amount AND o.smallest > 0 ORDER BY o.n LIMIT 1) AS kinds
    FROM bank_transactions t
    WHERE t.restaurant_id = v_row.restaurant_id AND t.amount < 0
      AND NOT t.is_reconciled AND NOT t.is_transfer AND t.excluded_reason IS NULL
      AND t.transaction_date BETWEEN v_row.check_date - 11 AND v_row.check_date + 11
      AND NOT EXISTS (
        SELECT 1 FROM payroll_bank_matches m JOIN journal_entries e ON e.id = m.journal_entry_id
        WHERE m.bank_transaction_id = t.id AND e.reversed_by_entry_id IS NULL)
      AND (t.description ILIKE '%' || v_row.provider || '%' OR t.merchant_name ILIKE '%' || v_row.provider || '%'
           OR -t.amount IN (v_net, v_taxes, v_deductions, v_net + v_taxes, v_taxes + v_deductions,
                            v_net + v_taxes + v_deductions))
  ) c
  ORDER BY (c.kinds IS NULL), abs(c.day - v_row.check_date), c.id
  LIMIT 50;
END $$;

-- ---------------------------------------------------------------------------
-- 6. Month end entry
-- ---------------------------------------------------------------------------

-- The estimate for days worked and not yet paid. p_month is any day of the month.
CREATE FUNCTION public.get_payroll_accrual(p_restaurant_id uuid, p_month date)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_end         date := (date_trunc('month', p_month) + interval '1 month - 1 day')::date;
  v_last        payroll_imports%ROWTYPE;
  v_gap         integer;
  v_departments jsonb;
  v_total       numeric;
  v_posted      numeric;
BEGIN
  PERFORM payroll_assert_access(p_restaurant_id, 'view:transactions');
  SELECT * INTO v_last FROM payroll_imports
  WHERE restaurant_id = p_restaurant_id AND status = 'posted' AND run_type = 'regular' AND period_start <= v_end
  ORDER BY period_end DESC, check_date DESC, id LIMIT 1;
  v_gap := greatest(v_end - v_last.period_end, 0);

  -- Part 1: a payroll with work before the month end and a later check date.
  -- Part 2: the days after the last regular payroll, at its daily cost.
  WITH parts AS (
    SELECT departments, (least(period_end, v_end) - period_start + 1)::numeric AS days,
           (period_end - period_start + 1) AS period_days
    FROM payroll_imports
    WHERE restaurant_id = p_restaurant_id AND status = 'posted' AND period_start <= v_end AND check_date > v_end
    UNION ALL
    SELECT v_last.departments, v_gap, v_last.period_end - v_last.period_start + 1
    WHERE v_gap BETWEEN 1 AND 31
  ), costs AS (
    SELECT d->>'department' AS department,
           round(sum((SELECT COALESCE(sum(w.value::numeric), 0) FROM jsonb_each_text(d->'wages') w)
                     * days / period_days), 2) AS wages,
           round(sum((d->>'employer_taxes')::numeric * days / period_days), 2) AS employer_taxes
    FROM parts, jsonb_array_elements(departments) d
    GROUP BY 1
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object('department', department, 'wages', greatest(wages, 0),
                    'employer_taxes', greatest(employer_taxes, 0)) ORDER BY department COLLATE "C"), '[]'),
         COALESCE(sum(greatest(wages, 0) + greatest(employer_taxes, 0)), 0)
    INTO v_departments, v_total
  FROM costs WHERE wages > 0 OR employer_taxes > 0;

  SELECT total_debit INTO v_posted FROM journal_entries
  WHERE restaurant_id = p_restaurant_id AND reference_type = 'payroll_accrual' AND reference_id IS NULL
    AND reference_key = to_char(v_end, 'YYYY-MM') AND reversed_by_entry_id IS NULL AND reverses_entry_id IS NULL;

  RETURN jsonb_build_object(
    'month_end', v_end, 'reversal_date', v_end + 1,
    'basis', CASE WHEN v_last.id IS NULL THEN 'none' WHEN v_gap > 31 THEN 'stale' ELSE 'estimate' END,
    'last_period_end', v_last.period_end, 'days_after_last_payroll', COALESCE(v_gap, 0),
    'departments', v_departments, 'total', v_total,
    'posted', v_posted IS NOT NULL, 'posted_total', v_posted);
END $$;

-- Post the month end entry and its reversal on the first day of the next month.
-- Both stay active. p_departments replaces the estimate.
CREATE FUNCTION public.post_payroll_accrual(p_restaurant_id uuid, p_month date, p_departments jsonb DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_end         date := (date_trunc('month', p_month) + interval '1 month - 1 day')::date;
  v_key         text := to_char(p_month, 'YYYY-MM');
  v_departments jsonb := p_departments;
  v_lines       jsonb;
  v_total       numeric;
  v_account     uuid;
  v_entry       jsonb;
  v_reversal    jsonb;
BEGIN
  PERFORM payroll_assert_access(p_restaurant_id);
  PERFORM ledger_assert_open_date(p_restaurant_id, v_end);
  PERFORM ledger_assert_open_date(p_restaurant_id, v_end + 1);
  -- One lock for the pair, so two users cannot mix their two entries.
  PERFORM ledger_lock_reference(p_restaurant_id, 'payroll_accrual', NULL, v_key);

  IF v_departments IS NULL THEN
    v_departments := get_payroll_accrual(p_restaurant_id, p_month)->'departments';
  END IF;
  IF jsonb_typeof(v_departments) <> 'array' THEN
    RAISE EXCEPTION 'The departments must be a JSON array' USING ERRCODE = 'LG001';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_departments) d
             WHERE jsonb_typeof(d) <> 'object'
                OR CASE WHEN jsonb_typeof(d) = 'object'
                        THEN d - ARRAY['department', 'wages', 'employer_taxes'] <> '{}' END) THEN
    RAISE EXCEPTION 'The payroll has a field that is not permitted' USING ERRCODE = 'LG001';
  END IF;

  SELECT jsonb_agg(jsonb_build_object(
           'account_id', get_ledger_account(p_restaurant_id, x.role, x.department),
           'description', x.department || ': ' || x.label, 'debit', x.amount, 'credit', 0)
         ORDER BY x.department COLLATE "C", x.role), sum(x.amount)
    INTO v_lines, v_total
  FROM (
    SELECT payroll_department_name(p_restaurant_id, d->'department') AS department, r.role, r.label,
           payroll_amount(d->r.field) AS amount
    FROM jsonb_array_elements(v_departments) d,
         (VALUES ('wages', 'wages', 'wages not yet paid'),
                 ('employer_taxes', 'employer_taxes', 'employer taxes not yet paid')) r(role, field, label)
    OFFSET 0
  ) x WHERE x.amount <> 0;
  IF v_lines IS NULL THEN
    RAISE EXCEPTION 'There is no amount to post' USING ERRCODE = 'LG001';
  END IF;
  v_account := payroll_liability_account(p_restaurant_id, 'accrued_payroll');
  v_lines := v_lines || jsonb_build_array(jsonb_build_object(
    'account_id', v_account, 'description', 'Payroll not yet paid', 'debit', 0, 'credit', v_total));

  v_entry := replace_journal_entry(p_restaurant_id, v_end, 'Payroll not yet paid, ' || v_key, v_lines,
    'payroll_accrual', NULL, v_key, 'user', 'adjusting', 'The month end payroll amount changed');
  SELECT jsonb_agg(l || jsonb_build_object('debit', l->'credit', 'credit', l->'debit')) INTO v_lines
  FROM jsonb_array_elements(v_lines) l;
  v_reversal := replace_journal_entry(p_restaurant_id, v_end + 1, 'Reverse payroll not yet paid, ' || v_key, v_lines,
    'payroll_accrual_reversal', NULL, v_key, 'user', 'adjusting', 'The month end payroll amount changed');
  RETURN jsonb_build_object('action', v_entry->'action', 'journal_entry_id', v_entry->'journal_entry_id',
                            'reversal_entry_id', v_reversal->'journal_entry_id', 'total', v_total);
END $$;

-- Undo the month end entry and its reversal together.
CREATE FUNCTION public.reverse_payroll_accrual(p_restaurant_id uuid, p_month date, p_reason text)
RETURNS integer LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_end   date := (date_trunc('month', p_month) + interval '1 month - 1 day')::date;
  v_key   text := to_char(p_month, 'YYYY-MM');
  v_entry uuid;
  v_count integer := 0;
BEGIN
  PERFORM payroll_assert_access(p_restaurant_id);
  PERFORM ledger_assert_open_date(p_restaurant_id, v_end);
  PERFORM ledger_assert_open_date(p_restaurant_id, v_end + 1);
  PERFORM ledger_lock_reference(p_restaurant_id, 'payroll_accrual', NULL, v_key);
  FOR v_entry IN
    SELECT id FROM journal_entries
    WHERE restaurant_id = p_restaurant_id AND reference_type IN ('payroll_accrual', 'payroll_accrual_reversal')
      AND reference_id IS NULL AND reference_key = v_key
      AND reversed_by_entry_id IS NULL AND reverses_entry_id IS NULL
    ORDER BY reference_type
  LOOP
    PERFORM reverse_journal_entry(v_entry, p_reason);
    v_count := v_count + 1;
  END LOOP;
  RETURN v_count;
END $$;

-- ---------------------------------------------------------------------------
-- 7. Grants
-- ---------------------------------------------------------------------------
DO $$
DECLARE f record;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS signature, p.proname IN (
             'setup_payroll_accounts', 'import_payroll', 'reverse_payroll_import', 'get_payroll_imports',
             'match_payroll_bank_transaction', 'unmatch_payroll_bank_transaction', 'suggest_payroll_withdrawals',
             'get_payroll_accrual', 'post_payroll_accrual', 'reverse_payroll_accrual') AS is_open
           FROM pg_proc p
           WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN (
             'setup_payroll_accounts', 'import_payroll', 'reverse_payroll_import', 'get_payroll_imports',
             'match_payroll_bank_transaction', 'unmatch_payroll_bank_transaction', 'suggest_payroll_withdrawals',
             'get_payroll_accrual', 'post_payroll_accrual', 'reverse_payroll_accrual',
             'payroll_assert_access', 'payroll_department_name', 'payroll_amount', 'normalize_payroll',
             'payroll_liability_account', 'payroll_entry_lines', 'payroll_paid_amount')
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f.signature);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f.signature);
    IF f.is_open THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', f.signature);
    END IF;
  END LOOP;
END $$;
