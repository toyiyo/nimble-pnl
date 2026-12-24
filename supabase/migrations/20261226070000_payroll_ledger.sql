-- Payroll in the ledger (accounting package 7).
-- Design: docs/accounting/packages/07-payroll.md. Model: specs/tla/ledger-payroll/.
-- These tables hold payroll totals and department totals. They hold no data about
-- a person. Gusto calculates the taxes. The ledger records the result.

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
  -- The id that the source gives. A file has none.
  source_payroll_id     uuid,
  totals                jsonb NOT NULL,
  -- An optional split of totals. It is empty when the source has none.
  departments           jsonb NOT NULL DEFAULT '[]',
  -- The amounts to pay. The direct deposits do not include the paper checks.
  net_pay               numeric(15,2) NOT NULL,
  paper_checks          numeric(15,2) NOT NULL,
  taxes                 numeric(15,2) NOT NULL,
  deductions            numeric(15,2) NOT NULL,
  -- The payable accounts of the entry. The bank match uses the same accounts,
  -- also after somebody changes a role.
  net_pay_account_id    uuid,
  taxes_account_id      uuid,
  deductions_account_id uuid,
  journal_entry_id      uuid REFERENCES public.journal_entries(id),
  status                text NOT NULL DEFAULT 'posted' CHECK (status IN ('posted', 'reversed')),
  revision              integer NOT NULL DEFAULT 1,
  created_by            uuid,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  CHECK (period_start <= period_end),
  FOREIGN KEY (net_pay_account_id, restaurant_id)    REFERENCES public.chart_of_accounts (id, restaurant_id),
  FOREIGN KEY (taxes_account_id, restaurant_id)      REFERENCES public.chart_of_accounts (id, restaurant_id),
  FOREIGN KEY (deductions_account_id, restaurant_id) REFERENCES public.chart_of_accounts (id, restaurant_id)
);
-- The import lock holds the identity rule. These indexes are a second guard.
CREATE UNIQUE INDEX payroll_imports_source_uniq
  ON public.payroll_imports (restaurant_id, provider, source_payroll_id) WHERE source_payroll_id IS NOT NULL;
CREATE UNIQUE INDEX payroll_imports_file_uniq
  ON public.payroll_imports (restaurant_id, provider, period_start, period_end, check_date, run_type)
  WHERE source_payroll_id IS NULL;
CREATE INDEX idx_payroll_imports_entry ON public.payroll_imports (journal_entry_id);
CREATE INDEX idx_payroll_imports_check_date ON public.payroll_imports (restaurant_id, check_date DESC);

CREATE TABLE public.payroll_bank_matches (
  bank_transaction_id uuid NOT NULL REFERENCES public.bank_transactions(id) ON DELETE CASCADE,
  payroll_import_id   uuid NOT NULL REFERENCES public.payroll_imports(id) ON DELETE CASCADE,
  kind                text NOT NULL CHECK (kind IN ('net_pay', 'paper_checks', 'taxes', 'deductions')),
  restaurant_id       uuid NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  -- Negative for a deposit that pays back a negative payroll.
  amount              numeric(15,2) NOT NULL CHECK (amount <> 0),
  -- The match counts only while this entry is active.
  journal_entry_id    uuid NOT NULL REFERENCES public.journal_entries(id) ON DELETE CASCADE,
  created_by          uuid,
  created_at          timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (bank_transaction_id, payroll_import_id, kind)
);
CREATE INDEX idx_payroll_bank_matches_import ON public.payroll_bank_matches (payroll_import_id);
CREATE INDEX idx_payroll_bank_matches_entry ON public.payroll_bank_matches (journal_entry_id);
CREATE INDEX idx_payroll_bank_matches_restaurant ON public.payroll_bank_matches (restaurant_id);

-- The user says that nothing is owed at the end of this month.
CREATE TABLE public.payroll_accrual_waivers (
  restaurant_id uuid NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  month         text NOT NULL CHECK (month ~ '^\d{4}-\d{2}$'),
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (restaurant_id, month)
);

ALTER TABLE public.payroll_accrual_waivers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payroll_imports      ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payroll_bank_matches ENABLE ROW LEVEL SECURITY;
-- No write policy: only the functions below write.
CREATE POLICY "Members view payroll imports" ON public.payroll_imports FOR SELECT TO authenticated
  USING (public.user_has_capability(restaurant_id, 'view:payroll')
     AND public.user_has_capability(restaurant_id, 'view:transactions'));
CREATE POLICY "Members view payroll bank matches" ON public.payroll_bank_matches FOR SELECT TO authenticated
  USING (public.user_has_capability(restaurant_id, 'view:payroll')
     AND public.user_has_capability(restaurant_id, 'view:transactions'));
-- Clients read the waivers through get_payroll_accrual only.
REVOKE ALL ON public.payroll_accrual_waivers FROM anon, authenticated;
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

-- The words of a name, in one fixed order. "Doe, Jane" and "Jane Doe" are equal.
CREATE FUNCTION public.payroll_name_words(p_text text)
RETURNS text[] LANGUAGE sql IMMUTABLE SET search_path TO 'public', 'pg_temp' AS $$
  SELECT array_agg(w ORDER BY w COLLATE "C") FROM regexp_split_to_table(lower(p_text), '[^[:alnum:]]+') w WHERE w <> '';
$$;

-- A department is a label, not a person. No message repeats the value.
CREATE FUNCTION public.payroll_department_name(p_restaurant_id uuid, p_value jsonb)
RETURNS text LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_name text := btrim(p_value #>> '{}');
BEGIN
  IF p_value IS NULL OR jsonb_typeof(p_value) <> 'string' OR v_name = '' OR length(v_name) > 60 THEN
    RAISE EXCEPTION 'A department needs a name of 60 characters or less' USING ERRCODE = 'LG001';
  END IF;
  -- A tax number or an account number has four or more digits.
  IF length(regexp_replace(v_name, '\D', '', 'g')) >= 4 THEN
    RAISE EXCEPTION 'A department cannot have four or more digits' USING ERRCODE = 'LG001';
  END IF;
  IF EXISTS (SELECT 1 FROM employees
             WHERE restaurant_id = p_restaurant_id AND payroll_name_words(name) = payroll_name_words(v_name)) THEN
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

-- Check one set of amounts and return its fixed form: each amount field, and the
-- wage types that are not zero.
CREATE FUNCTION public.normalize_payroll_amounts(p_amounts jsonb, p_label text)
RETURNS jsonb LANGUAGE plpgsql IMMUTABLE SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  c_fields CONSTANT text[] := ARRAY['paycheck_tips', 'cash_tips', 'employer_taxes', 'employee_taxes',
                                    'employer_contributions', 'deductions', 'reimbursements', 'net_pay'];
  c_wages  CONSTANT text[] := ARRAY['regular', 'overtime', 'double_overtime', 'salary', 'pto', 'sick',
                                    'holiday', 'bonus', 'commission', 'correction', 'other'];
  v_wages      jsonb := COALESCE(p_amounts->'wages', '{}');
  v_result     jsonb;
  v_total      numeric;
  v_difference numeric;
BEGIN
  IF jsonb_typeof(p_amounts) IS DISTINCT FROM 'object' OR jsonb_typeof(v_wages) <> 'object' THEN
    RAISE EXCEPTION 'The payroll has no correct totals' USING ERRCODE = 'LG001';
  END IF;
  IF p_amounts - (c_fields || ARRAY['wages']) <> '{}' OR v_wages - c_wages <> '{}' THEN
    RAISE EXCEPTION 'The payroll has a field that is not permitted' USING ERRCODE = 'LG001';
  END IF;
  SELECT COALESCE(jsonb_object_agg(key, payroll_amount(value)) FILTER (WHERE payroll_amount(value) <> 0), '{}'),
         COALESCE(sum(payroll_amount(value)), 0)
    INTO v_wages, v_total
  FROM jsonb_each(v_wages);
  SELECT jsonb_object_agg(f, payroll_amount(p_amounts->f)) INTO v_result FROM unnest(c_fields) f;

  v_difference := (v_result->>'net_pay')::numeric - (v_total + (v_result->>'paycheck_tips')::numeric
    + (v_result->>'reimbursements')::numeric - (v_result->>'employee_taxes')::numeric
    - (v_result->>'deductions')::numeric);
  IF v_difference <> 0 THEN
    RAISE EXCEPTION 'The net pay% does not agree with the other amounts. The difference is %',
      p_label, round(v_difference, 2) USING ERRCODE = 'LG001';
  END IF;
  RETURN v_result || jsonb_build_object('wages', v_wages);
END $$;

-- One row for each amount that is not zero. A wage type is a field.
CREATE FUNCTION public.payroll_fields(p_amounts jsonb)
RETURNS TABLE (field text, amount numeric) LANGUAGE sql IMMUTABLE SET search_path TO 'public', 'pg_temp' AS $$
  SELECT key, value::numeric
  FROM jsonb_each_text((p_amounts - ARRAY['wages', 'department']) || COALESCE(p_amounts->'wages', '{}'))
  WHERE value::numeric <> 0;
$$;

-- Check the payload and return one fixed form of it. Two payloads with the
-- same content give the same jsonb. check_amount is NULL when the source has none.
CREATE FUNCTION public.normalize_payroll(p_restaurant_id uuid, p_payroll jsonb)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  c_date   CONSTANT text := '^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$';
  c_uuid   CONSTANT text := '^[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$';
  v_totals     jsonb;
  v_checks     numeric;
  v_department jsonb;
  v_amounts    jsonb;
  v_split      jsonb := '{}';
  v_name       text;
  v_number     integer := 0;
  v_field      text;
  v_difference numeric;
BEGIN
  IF p_payroll IS NULL OR jsonb_typeof(p_payroll) <> 'object' THEN
    RAISE EXCEPTION 'The payroll has no correct totals' USING ERRCODE = 'LG001';
  END IF;
  IF p_payroll - ARRAY['provider', 'source_payroll_id', 'run_type', 'period_start', 'period_end', 'check_date',
                       'check_amount', 'totals', 'departments'] <> '{}' THEN
    RAISE EXCEPTION 'The payroll has a field that is not permitted' USING ERRCODE = 'LG001';
  END IF;
  IF COALESCE(p_payroll->>'provider', '') NOT IN ('gusto')
     OR COALESCE(p_payroll->>'run_type', '') NOT IN ('regular', 'off_cycle', 'bonus', 'correction', 'termination') THEN
    RAISE EXCEPTION 'The payroll provider or the run type is not correct' USING ERRCODE = 'LG001';
  END IF;
  IF p_payroll->>'source_payroll_id' !~ c_uuid THEN
    RAISE EXCEPTION 'The payroll id of the source is not correct' USING ERRCODE = 'LG001';
  END IF;
  IF COALESCE(p_payroll->>'period_start', '') !~ c_date OR COALESCE(p_payroll->>'period_end', '') !~ c_date
     OR COALESCE(p_payroll->>'check_date', '') !~ c_date
     OR (p_payroll->>'period_start')::date > (p_payroll->>'period_end')::date THEN
    RAISE EXCEPTION 'The payroll dates are not correct' USING ERRCODE = 'LG001';
  END IF;

  v_totals := normalize_payroll_amounts(p_payroll->'totals', '');
  IF jsonb_typeof(p_payroll->'check_amount') <> 'null' THEN
    v_checks := payroll_amount(p_payroll->'check_amount');
    IF v_checks < 0 OR v_checks > greatest((v_totals->>'net_pay')::numeric, 0) THEN
      RAISE EXCEPTION 'The paper checks are more than the net pay' USING ERRCODE = 'LG001';
    END IF;
  END IF;

  IF jsonb_typeof(COALESCE(p_payroll->'departments', '[]')) <> 'array' THEN
    RAISE EXCEPTION 'The payroll has a field that is not permitted' USING ERRCODE = 'LG001';
  END IF;
  FOR v_department IN SELECT value FROM jsonb_array_elements(COALESCE(p_payroll->'departments', '[]')) LOOP
    v_number := v_number + 1;
    IF jsonb_typeof(v_department) <> 'object' THEN
      RAISE EXCEPTION 'The payroll has a field that is not permitted' USING ERRCODE = 'LG001';
    END IF;
    v_amounts := normalize_payroll_amounts(v_department - 'department', format(' of department %s', v_number));
    v_name := payroll_department_name(p_restaurant_id, v_department->'department');
    IF EXISTS (SELECT 1 FROM jsonb_object_keys(v_split) k WHERE lower(k) = lower(v_name)) THEN
      RAISE EXCEPTION 'The payroll has the same department two times' USING ERRCODE = 'LG001';
    END IF;
    -- A department with no amounts is not part of the content.
    IF EXISTS (SELECT 1 FROM payroll_fields(v_amounts)) THEN
      v_split := v_split || jsonb_build_object(v_name, v_amounts || jsonb_build_object('department', v_name));
    END IF;
  END LOOP;

  IF v_split <> '{}' THEN
    SELECT x.field, sum(x.amount) INTO v_field, v_difference
    FROM (SELECT f.field, f.amount FROM jsonb_each(v_split) d, payroll_fields(d.value) f
          UNION ALL SELECT f.field, -f.amount FROM payroll_fields(v_totals) f) x
    GROUP BY x.field HAVING sum(x.amount) <> 0 ORDER BY x.field COLLATE "C" LIMIT 1;
    IF v_field IS NOT NULL THEN
      RAISE EXCEPTION 'The departments do not add up to the payroll. The difference in % is %',
        v_field, round(v_difference, 2) USING ERRCODE = 'LG001';
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'provider', p_payroll->'provider', 'source_payroll_id', p_payroll->'source_payroll_id',
    'run_type', p_payroll->'run_type', 'period_start', p_payroll->'period_start',
    'period_end', p_payroll->'period_end', 'check_date', p_payroll->'check_date',
    'check_amount', v_checks, 'totals', v_totals,
    'departments', (SELECT COALESCE(jsonb_agg(value ORDER BY key COLLATE "C"), '[]') FROM jsonb_each(v_split)));
END $$;

-- The split that the entry uses. A payroll with no split has one part.
CREATE FUNCTION public.payroll_split(p_totals jsonb, p_departments jsonb)
RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path TO 'public', 'pg_temp' AS $$
  SELECT CASE WHEN jsonb_array_length(p_departments) > 0 THEN p_departments
              ELSE jsonb_build_array(p_totals || '{"department": "All departments"}') END;
$$;

-- The account for a role. No message repeats a department. A payable or a tip
-- role must be a liability, so it cannot reach the income statement.
CREATE FUNCTION public.payroll_account(p_restaurant_id uuid, p_role text, p_department text DEFAULT '')
RETURNS uuid LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_account uuid := get_ledger_account(p_restaurant_id, p_role, p_department, false);
BEGIN
  IF v_account IS NULL THEN
    RAISE EXCEPTION 'No ledger account is set for %', p_role USING ERRCODE = 'LG007';
  END IF;
  IF p_role IN ('tips_payable', 'net_pay_payable', 'payroll_taxes_payable', 'payroll_deductions_payable', 'accrued_payroll')
     AND NOT EXISTS (SELECT 1 FROM chart_of_accounts WHERE id = v_account AND account_type = 'liability') THEN
    RAISE EXCEPTION 'The account for % must be a liability', p_role USING ERRCODE = 'LG004';
  END IF;
  RETURN v_account;
END $$;

-- The lines of the payroll entry. A negative amount uses the other side.
CREATE FUNCTION public.payroll_entry_lines(
  p_restaurant_id uuid, p_split jsonb,
  p_net_pay_account uuid, p_taxes_account uuid, p_deductions_account uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  WITH d AS (
    SELECT x.* FROM jsonb_to_recordset(p_split) AS x(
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
           payroll_account(p_restaurant_id, role, department) AS account_id
      FROM debits WHERE amount <> 0
    UNION ALL
    SELECT c.section, c.description, -c.amount, c.account_id
      FROM (SELECT sum(net_pay) AS net_pay, sum(employee_taxes + employer_taxes) AS taxes,
                   sum(deductions) AS deductions, sum(employer_contributions) AS contributions FROM d) t,
           LATERAL (VALUES (6, 'Net pay to pay', t.net_pay, p_net_pay_account),
                           (7, 'Payroll taxes to pay', t.taxes, p_taxes_account),
                           (8, 'Deductions to pay', t.deductions, p_deductions_account),
                           (9, 'Employer contributions to pay', t.contributions, p_deductions_account))
             AS c(section, description, amount, account_id)
      WHERE c.amount <> 0
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'account_id', account_id, 'description', description,
           'debit', greatest(amount, 0), 'credit', greatest(-amount, 0),
           'segment_id', CASE WHEN section < 5 THEN resolve_segment(p_restaurant_id, account_id) END)
         ORDER BY section, description COLLATE "C"), '[]')
  FROM lines;
$$;

-- What the active bank entries paid on one payroll. A deposit is negative.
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

-- Find the row of a payroll. The id of the source wins. A file has no id, so
-- its dates and run type find the row. A payroll with an id also finds the row
-- that a file made before. Gusto's totals say only "off-cycle", and a file can
-- say "bonus". Equal totals join two names of a run that is not regular.
CREATE FUNCTION public.find_payroll_import(p_restaurant_id uuid, p_payroll jsonb)
RETURNS uuid LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_source uuid := (p_payroll->>'source_payroll_id')::uuid;
  v_id     uuid;
  v_count  integer;
BEGIN
  IF v_source IS NOT NULL THEN
    SELECT id INTO v_id FROM payroll_imports
    WHERE restaurant_id = p_restaurant_id AND provider = p_payroll->>'provider' AND source_payroll_id = v_source;
    IF v_id IS NOT NULL THEN RETURN v_id; END IF;
  END IF;
  -- A posted row wins over an undone row. One of many posted rows is the answer
  -- when it is the only one with the same totals.
  SELECT (array_agg(id ORDER BY status = 'posted' DESC, run_type = p_payroll->>'run_type' DESC, totals = p_payroll->'totals' DESC, id))[1],
         CASE WHEN count(*) FILTER (WHERE status = 'posted') > 1
              THEN count(*) FILTER (WHERE status = 'posted' AND totals = p_payroll->'totals') ELSE 1 END
    INTO v_id, v_count
  FROM payroll_imports
  WHERE restaurant_id = p_restaurant_id AND provider = p_payroll->>'provider'
    AND (run_type = p_payroll->>'run_type'
         OR (run_type <> 'regular' AND p_payroll->>'run_type' <> 'regular' AND totals = p_payroll->'totals'))
    AND period_start = (p_payroll->>'period_start')::date AND period_end = (p_payroll->>'period_end')::date
    AND check_date = (p_payroll->>'check_date')::date
    AND (v_source IS NULL OR source_payroll_id IS NULL);
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'More than one payroll has these dates. Use the payroll id from the source' USING ERRCODE = 'LG005';
  END IF;
  RETURN v_id;
END $$;

-- Returns {action, import_id, revision, changes, similar_check_date, lines, totals}.
-- action: new (preview only) | posted | unchanged | needs_confirm | replaced | nothing_to_post.
-- To confirm a change, send back the revision from needs_confirm.
CREATE FUNCTION public.import_payroll(
  p_restaurant_id     uuid,
  p_payroll           jsonb,
  p_expected_revision integer DEFAULT NULL,
  p_dry_run           boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_new        jsonb;
  v_totals     jsonb;
  v_split      jsonb;
  v_id         uuid;
  v_row        payroll_imports%ROWTYPE;
  v_active     boolean;
  v_action     text;
  v_changes    jsonb := '[]';
  v_similar    date;
  v_check      date;
  v_checks     numeric;
  v_net        numeric;
  v_taxes      numeric;
  v_deductions numeric;
  v_lines      jsonb;
  v_text       text;
  v_entry      uuid;
BEGIN
  PERFORM payroll_assert_access(p_restaurant_id);
  v_new    := normalize_payroll(p_restaurant_id, p_payroll);
  v_totals := v_new->'totals';
  v_check  := (v_new->>'check_date')::date;

  -- One import at a time for each restaurant. No unique key can see that a file
  -- and a source id are the same payroll.
  IF NOT COALESCE(p_dry_run, false) THEN
    PERFORM ledger_lock_reference(p_restaurant_id, 'payroll_import', NULL, 'import');
  END IF;
  v_id := find_payroll_import(p_restaurant_id, v_new);
  SELECT * INTO v_row FROM payroll_imports WHERE id = v_id FOR UPDATE;
  -- An entry that somebody reversed on a different screen is not active.
  v_active := v_row.status = 'posted' AND EXISTS (
    SELECT 1 FROM journal_entries WHERE id = v_row.journal_entry_id AND reversed_by_entry_id IS NULL);
  v_active := COALESCE(v_active, false);

  v_checks     := COALESCE((v_new->>'check_amount')::numeric, CASE WHEN v_active THEN v_row.paper_checks END, 0);
  IF v_checks > greatest((v_totals->>'net_pay')::numeric, 0) THEN
    RAISE EXCEPTION 'The paper checks are more than the net pay' USING ERRCODE = 'LG001';
  END IF;
  v_net        := (v_totals->>'net_pay')::numeric;
  v_taxes      := (v_totals->>'employee_taxes')::numeric + (v_totals->>'employer_taxes')::numeric;
  v_deductions := (v_totals->>'deductions')::numeric + (v_totals->>'employer_contributions')::numeric;
  -- The same totals with no split keep the split that the row has.
  IF v_active AND v_new->'departments' = '[]' AND v_row.totals = v_totals THEN
    v_new := v_new || jsonb_build_object('departments', v_row.departments);
  END IF;
  v_split := payroll_split(v_totals, v_new->'departments');

  IF v_active THEN
    WITH parts AS (
      SELECT o.side, o.amounts->>'department' AS department, f.field, f.amount
      FROM (SELECT 'old' AS side, value AS amounts FROM jsonb_array_elements(v_row.departments) WHERE v_new->'departments' <> '[]'
            UNION ALL SELECT 'new', value FROM jsonb_array_elements(v_new->'departments') WHERE v_row.departments <> '[]'
            UNION ALL SELECT 'old', v_row.totals WHERE v_row.departments = '[]' OR v_new->'departments' = '[]'
            UNION ALL SELECT 'new', v_totals WHERE v_row.departments = '[]' OR v_new->'departments' = '[]') o,
           payroll_fields(o.amounts) f
    ), changes AS (
      SELECT 2 AS n, department, field, to_jsonb(COALESCE(sum(amount) FILTER (WHERE side = 'old'), 0)) AS old,
             to_jsonb(COALESCE(sum(amount) FILTER (WHERE side = 'new'), 0)) AS new
      FROM parts GROUP BY department, field
      UNION ALL SELECT 1, NULL, x.field, x.old, x.new
      FROM (VALUES ('run_type', to_jsonb(v_row.run_type), v_new->'run_type'),
                   ('period_start', to_jsonb(v_row.period_start), v_new->'period_start'),
                   ('period_end', to_jsonb(v_row.period_end), v_new->'period_end'),
                   ('check_date', to_jsonb(v_row.check_date), v_new->'check_date'),
                   ('paper_checks', to_jsonb(v_row.paper_checks), to_jsonb(v_checks)),
                   ('departments', to_jsonb(jsonb_array_length(v_row.departments)),
                                   to_jsonb(jsonb_array_length(v_new->'departments')))) x(field, old, new)
      -- A split of the departments shows its own differences.
      WHERE x.field <> 'departments' OR v_row.departments = '[]' OR v_new->'departments' = '[]'
    )
    SELECT COALESCE(jsonb_agg(jsonb_build_object('department', department, 'field', field, 'old', old, 'new', new)
                              ORDER BY n, department COLLATE "C", field COLLATE "C"), '[]')
      INTO v_changes FROM changes WHERE old <> new;
    IF v_changes = '[]' THEN
      IF NOT p_dry_run AND v_row.source_payroll_id IS NULL AND v_new->>'source_payroll_id' IS NOT NULL THEN
        UPDATE payroll_imports SET source_payroll_id = (v_new->>'source_payroll_id')::uuid WHERE id = v_row.id;
      END IF;
      RETURN jsonb_build_object('action', 'unchanged', 'import_id', v_row.id, 'revision', v_row.revision,
                                'journal_entry_id', v_row.journal_entry_id, 'changes', v_changes);
    END IF;
    v_action := CASE WHEN p_dry_run OR p_expected_revision IS DISTINCT FROM v_row.revision
                     THEN 'needs_confirm' ELSE 'replaced' END;
  ELSE
    -- A confirm of a change that a different user undid needs a new confirm.
    v_action := CASE WHEN v_row.id IS NOT NULL AND p_expected_revision <> v_row.revision
                     THEN 'needs_confirm' ELSE 'new' END;
    SELECT p.check_date INTO v_similar FROM payroll_imports p
    WHERE p.restaurant_id = p_restaurant_id AND p.provider = v_new->>'provider' AND p.status = 'posted'
      AND p.period_start = (v_new->>'period_start')::date AND p.period_end = (v_new->>'period_end')::date
      AND (p.totals = v_totals OR (p.run_type = 'regular') = (v_new->>'run_type' = 'regular'))
    ORDER BY p.check_date DESC LIMIT 1;
    -- A first post, or a post after a reversal, uses the accounts of today.
    v_row.net_pay_account_id    := NULL;
    v_row.taxes_account_id      := NULL;
    v_row.deductions_account_id := NULL;
  END IF;

  IF v_net <> 0 AND v_row.net_pay_account_id IS NULL THEN
    v_row.net_pay_account_id := payroll_account(p_restaurant_id, 'net_pay_payable');
  END IF;
  IF v_taxes <> 0 AND v_row.taxes_account_id IS NULL THEN
    v_row.taxes_account_id := payroll_account(p_restaurant_id, 'payroll_taxes_payable');
  END IF;
  IF ((v_totals->>'deductions')::numeric <> 0 OR (v_totals->>'employer_contributions')::numeric <> 0)
     AND v_row.deductions_account_id IS NULL THEN
    v_row.deductions_account_id := payroll_account(p_restaurant_id, 'payroll_deductions_payable');
  END IF;
  v_lines := payroll_entry_lines(p_restaurant_id, v_split, v_row.net_pay_account_id,
                                 v_row.taxes_account_id, v_row.deductions_account_id);

  IF v_lines = '[]' THEN
    IF v_active THEN
      RAISE EXCEPTION 'All totals of this payroll are now zero. Undo the payroll' USING ERRCODE = 'LG001';
    END IF;
    RETURN jsonb_build_object('action', 'nothing_to_post', 'import_id', NULL, 'revision', 0, 'changes', v_changes);
  END IF;

  IF p_dry_run OR v_action = 'needs_confirm' THEN
    RETURN jsonb_build_object(
      'action', v_action, 'import_id', v_row.id, 'revision', COALESCE(v_row.revision, 0), 'changes', v_changes,
      'similar_check_date', v_similar,
      'totals', jsonb_build_object('net_pay', v_net - v_checks, 'paper_checks', v_checks,
                                   'taxes', v_taxes, 'deductions', v_deductions),
      'lines', (SELECT jsonb_agg(l || jsonb_build_object('account_code', a.account_code, 'account_name', a.account_name)
                                 ORDER BY n)
                FROM jsonb_array_elements(v_lines) WITH ORDINALITY AS t(l, n)
                JOIN chart_of_accounts a ON a.id = (l->>'account_id')::uuid));
  END IF;

  v_text := format('Payroll %s to %s', v_new->>'period_start', v_new->>'period_end');
  IF v_row.id IS NULL THEN
    v_row.id := gen_random_uuid();
    v_row.revision := 0;
  END IF;
  IF v_action = 'replaced' AND v_row.check_date = v_check
     AND v_row.period_start = (v_new->>'period_start')::date AND v_row.period_end = (v_new->>'period_end')::date
     AND v_lines = payroll_entry_lines(
       p_restaurant_id, payroll_split(v_row.totals, v_row.departments),
       v_row.net_pay_account_id, v_row.taxes_account_id, v_row.deductions_account_id) THEN
    -- Only data outside the entry changed, for example the paper checks.
    v_entry := v_row.journal_entry_id;
  ELSE
    -- replace_journal_entry does not compare the line text. The text holds the
    -- department, so reverse and post here.
    IF v_action = 'replaced' THEN
      PERFORM reverse_journal_entry(v_row.journal_entry_id, 'The payroll changed at the source', NULL, 'import');
    END IF;
    v_entry := post_journal_entry(p_restaurant_id, v_check, v_text, v_lines, 'payroll', v_row.id, '', 'import');
  END IF;

  INSERT INTO payroll_imports AS p (
    id, restaurant_id, provider, source_payroll_id, run_type, period_start, period_end, check_date, totals, departments,
    net_pay, paper_checks, taxes, deductions, net_pay_account_id, taxes_account_id, deductions_account_id,
    journal_entry_id, status, revision, created_by)
  VALUES (
    v_row.id, p_restaurant_id, v_new->>'provider',
    COALESCE((v_new->>'source_payroll_id')::uuid, v_row.source_payroll_id), v_new->>'run_type',
    (v_new->>'period_start')::date, (v_new->>'period_end')::date, v_check, v_totals, v_new->'departments',
    v_net - v_checks, v_checks, v_taxes, v_deductions,
    v_row.net_pay_account_id, v_row.taxes_account_id, v_row.deductions_account_id,
    v_entry, 'posted', v_row.revision + 1, auth.uid())
  ON CONFLICT (id) DO UPDATE SET
    source_payroll_id = excluded.source_payroll_id, run_type = excluded.run_type,
    period_start = excluded.period_start, period_end = excluded.period_end, check_date = excluded.check_date,
    totals = excluded.totals, departments = excluded.departments,
    net_pay = excluded.net_pay, paper_checks = excluded.paper_checks, taxes = excluded.taxes, deductions = excluded.deductions,
    net_pay_account_id = excluded.net_pay_account_id, taxes_account_id = excluded.taxes_account_id,
    deductions_account_id = excluded.deductions_account_id, journal_entry_id = excluded.journal_entry_id,
    status = 'posted', revision = excluded.revision, updated_at = now();

  v_action := CASE v_action WHEN 'new' THEN 'posted' ELSE v_action END;
  -- The history has a wider group of readers. It gets no department amounts.
  PERFORM log_ledger_event(p_restaurant_id, 'payroll_' || v_action, 'payroll_import', v_row.id, NULL,
    jsonb_build_object('revision', v_row.revision + 1, 'check_date', v_check, 'journal_entry_id', v_entry,
                       'net_pay', v_net - v_checks, 'paper_checks', v_checks, 'taxes', v_taxes, 'deductions', v_deductions),
    NULL, 'import');
  RETURN jsonb_build_object('action', v_action, 'import_id', v_row.id, 'revision', v_row.revision + 1,
                            'journal_entry_id', v_entry, 'changes', v_changes);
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
  IF EXISTS (SELECT 1 FROM payroll_bank_matches m JOIN journal_entries e ON e.id = m.journal_entry_id
             WHERE m.payroll_import_id = p_import_id AND e.reversed_by_entry_id IS NULL) THEN
    RAISE EXCEPTION 'This payroll has a bank match. Undo the match first' USING ERRCODE = 'LG006';
  END IF;
  v_reversal := reverse_journal_entry(v_row.journal_entry_id, p_reason, p_reversal_date);
  IF v_row.status = 'posted' THEN
    UPDATE payroll_imports SET status = 'reversed', revision = revision + 1, updated_at = now() WHERE id = p_import_id;
    PERFORM log_ledger_event(v_row.restaurant_id, 'payroll_reversed', 'payroll_import', p_import_id, NULL, NULL, p_reason);
  END IF;
  RETURN v_reversal;
END $$;

CREATE FUNCTION public.get_payroll_imports(p_restaurant_id uuid, p_limit integer DEFAULT 50)
RETURNS TABLE (id uuid, provider text, run_type text, period_start date, period_end date, check_date date,
               net_pay numeric, paper_checks numeric, taxes numeric, deductions numeric,
               net_pay_open numeric, paper_checks_open numeric, taxes_open numeric, deductions_open numeric,
               matches jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  PERFORM payroll_assert_access(p_restaurant_id, 'view:transactions');
  RETURN QUERY
  SELECT p.id, p.provider, p.run_type, p.period_start, p.period_end, p.check_date,
         p.net_pay, p.paper_checks, p.taxes, p.deductions,
         p.net_pay - m.net_pay, p.paper_checks - m.paper_checks, p.taxes - m.taxes, p.deductions - m.deductions, m.matches
  FROM payroll_imports p
  JOIN journal_entries posted ON posted.id = p.journal_entry_id AND posted.reversed_by_entry_id IS NULL
  CROSS JOIN LATERAL (
    SELECT COALESCE(sum(b.amount) FILTER (WHERE b.kind = 'net_pay'), 0) AS net_pay,
           COALESCE(sum(b.amount) FILTER (WHERE b.kind = 'paper_checks'), 0) AS paper_checks,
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
  LIMIT least(greatest(p_limit, 1), 1000);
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
  v_sign       integer;
BEGIN
  SELECT restaurant_id INTO v_restaurant FROM bank_transactions WHERE id = p_bank_transaction_id;
  PERFORM payroll_assert_access(v_restaurant);
  -- Check the types before a cast, so that no error text repeats a value.
  IF p_allocations IS NULL OR jsonb_typeof(p_allocations) <> 'array' OR jsonb_array_length(p_allocations) = 0
     OR EXISTS (SELECT 1 FROM jsonb_array_elements(p_allocations) a
                WHERE COALESCE(a->>'payroll_import_id', '') !~ '^[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$'
                   OR COALESCE(a->>'kind', '') NOT IN ('net_pay', 'paper_checks', 'taxes', 'deductions')
                   OR COALESCE(jsonb_typeof(a->'amount'), '') <> 'number') THEN
    RAISE EXCEPTION 'A match needs a payroll, a kind and an amount for each part' USING ERRCODE = 'LG001';
  END IF;

  -- Lock order: payroll rows by id, the bank line, then the kernel.
  SELECT array_agg(DISTINCT x.payroll_import_id) INTO v_imports
  FROM jsonb_to_recordset(p_allocations) AS x(payroll_import_id uuid);
  PERFORM 1 FROM payroll_imports
  WHERE id = ANY (v_imports) AND restaurant_id = v_restaurant ORDER BY id FOR UPDATE;
  SELECT count(*) INTO v_count FROM payroll_imports
  WHERE id = ANY (v_imports) AND restaurant_id = v_restaurant AND status = 'posted';
  IF v_count <> cardinality(v_imports) THEN
    RAISE EXCEPTION 'Payroll not found' USING ERRCODE = 'LG006';
  END IF;
  PERFORM ledger_lock_bank_lines(ARRAY[p_bank_transaction_id]);
  SELECT * INTO v_txn FROM bank_transactions WHERE id = p_bank_transaction_id;

  IF v_txn.is_reconciled THEN
    RAISE EXCEPTION 'This bank line is reconciled. Undo that first' USING ERRCODE = 'LG006';
  END IF;
  IF v_txn.is_transfer THEN
    RAISE EXCEPTION 'This bank line is a transfer. Undo that first' USING ERRCODE = 'LG006';
  END IF;
  -- A withdrawal pays a positive amount. A deposit pays back a negative amount.
  v_sign := -sign(v_txn.amount);
  IF (SELECT count(*) <> count(DISTINCT (x.payroll_import_id, x.kind))
             OR count(*) FILTER (WHERE x.amount <= 0 OR x.amount <> round(x.amount, 2)) > 0
             OR sum(x.amount) <> abs(v_txn.amount)
      FROM jsonb_to_recordset(p_allocations) AS x(payroll_import_id uuid, kind text, amount numeric)) THEN
    RAISE EXCEPTION 'The amounts must add up to the bank line' USING ERRCODE = 'LG001';
  END IF;
  IF EXISTS (
    SELECT 1 FROM jsonb_to_recordset(p_allocations) AS x(payroll_import_id uuid, kind text, amount numeric)
    JOIN payroll_imports p ON p.id = x.payroll_import_id
    WHERE x.amount > v_sign * (
      CASE x.kind WHEN 'net_pay' THEN p.net_pay WHEN 'paper_checks' THEN p.paper_checks
                  WHEN 'taxes' THEN p.taxes ELSE p.deductions END
      - payroll_paid_amount(p.id, x.kind, p_bank_transaction_id))
  ) THEN
    RAISE EXCEPTION 'The match is more than the amount to pay' USING ERRCODE = 'LG001';
  END IF;

  SELECT jsonb_agg(jsonb_build_object(
           'account_id', CASE x.kind WHEN 'taxes' THEN p.taxes_account_id
                                     WHEN 'deductions' THEN p.deductions_account_id ELSE p.net_pay_account_id END,
           'debit', CASE WHEN v_sign > 0 THEN x.amount ELSE 0 END,
           'credit', CASE WHEN v_sign > 0 THEN 0 ELSE x.amount END,
           'description', CASE x.kind WHEN 'net_pay' THEN 'Net pay' WHEN 'paper_checks' THEN 'Paper checks'
                                      WHEN 'taxes' THEN 'Payroll taxes' ELSE 'Payroll deductions' END
                          || ' for ' || p.check_date)
         ORDER BY p.id, x.kind)
    INTO v_lines
  FROM jsonb_to_recordset(p_allocations) AS x(payroll_import_id uuid, kind text, amount numeric)
  JOIN payroll_imports p ON p.id = x.payroll_import_id;

  v_result := post_bank_transaction_entry(p_bank_transaction_id, v_lines, 'Payroll payment');
  v_entry := (v_result->>'journal_entry_id')::uuid;

  DELETE FROM payroll_bank_matches WHERE bank_transaction_id = p_bank_transaction_id;
  INSERT INTO payroll_bank_matches
    (bank_transaction_id, payroll_import_id, kind, restaurant_id, amount, journal_entry_id, created_by)
  SELECT p_bank_transaction_id, x.payroll_import_id, x.kind, v_restaurant, v_sign * x.amount, v_entry, auth.uid()
  FROM jsonb_to_recordset(p_allocations) AS x(payroll_import_id uuid, kind text, amount numeric);

  -- The bank page shows one category, or a split.
  v_count := jsonb_array_length(v_lines);
  DELETE FROM bank_transaction_splits WHERE transaction_id = p_bank_transaction_id;
  IF v_count > 1 THEN
    INSERT INTO bank_transaction_splits (transaction_id, category_id, amount, description)
    SELECT p_bank_transaction_id, x.account_id, x.debit + x.credit, x.description
    FROM jsonb_to_recordset(v_lines) AS x(account_id uuid, debit numeric, credit numeric, description text);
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
  PERFORM ledger_lock_bank_lines(ARRAY[p_bank_transaction_id]);
  SELECT * INTO v_txn FROM bank_transactions WHERE id = p_bank_transaction_id;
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

-- Bank lines that can pay a payroll. kinds is set when the open amounts of
-- those kinds add up to the line. A paper check can clear many weeks later.
CREATE FUNCTION public.suggest_payroll_withdrawals(p_import_id uuid)
RETURNS TABLE (bank_transaction_id uuid, entry_day date, description text, amount numeric, is_deposit boolean, kinds text[])
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_row      payroll_imports%ROWTYPE;
  v_timezone text;
BEGIN
  SELECT * INTO v_row FROM payroll_imports WHERE id = p_import_id;
  PERFORM payroll_assert_access(v_row.restaurant_id, 'view:transactions');
  SELECT timezone INTO v_timezone FROM restaurants WHERE id = v_row.restaurant_id;

  RETURN QUERY
  -- A withdrawal pays a positive open amount. A deposit pays back a negative one,
  -- for example after the source corrects a paid payroll down.
  WITH RECURSIVE open_amounts AS (
    SELECT o.n, o.kind, sign(o.amount) AS side, abs(o.amount) AS amount
    FROM (SELECT v.n, v.kind, v.payable - payroll_paid_amount(p_import_id, v.kind) AS amount
          FROM (VALUES (1, 'net_pay', v_row.net_pay), (2, 'paper_checks', v_row.paper_checks),
                       (3, 'taxes', v_row.taxes), (4, 'deductions', v_row.deductions)) v(n, kind, payable)) o
    WHERE o.amount <> 0
  ), sets AS (
    SELECT o.n AS last_n, o.side, ARRAY[o.kind] AS kinds, o.amount FROM open_amounts o
    UNION ALL
    SELECT o.n, s.side, s.kinds || o.kind, s.amount + o.amount
    FROM sets s JOIN open_amounts o ON o.n > s.last_n AND o.side = s.side
  )
  SELECT t.id, bank_txn_entry_day(t.transaction_date, v_timezone), t.description, abs(t.amount), t.amount > 0, x.kinds
  FROM bank_transactions t
  CROSS JOIN LATERAL (SELECT concat_ws(' ', t.description, t.merchant_name) ILIKE '%' || v_row.provider || '%' AS is_named) n
  LEFT JOIN LATERAL (
    -- A line from the provider is never a paper check. A TAX line is for taxes first.
    SELECT s.kinds FROM sets s
    WHERE s.side * s.amount = -t.amount AND NOT (n.is_named AND 'paper_checks' = ANY (s.kinds))
    ORDER BY (t.description ~* '\mtax(es)?\M' AND s.kinds = ARRAY['taxes']) DESC, cardinality(s.kinds), s.last_n
    LIMIT 1
  ) x ON true
  WHERE t.restaurant_id = v_row.restaurant_id AND t.amount <> 0
    AND NOT t.is_reconciled AND NOT t.is_transfer AND t.excluded_reason IS NULL
    AND t.transaction_date >= v_row.check_date - 11
    AND t.transaction_date <  v_row.check_date + 91
    AND NOT EXISTS (
      SELECT 1 FROM payroll_bank_matches m JOIN journal_entries e ON e.id = m.journal_entry_id
      WHERE m.bank_transaction_id = t.id AND e.reversed_by_entry_id IS NULL)
    AND EXISTS (SELECT 1 FROM open_amounts o WHERE o.side = -sign(t.amount))
    AND (((x.kinds IS NOT NULL OR n.is_named)
          AND t.transaction_date < v_row.check_date + 12)
         OR (concat_ws(' ', t.description, t.merchant_name) ~* '\m(check|chk)\M'
             AND -t.amount <= (SELECT max(o.amount) FROM open_amounts o WHERE o.side = 1 AND o.kind IN ('net_pay', 'paper_checks'))
             AND t.amount < 0))
  ORDER BY (x.kinds IS NULL), abs(t.transaction_date::date - v_row.check_date), t.id
  LIMIT 50;
END $$;

-- ---------------------------------------------------------------------------
-- 6. Month end entry
-- ---------------------------------------------------------------------------

-- The estimate for days worked and not yet paid. p_month is any day of the month.
-- It checks no access: get_payroll_accrual and the close check call it.
CREATE FUNCTION public.payroll_accrual_estimate(p_restaurant_id uuid, p_month date)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_end         date := (date_trunc('month', p_month) + interval '1 month - 1 day')::date;
  v_last        date;
  v_departments jsonb;
  v_total       numeric;
  v_gap_parts   integer;
  v_entry       uuid;
  v_posted      jsonb;
  v_posted_sum  numeric;
BEGIN
  SELECT max(period_end) INTO v_last FROM payroll_imports
  WHERE restaurant_id = p_restaurant_id AND status = 'posted' AND run_type = 'regular' AND period_start <= v_end;

  -- Part 1: a payroll with work before the month end and a later check date.
  -- Part 2: the days after the last regular payroll of each pay schedule, at its
  -- daily cost. A later payroll replaces an older one, except when it belongs to a
  -- second schedule. A second schedule has a different length, and one of its
  -- payrolls ran at the same time as the older one.
  WITH regular AS (
    SELECT *, period_end - period_start + 1 AS period_days FROM payroll_imports
    WHERE restaurant_id = p_restaurant_id AND status = 'posted' AND run_type = 'regular' AND period_start <= v_end
  ), parts AS (
    SELECT payroll_split(totals, departments) AS split, (least(period_end, v_end) - period_start + 1)::numeric AS days,
           (period_end - period_start + 1) AS period_days, false AS is_gap
    FROM payroll_imports
    WHERE restaurant_id = p_restaurant_id AND status = 'posted' AND period_start <= v_end AND check_date > v_end
    UNION ALL
    SELECT payroll_split(r.totals, r.departments), v_end - r.period_end, r.period_days, true
    FROM regular r
    WHERE v_end - r.period_end BETWEEN 1 AND 31 AND NOT EXISTS (
      SELECT 1 FROM regular later
      WHERE later.period_start > r.period_end AND (
        abs(later.period_days - r.period_days) <= 3
        OR NOT EXISTS (
          SELECT 1 FROM regular o
          WHERE o.id <> r.id AND abs(o.period_days - later.period_days) <= 3
            AND o.period_start <= r.period_end AND o.period_end >= r.period_start)))
  ), costs AS (
    SELECT d->>'department' AS department,
           round(sum((SELECT COALESCE(sum(w.value::numeric), 0) FROM jsonb_each_text(d->'wages') w)
                     * days / period_days), 2) AS wages,
           round(sum((d->>'employer_taxes')::numeric * days / period_days), 2) AS employer_taxes
    FROM parts, jsonb_array_elements(split) d
    GROUP BY 1
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object('department', department, 'wages', greatest(wages, 0),
                    'employer_taxes', greatest(employer_taxes, 0)) ORDER BY department COLLATE "C"), '[]'),
         COALESCE(sum(greatest(wages, 0) + greatest(employer_taxes, 0)), 0),
         (SELECT count(*) FROM parts WHERE is_gap)
    INTO v_departments, v_total, v_gap_parts
  FROM costs WHERE wages > 0 OR employer_taxes > 0;

  SELECT id, total_debit INTO v_entry, v_posted_sum FROM journal_entries
  WHERE restaurant_id = p_restaurant_id AND reference_type = 'payroll_accrual' AND reference_id IS NULL
    AND reference_key = to_char(v_end, 'YYYY-MM') AND reversed_by_entry_id IS NULL AND reverses_entry_id IS NULL;
  -- post_payroll_accrual writes the text "<department>: <label>" on each line.
  SELECT COALESCE(jsonb_agg(jsonb_build_object('department', x.department, 'wages', x.wages, 'employer_taxes', x.employer_taxes)
                            ORDER BY x.department COLLATE "C"), '[]') INTO v_posted
  FROM (
    SELECT regexp_replace(description, ': (wages|employer taxes) not yet paid$', '') AS department,
           COALESCE(sum(debit_amount) FILTER (WHERE description LIKE '%: wages not yet paid'), 0) AS wages,
           COALESCE(sum(debit_amount) FILTER (WHERE description LIKE '%: employer taxes not yet paid'), 0) AS employer_taxes
    FROM journal_entry_lines WHERE journal_entry_id = v_entry AND debit_amount > 0 GROUP BY 1
  ) x;

  RETURN jsonb_build_object(
    'month_end', v_end, 'reversal_date', v_end + 1,
    'basis', CASE WHEN v_last IS NULL THEN 'none' WHEN v_end - v_last > 31 THEN 'stale' ELSE 'estimate' END,
    'last_period_end', v_last, 'uses_daily_cost', v_gap_parts > 0,
    'departments', v_departments, 'total', v_total,
    'nothing_owed', EXISTS (SELECT 1 FROM payroll_accrual_waivers
                            WHERE restaurant_id = p_restaurant_id AND month = to_char(v_end, 'YYYY-MM')),
    'posted', v_entry IS NOT NULL, 'posted_total', v_posted_sum, 'posted_departments', v_posted);
END $$;

CREATE FUNCTION public.get_payroll_accrual(p_restaurant_id uuid, p_month date)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  PERFORM payroll_assert_access(p_restaurant_id, 'view:transactions');
  RETURN payroll_accrual_estimate(p_restaurant_id, p_month);
END $$;

-- Post the month end entry and its reversal on the first day of the next month.
-- Both stay active. p_departments replaces the estimate. When it has no amount, the
-- function records that nothing is owed for the month.
CREATE FUNCTION public.post_payroll_accrual(p_restaurant_id uuid, p_month date, p_departments jsonb DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_end         date := (date_trunc('month', p_month) + interval '1 month - 1 day')::date;
  v_key         text := to_char(p_month, 'YYYY-MM');
  v_departments jsonb := p_departments;
  v_lines       jsonb;
  v_total       numeric;
  v_account     uuid;
  v_split       jsonb;
  v_old         jsonb;
  v_entry       jsonb;
  v_reversal    jsonb;
BEGIN
  PERFORM payroll_assert_access(p_restaurant_id);
  PERFORM ledger_assert_open_date(p_restaurant_id, v_end);
  PERFORM ledger_assert_open_date(p_restaurant_id, v_end + 1);
  -- One lock for the pair, so two users cannot mix their two entries.
  PERFORM ledger_lock_reference(p_restaurant_id, 'payroll_accrual', NULL, v_key);

  IF v_departments IS NULL THEN
    v_departments := payroll_accrual_estimate(p_restaurant_id, p_month)->'departments';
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

  v_old := payroll_accrual_estimate(p_restaurant_id, p_month);
  SELECT jsonb_agg(jsonb_build_object(
           'account_id', x.account_id, 'description', x.department || ': ' || x.label, 'debit', x.amount, 'credit', 0,
           'segment_id', resolve_segment(p_restaurant_id, x.account_id))
         ORDER BY x.department COLLATE "C", x.role), sum(x.amount)
    INTO v_lines, v_total
  FROM (
    SELECT a.*, payroll_account(p_restaurant_id, a.role, a.department) AS account_id FROM (
    SELECT payroll_department_name(p_restaurant_id, d->'department') AS department, r.role, r.label,
           payroll_amount(d->r.field) AS amount
    FROM jsonb_array_elements(v_departments) d,
         (VALUES ('wages', 'wages', 'wages not yet paid'),
                 ('employer_taxes', 'employer_taxes', 'employer taxes not yet paid')) r(role, field, label)
    OFFSET 0
    ) a WHERE a.amount <> 0
  ) x;
  IF v_lines IS NULL THEN
    IF p_departments IS NULL THEN
      RAISE EXCEPTION 'There is no amount to post' USING ERRCODE = 'LG001';
    END IF;
    PERFORM reverse_payroll_accrual(p_restaurant_id, p_month, 'Nothing is owed at the end of the month');
    INSERT INTO payroll_accrual_waivers (restaurant_id, month, created_by) VALUES (p_restaurant_id, v_key, auth.uid())
    ON CONFLICT DO NOTHING;
    PERFORM log_ledger_event(p_restaurant_id, 'payroll_nothing_owed', 'payroll_accrual', NULL, NULL,
                             jsonb_build_object('month', v_key));
    RETURN jsonb_build_object('action', 'nothing_owed', 'total', 0);
  END IF;

  -- replace_journal_entry does not compare the line text. The text holds the
  -- department, so a move between departments reverses the old pair here.
  SELECT jsonb_agg(jsonb_build_object('department', x.department, 'wages', x.wages, 'employer_taxes', x.employer_taxes)
                   ORDER BY x.department COLLATE "C") INTO v_split
  FROM (SELECT btrim(d->>'department') AS department, sum(payroll_amount(d->'wages')) AS wages,
               sum(payroll_amount(d->'employer_taxes')) AS employer_taxes
        FROM jsonb_array_elements(v_departments) d GROUP BY 1) x
  WHERE x.wages <> 0 OR x.employer_taxes <> 0;
  IF (v_old->>'posted')::boolean AND v_old->'posted_departments' <> v_split THEN
    PERFORM reverse_payroll_accrual(p_restaurant_id, p_month, 'The month end payroll amount changed');
  END IF;
  DELETE FROM payroll_accrual_waivers WHERE restaurant_id = p_restaurant_id AND month = v_key;

  v_account := payroll_account(p_restaurant_id, 'accrued_payroll');
  v_lines := v_lines || jsonb_build_array(jsonb_build_object(
    'account_id', v_account, 'description', 'Payroll not yet paid', 'debit', 0, 'credit', v_total));

  v_entry := replace_journal_entry(p_restaurant_id, v_end, 'Payroll not yet paid, ' || v_key, v_lines,
    'payroll_accrual', NULL, v_key, 'user', 'adjusting', 'The month end payroll amount changed');
  SELECT jsonb_agg(l || jsonb_build_object('debit', l->'credit', 'credit', l->'debit')) INTO v_lines
  FROM jsonb_array_elements(v_lines) l;
  v_reversal := replace_journal_entry(p_restaurant_id, v_end + 1, 'Reverse payroll not yet paid, ' || v_key, v_lines,
    'payroll_accrual_reversal', NULL, v_key, 'user', 'adjusting', 'The month end payroll amount changed');
  RETURN jsonb_build_object('action', CASE WHEN (v_old->>'posted')::boolean AND v_entry->>'action' = 'posted'
                                           THEN 'replaced' ELSE v_entry->>'action' END,
                            'journal_entry_id', v_entry->'journal_entry_id',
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
  DELETE FROM payroll_accrual_waivers WHERE restaurant_id = p_restaurant_id AND month = v_key;
  RETURN v_count;
END $$;

-- ---------------------------------------------------------------------------
-- 7. Close check and the report of old lines
-- ---------------------------------------------------------------------------

-- The contract is in docs/accounting/CONTRACTS.md. The caller checks the access
-- and takes the lock.
CREATE OR REPLACE FUNCTION public.ledger_close_check_payroll(p_restaurant_id uuid, p_start date, p_end date)
RETURNS TABLE (check_key text, status text, count integer, detail text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_timezone text;
  v_estimate jsonb;
  v_lost     integer;
  v_lines    integer;
  v_accrual  integer := 0;
  v_known    boolean;
BEGIN
  SELECT timezone INTO v_timezone FROM restaurants WHERE id = p_restaurant_id;
  SELECT count(*) INTO v_lost
  FROM payroll_imports p LEFT JOIN journal_entries e ON e.id = p.journal_entry_id
  WHERE p.restaurant_id = p_restaurant_id AND p.status = 'posted' AND p.check_date BETWEEN p_start AND p_end
    AND (e.id IS NULL OR e.reversed_by_entry_id IS NOT NULL);
  SELECT count(*) INTO v_lines
  FROM bank_transactions t
  WHERE t.restaurant_id = p_restaurant_id AND NOT t.is_categorized AND NOT t.is_transfer AND t.excluded_reason IS NULL
    AND t.transaction_date >= p_start - 1 AND t.transaction_date < p_end + 2
    AND bank_txn_entry_day(t.transaction_date, v_timezone) BETWEEN p_start AND p_end
    AND concat_ws(' ', t.description, t.merchant_name) ILIKE '%gusto%';
  -- A payroll near the month means that the restaurant uses payroll here.
  v_known := EXISTS (SELECT 1 FROM payroll_imports p
                     WHERE p.restaurant_id = p_restaurant_id AND p.status = 'posted'
                       AND p.period_start <= p_end AND p.period_end >= p_start - 92);
  IF v_known THEN
    v_estimate := payroll_accrual_estimate(p_restaurant_id, p_end);
    IF NOT (v_estimate->>'posted')::boolean AND NOT (v_estimate->>'nothing_owed')::boolean
       AND ((v_estimate->>'total')::numeric > 0 OR v_estimate->>'basis' = 'stale') THEN
      v_accrual := 1;
    END IF;
  END IF;

  RETURN QUERY SELECT 'payroll'::text,
    CASE WHEN v_lost + v_lines + v_accrual > 0 THEN 'open' WHEN v_known THEN 'ok' ELSE 'not_applicable' END,
    v_lost + v_lines + v_accrual,
    CASE WHEN v_lost + v_lines + v_accrual = 0 AND v_known THEN 'Each payroll of the month is in the books.'
         WHEN v_lost + v_lines + v_accrual = 0 THEN 'This restaurant has no payroll near this month.'
         ELSE 'Payroll has open items: ' || concat_ws(', ',
           CASE WHEN v_lost > 0 THEN v_lost || ' payrolls with no entry' END,
           CASE WHEN v_lines > 0 THEN v_lines || ' Gusto bank lines with no match' END,
           CASE WHEN v_accrual > 0 AND v_estimate->>'basis' = 'stale' THEN 'the newer payrolls are missing'
                WHEN v_accrual > 0 THEN 'the month end entry for unpaid days is missing' END) || '.' END;
END $$;

-- The Gusto bank lines that a cost account holds. Before this package, NET went
-- to wages and TAX went to payroll tax cost. The report changes nothing.
CREATE FUNCTION public.report_old_payroll_lines(p_restaurant_id uuid, p_limit integer DEFAULT 500)
RETURNS TABLE (bank_transaction_id uuid, entry_date date, description text, amount numeric,
               account_name text, line_kind text, total_count bigint, total_amount numeric)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  PERFORM payroll_assert_access(p_restaurant_id, 'view:transactions');
  RETURN QUERY
  -- An older entry can move a line to a different account. Use the net amount of
  -- all the active entries of the line.
  SELECT x.id, x.entry_date, x.description, x.amount, x.account_name,
         CASE WHEN x.description ~* '\mtax(es)?\M' THEN 'taxes' WHEN x.description ~* '\mnet\M' THEN 'net_pay' END,
         count(*) OVER (), sum(x.amount) OVER ()
  FROM (
    SELECT t.id, min(e.entry_date) AS entry_date, t.description, a.account_name,
           sum(l.debit_amount - l.credit_amount) AS amount
    FROM bank_transactions t
    CROSS JOIN LATERAL ledger_bank_line_entries(t.restaurant_id, t.id, t.transfer_pair_id) e
    JOIN journal_entry_lines l ON l.journal_entry_id = e.entry_id
    JOIN chart_of_accounts a ON a.id = l.account_id AND a.account_type IN ('expense', 'cogs')
    WHERE t.restaurant_id = p_restaurant_id
      AND concat_ws(' ', t.description, t.merchant_name) ILIKE '%gusto%'
    GROUP BY t.id, t.description, a.id, a.account_name
    HAVING sum(l.debit_amount - l.credit_amount) <> 0
  ) x
  ORDER BY x.entry_date DESC, x.id
  LIMIT least(greatest(p_limit, 1), 1000);
END $$;

-- ---------------------------------------------------------------------------
-- 8. Grants
-- ---------------------------------------------------------------------------
DO $$
DECLARE f record;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS signature, p.proname IN (
             'setup_payroll_accounts', 'import_payroll', 'reverse_payroll_import', 'get_payroll_imports',
             'match_payroll_bank_transaction', 'unmatch_payroll_bank_transaction', 'suggest_payroll_withdrawals',
             'get_payroll_accrual', 'post_payroll_accrual', 'reverse_payroll_accrual', 'report_old_payroll_lines') AS is_open
           FROM pg_proc p
           WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN (
             'setup_payroll_accounts', 'import_payroll', 'reverse_payroll_import', 'get_payroll_imports',
             'match_payroll_bank_transaction', 'unmatch_payroll_bank_transaction', 'suggest_payroll_withdrawals',
             'get_payroll_accrual', 'post_payroll_accrual', 'reverse_payroll_accrual', 'report_old_payroll_lines',
             'payroll_assert_access', 'payroll_name_words', 'payroll_department_name', 'payroll_amount', 'payroll_fields',
             'normalize_payroll_amounts', 'normalize_payroll', 'payroll_split', 'payroll_account', 'payroll_entry_lines',
             'payroll_paid_amount', 'find_payroll_import', 'payroll_accrual_estimate', 'ledger_close_check_payroll')
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f.signature);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f.signature);
    IF f.is_open THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', f.signature);
    END IF;
  END LOOP;
END $$;
