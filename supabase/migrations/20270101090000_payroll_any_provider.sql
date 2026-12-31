-- Payroll in the ledger, from each payroll provider.
-- Design: docs/superpowers/specs/2026-12-31-payroll-any-provider-design.md.
-- Model: specs/tla/ledger-payroll/.
-- The rows and the entries that exist do not change.

-- ---------------------------------------------------------------------------
-- 1. Providers
-- ---------------------------------------------------------------------------

-- The known providers. src/lib/payrollImport/providers.ts has the same keys and names.
-- bank_pattern finds the provider in the text of a bank line. Three providers publish
-- their text. ADP: "ADP TAX", "ADP WAGE PAY". Toast Payroll: "Toast Payroll TOAST PAYR",
-- "Toast Payroll Tax Collect". Patriot: "Patriot Software PAYROLLTAX".
-- One sample statement of Paychex shows "Paychex Tps" for taxes and "Paychex Eib" for
-- the invoice. No source confirms a text for the other providers. Their pattern is the name.
-- fee_pattern finds a line that is a cost and not the payment of a payroll. NULL uses
-- the default of payroll_bank_words.
-- is_payroll_only: false when the same name also sells a different product.
CREATE FUNCTION public.payroll_known_providers()
RETURNS TABLE (provider text, label text, bank_pattern text, fee_pattern text, is_payroll_only boolean)
LANGUAGE sql IMMUTABLE SET search_path TO 'public', 'pg_temp' AS $$
  VALUES
    ('adp',         'ADP',                '\madp\M',                           '\m(fees?|subscription|invoices?|billing|pay-by-pay)\M', true),
    ('gusto',       'Gusto',              'gusto',                             '\m(fees?|subscription)\M', true),
    ('homebase',    'Homebase Payroll',   '\mhomebase\M',                      NULL, false),
    ('onpay',       'OnPay',              '\monpay\M',                         NULL, true),
    ('patriot',     'Patriot Software',   '\mpatriot software\M',              NULL, true),
    ('paychex',     'Paychex',            '\mpaychex\M',                       '\m(fees?|subscription|invoices?|billing|eib)\M', true),
    ('paycom',      'Paycom',             '\mpaycom\M',                        NULL, true),
    ('paycor',      'Paycor',             '\mpaycor\M',                        NULL, true),
    ('paylocity',   'Paylocity',          '\mpaylocity\M',                     NULL, true),
    ('quickbooks',  'QuickBooks Payroll', '\m(quickbooks|intuit) *payroll\M',  NULL, true),
    ('rippling',    'Rippling',           '\mrippling\M',                      NULL, true),
    ('square',      'Square Payroll',     '\msquare *payroll\M',               NULL, true),
    ('surepayroll', 'SurePayroll',        '\msurepayroll\M',                   NULL, true),
    ('toast',       'Toast Payroll',      '\mtoast *payr(oll)?\M',             NULL, true);
$$;

-- The identity of a provider. "Blue Harbor Pay" and "blue-harbor pay" are one provider.
CREATE FUNCTION public.payroll_provider_key(p_provider text, p_name text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path TO 'public', 'pg_temp' AS $$
  SELECT CASE WHEN p_provider = 'other' THEN 'other:' || lower(regexp_replace(p_name, '[^[:alnum:]]+', '', 'g'))
              ELSE p_provider END;
$$;

CREATE FUNCTION public.payroll_provider_label(p_provider text, p_name text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path TO 'public', 'pg_temp' AS $$
  SELECT COALESCE(p_name, (SELECT k.label FROM payroll_known_providers() k WHERE k.provider = p_provider), p_provider);
$$;

-- The pattern for the bank text of one provider. A bank transfer (ACH) shows 16
-- characters of a company name, so the pattern uses only these. When they hold only
-- common words, for example "Payroll", they find too many lines and give no pattern.
-- "Joe's Pay" also finds "JOES PAY", so a mark between two words is optional.
CREATE FUNCTION public.payroll_bank_pattern(p_provider text, p_name text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path TO 'public', 'pg_temp' AS $$
  SELECT CASE
    WHEN p_provider <> 'other' THEN (SELECT k.bank_pattern FROM payroll_known_providers() k WHERE k.provider = p_provider)
    WHEN NOT payroll_name_words(left(btrim(p_name), 16)) <@ ARRAY[
      'ach', 'bank', 'by', 'cash', 'check', 'checks', 'company', 'debit', 'deposit', 'direct', 'hand', 'house', 'in', 'inc',
      'manual', 'my', 'none', 'other', 'our', 'pay', 'payment', 'payments', 'payroll', 'provider', 'service', 'services',
      'software', 'staff', 'tax', 'taxes', 'the', 'transfer', 'wages']
      THEN '\m' || array_to_string(ARRAY(
             SELECT w.word FROM regexp_split_to_table(lower(left(btrim(p_name), 16)), '[^[:alnum:]]+') WITH ORDINALITY AS w(word, n)
             WHERE w.word <> '' ORDER BY w.n), '[^[:alnum:]]*')
           || CASE WHEN length(btrim(p_name)) > 16 THEN '' ELSE '\M' END
  END;
$$;

-- ---------------------------------------------------------------------------
-- 2. Columns
-- ---------------------------------------------------------------------------

DROP INDEX public.payroll_imports_source_uniq;
DROP INDEX public.payroll_imports_file_uniq;
ALTER TABLE public.payroll_imports
  DROP CONSTRAINT payroll_imports_provider_check,
  ALTER COLUMN source_payroll_id TYPE text USING source_payroll_id::text,
  -- The name that the user gives. Only the provider "other" has one.
  ADD COLUMN provider_name text;
ALTER TABLE public.payroll_imports
  ADD CONSTRAINT payroll_imports_provider_check CHECK (provider IN (
    'gusto', 'adp', 'homebase', 'onpay', 'patriot', 'paychex', 'paycom', 'paycor', 'paylocity', 'quickbooks',
    'rippling', 'square', 'surepayroll', 'toast', 'other')),
  ADD CONSTRAINT payroll_imports_provider_name_check CHECK ((provider = 'other') = (provider_name IS NOT NULL)),
  ADD COLUMN provider_key text NOT NULL GENERATED ALWAYS AS (public.payroll_provider_key(provider, provider_name)) STORED;

-- The import lock holds the identity rule. These indexes are a second guard. A
-- Gusto id is a UUID, so it is unique. A different provider can use the same run
-- number again, for example each year.
CREATE UNIQUE INDEX payroll_imports_source_uniq
  ON public.payroll_imports (restaurant_id, provider_key, source_payroll_id)
  WHERE source_payroll_id IS NOT NULL AND provider = 'gusto';
CREATE UNIQUE INDEX payroll_imports_source_dates_uniq
  ON public.payroll_imports (restaurant_id, provider_key, source_payroll_id, period_start, period_end, check_date, run_type)
  WHERE source_payroll_id IS NOT NULL AND provider <> 'gusto';
CREATE UNIQUE INDEX payroll_imports_file_uniq
  ON public.payroll_imports (restaurant_id, provider_key, period_start, period_end, check_date, run_type, copy_number)
  WHERE source_payroll_id IS NULL;

ALTER TABLE public.payroll_bank_matches
  DROP CONSTRAINT payroll_bank_matches_kind_check,
  ADD CONSTRAINT payroll_bank_matches_kind_check
    CHECK (kind IN ('net_pay', 'paper_checks', 'taxes', 'deductions', 'fees'));

-- ---------------------------------------------------------------------------
-- 3. Helpers. Clients cannot call them, except get_last_payroll_provider.
-- ---------------------------------------------------------------------------

-- A text that holds all the words of an employee name.
CREATE FUNCTION public.payroll_has_employee_name(p_restaurant_id uuid, p_text text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT EXISTS (SELECT 1 FROM employees e
                 WHERE e.restaurant_id = p_restaurant_id
                   AND payroll_name_words(e.name) <@ payroll_name_words(p_text)
                   AND (cardinality(payroll_name_words(e.name)) > 1 OR payroll_name_words(e.name) = payroll_name_words(p_text)));
$$;

-- The provider that a payload names. A known name under "other" is that provider, so
-- "gusto" and Other with the name "Gusto" cannot be two providers. No row: not correct.
CREATE FUNCTION public.payroll_find_provider(p_restaurant_id uuid, p_payroll jsonb)
RETURNS TABLE (provider text, provider_name text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_name text := btrim(regexp_replace(p_payroll->>'provider_name', '\s+', ' ', 'g'));
  v_known text;
BEGIN
  IF p_payroll->>'provider' IS DISTINCT FROM 'other' THEN
    RETURN QUERY SELECT k.provider, NULL::text FROM payroll_known_providers() k WHERE k.provider = p_payroll->>'provider';
    RETURN;
  END IF;
  IF COALESCE(jsonb_typeof(p_payroll->'provider_name'), '') <> 'string' OR length(v_name) > 60
     OR v_name !~ '[[:alpha:]]' OR length(regexp_replace(v_name, '[^[:alnum:]]', '', 'g')) < 3 THEN
    -- A shorter name finds bank lines of other companies.
    RAISE EXCEPTION 'The payroll provider needs a name of 3 to 60 characters' USING ERRCODE = 'LG001';
  END IF;
  SELECT k.provider INTO v_known FROM payroll_known_providers() k
  WHERE payroll_provider_key('other', regexp_replace(k.label, '\s*\mpayroll\M', '', 'gi'))
      = payroll_provider_key('other', regexp_replace(v_name, '\s*\mpayroll\M', '', 'gi'));
  IF v_known IS NOT NULL THEN
    RETURN QUERY SELECT v_known, NULL::text;
    RETURN;
  END IF;
  -- The books hold no data about a person. No message repeats the value.
  IF length(regexp_replace(v_name, '\D', '', 'g')) >= 4 THEN
    RAISE EXCEPTION 'The name of the payroll provider cannot have four or more digits' USING ERRCODE = 'LG001';
  END IF;
  IF payroll_has_employee_name(p_restaurant_id, v_name) THEN
    RAISE EXCEPTION 'The payroll provider has the name of an employee' USING ERRCODE = 'LG001';
  END IF;
  RETURN QUERY SELECT 'other'::text, v_name;
END $$;

-- The payroll id in one fixed form. Gusto gives a UUID. The id of a different
-- provider is a short text with a number. It cannot have the shape of a social security
-- number, so a run number with only nine digits is also refused.
CREATE FUNCTION public.payroll_source_id(p_provider text, p_value jsonb)
RETURNS text LANGUAGE plpgsql IMMUTABLE SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_id text := lower(btrim(p_value #>> '{}'));
BEGIN
  IF v_id IS NULL THEN RETURN NULL; END IF;
  IF (CASE WHEN p_provider = 'gusto' THEN v_id !~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
          ELSE jsonb_typeof(p_value) <> 'string' OR length(v_id) > 64 OR v_id !~ '^[a-z0-9][a-z0-9 ._/#:-]*$'
               OR v_id !~ '\d' OR v_id ~ '\d{3}[^a-z0-9]+\d{2}[^a-z0-9]+\d{4}' OR v_id ~ '^\d{9}$' END) THEN
    RAISE EXCEPTION 'The payroll id of the source is not correct' USING ERRCODE = 'LG001';
  END IF;
  RETURN v_id;
END $$;

-- The row with the id of the source. A Gusto id is unique. A run number of a different
-- provider can come again, so the pay periods must also overlap, or the check date is equal.
-- A regular payroll and a bonus can have one run number.
CREATE FUNCTION public.payroll_row_of_source(p_restaurant_id uuid, p_payroll jsonb)
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT p.id
  FROM payroll_imports p,
       (SELECT (p_payroll->>'period_start')::date AS period_start, (p_payroll->>'period_end')::date AS period_end,
               (p_payroll->>'check_date')::date AS check_date) n
  WHERE p.restaurant_id = p_restaurant_id AND p.provider_key = p_payroll->>'provider_key'
    AND p.source_payroll_id = p_payroll->>'source_payroll_id'
    AND (p.provider = 'gusto' OR (
      (p.run_type = 'regular') = (p_payroll->>'run_type' = 'regular')
      AND (p.check_date = n.check_date OR (p.period_start <= n.period_end AND p.period_end >= n.period_start))))
  ORDER BY (p.period_start = n.period_start AND p.period_end = n.period_end) DESC, p.check_date = n.check_date DESC,
           p.run_type = p_payroll->>'run_type' DESC, p.status = 'posted' DESC, p.id
  LIMIT 1;
$$;

-- Find the row of a payroll. The id of the source wins. A file has no id, so
-- its dates and run type find the row. A payroll with an id also finds the row
-- that a file made before. Gusto's totals say only "off-cycle", and a file can
-- say "bonus". Equal totals join two names of a run that is not regular.
-- A posted payroll with the same dates under a different provider can be the same
-- payroll. The caller then needs a decision of the user.
CREATE OR REPLACE FUNCTION public.find_payroll_import(p_restaurant_id uuid, p_payroll jsonb)
RETURNS uuid LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_source text := p_payroll->>'source_payroll_id';
  v_id     uuid := payroll_row_of_source(p_restaurant_id, p_payroll);
  v_other  uuid;
  v_count  integer;
BEGIN
  IF v_id IS NULL THEN
    -- A posted row wins over an undone row. When many rows are posted, one with the
    -- same totals is the answer.
    SELECT (array_agg(id ORDER BY status = 'posted' DESC, totals = p_payroll->'totals' DESC, run_type = p_payroll->>'run_type' DESC, id))[1],
           CASE WHEN count(*) FILTER (WHERE status = 'posted') > 1
                THEN least(count(*) FILTER (WHERE status = 'posted' AND totals = p_payroll->'totals'), 1) ELSE 1 END
      INTO v_id, v_count
    FROM payroll_imports
    WHERE restaurant_id = p_restaurant_id AND provider_key = p_payroll->>'provider_key'
      AND (run_type = p_payroll->>'run_type'
           OR (run_type <> 'regular' AND p_payroll->>'run_type' <> 'regular' AND totals = p_payroll->'totals'))
      AND period_start = (p_payroll->>'period_start')::date AND period_end = (p_payroll->>'period_end')::date
      AND check_date = (p_payroll->>'check_date')::date
      AND (v_source IS NULL OR source_payroll_id IS NULL);
    IF v_count <> 1 THEN
      RAISE EXCEPTION 'More than one payroll has these dates. Use the payroll id from the source' USING ERRCODE = 'LG005';
    END IF;
  END IF;
  IF EXISTS (SELECT 1 FROM payroll_imports WHERE id = v_id AND status = 'posted') THEN
    RETURN v_id;
  END IF;

  -- There is no row, or the user undid it. Look for the same payroll in the books.
  SELECT p.id INTO v_other
  FROM payroll_imports p JOIN journal_entries e ON e.id = p.journal_entry_id AND e.reversed_by_entry_id IS NULL
  WHERE p.restaurant_id = p_restaurant_id AND p.status = 'posted'
    AND p.period_start = (p_payroll->>'period_start')::date AND p.period_end = (p_payroll->>'period_end')::date
    AND p.check_date = (p_payroll->>'check_date')::date
    AND (p.run_type = p_payroll->>'run_type'
         OR (p.run_type <> 'regular' AND p_payroll->>'run_type' <> 'regular' AND p.totals = p_payroll->'totals'))
    AND (p.provider_key <> p_payroll->>'provider_key'
         -- The undone row holds the id, so the posted row of the same payroll has none.
         OR (v_source IS NOT NULL AND p.source_payroll_id IS NULL)
         OR (v_source IS NULL AND p.totals = p_payroll->'totals'))
  ORDER BY p.totals = p_payroll->'totals' DESC, p.run_type = p_payroll->>'run_type' DESC, p.id
  LIMIT 1;
  RETURN COALESCE(v_other, v_id);
END $$;

-- The bank words that the close check and the report look for: the known payroll
-- companies, and each provider that the restaurant used. is_certain: false when the same
-- name can also stand on a line that is not payroll, for example a card deposit.
-- name_pattern finds the full name. A bank can show more than the 16 characters.
CREATE FUNCTION public.payroll_bank_words(p_restaurant_id uuid)
RETURNS TABLE (bank_pattern text, fee_pattern text, is_certain boolean, name_pattern text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT k.bank_pattern, COALESCE(k.fee_pattern, '\m(fees?|subscription|invoices?|billing)\M'), k.is_payroll_only, k.bank_pattern
  FROM payroll_known_providers() k
  WHERE k.is_payroll_only
     OR EXISTS (SELECT 1 FROM payroll_imports p WHERE p.restaurant_id = p_restaurant_id AND p.provider = k.provider)
  UNION
  SELECT payroll_bank_pattern(p.provider, p.provider_name), '\m(fees?|subscription|invoices?|billing)\M', false,
         payroll_bank_pattern(p.provider, p.provider_name) || array_to_string(ARRAY(
           SELECT '([^[:alnum:]]*' || w.word || ')?'
           FROM regexp_split_to_table(lower(substr(btrim(p.provider_name), 17)), '[^[:alnum:]]+') WITH ORDINALITY AS w(word, n)
           WHERE w.word <> '' ORDER BY w.n), '')
  FROM payroll_imports p
  WHERE p.restaurant_id = p_restaurant_id AND p.provider = 'other'
    AND payroll_bank_pattern(p.provider, p.provider_name) IS NOT NULL;
$$;

-- The provider of the last import. The import form starts with it.
CREATE FUNCTION public.get_last_payroll_provider(p_restaurant_id uuid)
RETURNS TABLE (provider text, provider_name text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  PERFORM payroll_assert_access(p_restaurant_id, 'view:transactions');
  RETURN QUERY
  SELECT p.provider, p.provider_name FROM payroll_imports p
  WHERE p.restaurant_id = p_restaurant_id
  ORDER BY p.status = 'posted' DESC, p.updated_at DESC, p.id LIMIT 1;
END $$;

-- ---------------------------------------------------------------------------
-- 4. Import. These bodies come from 20261226070000_payroll_ledger.sql
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.normalize_payroll(p_restaurant_id uuid, p_payroll jsonb)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  c_date   CONSTANT text := '^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$';
  v_provider   text;
  v_other_name text;
  v_source     text;
  v_totals     jsonb;
  v_checks     numeric;
  v_department jsonb;
  v_amounts    jsonb;
  v_split      jsonb := '{}';
  v_all        jsonb := '[]';
  -- Departments that post under one shared line, and the numbers of their
  -- employees. The browser numbers the employees of one file. The numbers show
  -- that two departments have the same person. The books do not keep them.
  v_shared     jsonb := '[]';
  v_people     jsonb := '[]';
  v_employees  jsonb;
  v_private    boolean;
  v_name       text;
  v_number     integer := 0;
  v_field      text;
  v_difference numeric;
BEGIN
  IF p_payroll IS NULL OR jsonb_typeof(p_payroll) <> 'object' THEN
    RAISE EXCEPTION 'The payroll has no correct totals' USING ERRCODE = 'LG001';
  END IF;
  IF p_payroll - ARRAY['provider', 'provider_name', 'source_payroll_id', 'run_type', 'period_start', 'period_end', 'check_date',
                       'check_amount', 'totals', 'departments'] <> '{}' THEN
    RAISE EXCEPTION 'The payroll has a field that is not permitted' USING ERRCODE = 'LG001';
  END IF;
  SELECT x.provider, x.provider_name INTO v_provider, v_other_name FROM payroll_find_provider(p_restaurant_id, p_payroll) x;
  IF v_provider IS NULL OR COALESCE(p_payroll->>'run_type', '') NOT IN ('regular', 'off_cycle', 'bonus', 'correction', 'termination') THEN
    RAISE EXCEPTION 'The payroll provider or the run type is not correct' USING ERRCODE = 'LG001';
  END IF;
  v_source := payroll_source_id(v_provider, p_payroll->'source_payroll_id');
  IF v_provider <> 'gusto' AND payroll_has_employee_name(p_restaurant_id, v_source) THEN
    RAISE EXCEPTION 'The payroll id has the name of an employee' USING ERRCODE = 'LG001';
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
    v_employees := COALESCE(NULLIF(v_department->'employees', 'null'), '[]');
    IF jsonb_typeof(v_employees) <> 'array' OR EXISTS (
         SELECT 1 FROM jsonb_array_elements(CASE jsonb_typeof(v_employees) WHEN 'array' THEN v_employees ELSE '[]' END) e
         WHERE jsonb_typeof(e) <> 'number' OR e::text !~ '^\d{1,6}$') THEN
      RAISE EXCEPTION 'The employee numbers are not correct' USING ERRCODE = 'LG001';
    END IF;
    v_amounts := normalize_payroll_amounts(v_department - ARRAY['department', 'employees'], format(' of department %s', v_number));
    IF v_department->>'department' = 'Other departments' THEN
      v_name := 'Other departments';
      v_private := true;
    ELSE
      SELECT name, is_private INTO v_name, v_private FROM payroll_departments
      WHERE restaurant_id = p_restaurant_id AND lower(name) = lower(btrim(v_department->>'department'));
      IF v_name IS NULL THEN
        PERFORM payroll_department_name(p_restaurant_id, v_department->'department');
        RAISE EXCEPTION 'A department is not in the list of this restaurant' USING ERRCODE = 'LG001';
      END IF;
    END IF;
    IF v_split ? v_name OR v_shared @> jsonb_build_array(jsonb_build_object('department', v_name)) THEN
      RAISE EXCEPTION 'The payroll has the same department two times' USING ERRCODE = 'LG001';
    END IF;
    -- A department with no amounts is not part of the content.
    CONTINUE WHEN NOT EXISTS (SELECT 1 FROM payroll_fields(v_amounts));
    v_amounts := v_amounts || jsonb_build_object('department', v_name);
    v_all := v_all || jsonb_build_array(v_amounts);
    -- The pay of one person does not go to the books as a department. With no
    -- employee numbers, the department counts as one person.
    IF v_private OR (SELECT count(DISTINCT e) FROM jsonb_array_elements(v_employees) e) < 2 THEN
      v_shared := v_shared || jsonb_build_array(v_amounts);
      v_people := v_people || v_employees;
    ELSE
      v_split := v_split || jsonb_build_object(v_name, v_amounts);
    END IF;
  END LOOP;

  IF v_all <> '[]' THEN
    SELECT x.field, sum(x.amount) INTO v_field, v_difference
    FROM (SELECT f.field, f.amount FROM jsonb_array_elements(v_all) d, payroll_fields(d) f
          UNION ALL SELECT f.field, -f.amount FROM payroll_fields(v_totals) f) x
    GROUP BY x.field HAVING sum(x.amount) <> 0 ORDER BY x.field COLLATE "C" LIMIT 1;
    IF v_field IS NOT NULL THEN
      RAISE EXCEPTION 'The departments do not add up to the payroll. The difference in % is %',
        v_field, round(v_difference, 2) USING ERRCODE = 'LG001';
    END IF;
  END IF;

  IF v_shared <> '[]' THEN
    -- A shared line for one person hides nothing. Add the smallest department.
    IF v_split <> '{}' AND (SELECT count(DISTINCT e) FROM jsonb_array_elements(v_people) e) < 2 THEN
      SELECT d.key INTO v_name FROM jsonb_each(v_split) d
      ORDER BY (SELECT COALESCE(sum(abs(w.value::numeric)), 0) FROM jsonb_each_text(d.value->'wages') w), d.key COLLATE "C" LIMIT 1;
      v_shared := v_shared || jsonb_build_array(v_split->v_name);
      v_split := v_split - v_name;
    END IF;
    -- One amount for all the wage types. A type with one person, for example a
    -- salary, would show the pay of that person.
    v_amounts := payroll_sum_amounts(v_shared);
    v_split := v_split || jsonb_build_object('Other departments', v_amounts || jsonb_build_object(
      'department', 'Other departments',
      'wages', (SELECT COALESCE(jsonb_object_agg('other', x.total) FILTER (WHERE x.total <> 0), '{}')
                FROM (SELECT sum(w.value::numeric) AS total FROM jsonb_each_text(v_amounts->'wages') w) x)));
  END IF;

  RETURN jsonb_build_object(
    'provider', v_provider, 'provider_name', v_other_name, 'provider_key', payroll_provider_key(v_provider, v_other_name),
    'source_payroll_id', v_source,
    'run_type', p_payroll->'run_type', 'period_start', p_payroll->'period_start',
    'period_end', p_payroll->'period_end', 'check_date', p_payroll->'check_date',
    'check_amount', v_checks, 'totals', v_totals,
    'departments', (SELECT COALESCE(jsonb_agg(value ORDER BY key COLLATE "C"), '[]') FROM jsonb_each(v_split)));
END $$;

CREATE OR REPLACE FUNCTION public.import_payroll(
  p_restaurant_id     uuid,
  p_payroll           jsonb,
  p_expected_revision integer DEFAULT NULL,
  p_dry_run           boolean DEFAULT false,
  p_new_import_id     uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_new        jsonb;
  v_totals     jsonb;
  v_split      jsonb;
  v_id         uuid;
  v_seen_id    uuid;
  v_can_be_second boolean;
  v_other_provider boolean;
  v_keep_source text;
  v_source     text;
  v_accounts   uuid[];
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
  v_source := v_new->>'source_payroll_id';
  -- With a revision, the id is the payroll of the preview. Two payrolls can have the same revision.
  IF p_expected_revision IS NOT NULL THEN
    v_seen_id := p_new_import_id;
    p_new_import_id := NULL;
  END IF;
  v_can_be_second := v_new->>'run_type' <> 'regular' AND p_new_import_id IS NULL;
  IF p_new_import_id IS NOT NULL THEN
    IF EXISTS (SELECT 1 FROM payroll_imports WHERE id = p_new_import_id AND restaurant_id <> p_restaurant_id) THEN
      RAISE EXCEPTION 'Payroll not found' USING ERRCODE = 'LG006';
    END IF;
    -- An id of the source that is in the books is that payroll, not a second one.
    v_id := COALESCE(payroll_row_of_source(p_restaurant_id, v_new), p_new_import_id);
  ELSE
    IF v_can_be_second AND (
      SELECT count(*) > 1 AND count(*) FILTER (WHERE p.totals = v_totals) = 0 FROM payroll_imports p
      WHERE p.restaurant_id = p_restaurant_id AND p.status = 'posted' AND p.run_type = v_new->>'run_type'
        AND p.provider_key = v_new->>'provider_key'
        AND p.period_start = (v_new->>'period_start')::date AND p.period_end = (v_new->>'period_end')::date
        AND p.check_date = v_check AND (v_source IS NULL OR p.source_payroll_id IS NULL))
      AND payroll_row_of_source(p_restaurant_id, v_new) IS NULL THEN
      RETURN jsonb_build_object('action', 'needs_choice', 'import_id', NULL, 'revision', 0, 'changes', v_changes);
    END IF;
    v_id := find_payroll_import(p_restaurant_id, v_new);
    -- No id and no equal totals show that this row is the payroll, and it is one of many.
    -- It has a different provider, or an undone row holds the id.
    IF EXISTS (SELECT 1 FROM payroll_imports WHERE id = v_id AND status = 'posted' AND totals <> v_totals
                 AND (provider_key <> v_new->>'provider_key'
                      OR payroll_row_of_source(p_restaurant_id, v_new) <> v_id))
       AND (SELECT count(*) > 1 FROM payroll_imports p
            WHERE p.restaurant_id = p_restaurant_id AND p.status = 'posted' AND p.run_type = v_new->>'run_type'
              AND p.period_start = (v_new->>'period_start')::date AND p.period_end = (v_new->>'period_end')::date
              AND p.check_date = v_check) THEN
      RETURN jsonb_build_object('action', 'needs_choice', 'import_id', NULL, 'revision', 0, 'changes', v_changes);
    END IF;
  END IF;
  SELECT * INTO v_row FROM payroll_imports WHERE id = v_id FOR UPDATE;
  -- An entry that somebody reversed on a different screen is not active.
  v_active := v_row.status = 'posted' AND EXISTS (
    SELECT 1 FROM journal_entries WHERE id = v_row.journal_entry_id AND reversed_by_entry_id IS NULL);
  v_active := COALESCE(v_active, false);
  -- Only the same id proves that two off-cycle payrolls are one payroll. With a
  -- different provider, nothing proves it.
  v_other_provider := COALESCE(v_row.provider_key <> v_new->>'provider_key', false);
  v_can_be_second := v_active AND p_new_import_id IS NULL AND (
    v_other_provider OR (v_can_be_second AND COALESCE(v_source <> v_row.source_payroll_id, true)));
  -- An id belongs to its provider. An undone payroll can hold the same id.
  v_keep_source := COALESCE(v_source, CASE WHEN NOT v_other_provider THEN v_row.source_payroll_id END);
  IF EXISTS (SELECT 1 FROM payroll_imports p
             WHERE p.restaurant_id = p_restaurant_id AND p.provider_key = v_new->>'provider_key'
               AND p.source_payroll_id = v_keep_source AND p.id IS DISTINCT FROM v_id
               AND (p.provider = 'gusto' OR (p.period_start = (v_new->>'period_start')::date
                    AND p.period_end = (v_new->>'period_end')::date AND p.check_date = v_check
                    AND p.run_type = v_new->>'run_type'))) THEN
    v_keep_source := NULL;
  END IF;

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
      FROM (VALUES ('provider', to_jsonb(CASE WHEN v_other_provider THEN payroll_provider_label(v_row.provider, v_row.provider_name) ELSE '' END),
                                to_jsonb(CASE WHEN v_other_provider THEN payroll_provider_label(v_new->>'provider', v_new->>'provider_name') ELSE '' END)),
                   ('run_type', to_jsonb(v_row.run_type), v_new->'run_type'),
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
      IF NOT p_dry_run AND NOT v_can_be_second AND v_row.source_payroll_id IS NULL AND v_keep_source IS NOT NULL THEN
        UPDATE payroll_imports SET source_payroll_id = v_keep_source WHERE id = v_row.id;
      END IF;
      RETURN jsonb_build_object('action', CASE WHEN v_can_be_second THEN 'needs_choice' ELSE 'unchanged' END, 'import_id', v_row.id, 'revision', v_row.revision,
                                'journal_entry_id', v_row.journal_entry_id, 'changes', v_changes);
    END IF;
    v_action := CASE WHEN p_dry_run OR p_expected_revision IS DISTINCT FROM v_row.revision OR v_seen_id <> v_row.id
                     THEN 'needs_confirm' ELSE 'replaced' END;
  ELSE
    -- A confirm of a change that a different user undid needs a new confirm.
    v_action := CASE WHEN (v_seen_id IS NOT NULL AND v_seen_id IS DISTINCT FROM v_row.id)
                       OR (v_row.id IS NOT NULL AND p_expected_revision <> v_row.revision)
                     THEN 'needs_confirm' ELSE 'new' END;
    SELECT p.check_date INTO v_similar FROM payroll_imports p
    WHERE p.restaurant_id = p_restaurant_id AND p.status = 'posted'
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
      'similar_check_date', v_similar, 'can_be_second', v_can_be_second,
      'totals', jsonb_build_object('net_pay', v_net - v_checks, 'paper_checks', v_checks,
                                   'taxes', v_taxes, 'deductions', v_deductions),
      'lines', (SELECT jsonb_agg(l || jsonb_build_object('account_code', a.account_code, 'account_name', a.account_name)
                                 ORDER BY n)
                FROM jsonb_array_elements(v_lines) WITH ORDINALITY AS t(l, n)
                JOIN chart_of_accounts a ON a.id = (l->>'account_id')::uuid));
  END IF;

  v_text := format('Payroll %s to %s', v_new->>'period_start', v_new->>'period_end');
  IF v_row.id IS NULL THEN
    v_row.id := COALESCE(p_new_import_id, gen_random_uuid());
    v_row.revision := 0;
  END IF;
  -- A different payroll can already use these dates and this run type. A row with a
  -- source id does not need the number.
  IF v_row.revision = 0 OR EXISTS (
    SELECT 1 FROM payroll_imports p
    WHERE p.restaurant_id = p_restaurant_id AND p.provider_key = v_new->>'provider_key' AND p.run_type = v_new->>'run_type'
      AND p.period_start = (v_new->>'period_start')::date AND p.period_end = (v_new->>'period_end')::date
      AND p.check_date = v_check AND p.copy_number = v_row.copy_number AND p.id <> v_row.id) THEN
    SELECT COALESCE(max(p.copy_number), 0) + 1 INTO v_row.copy_number FROM payroll_imports p
    WHERE p.restaurant_id = p_restaurant_id AND p.provider_key = v_new->>'provider_key' AND p.run_type = v_new->>'run_type'
      AND p.period_start = (v_new->>'period_start')::date AND p.period_end = (v_new->>'period_end')::date
      AND p.check_date = v_check;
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
      PERFORM reverse_journal_entry(v_row.journal_entry_id, 'The payroll changed at the source', NULL, 'import', true);
    END IF;
    v_entry := post_journal_entry(p_restaurant_id, v_check, v_text, v_lines, 'payroll', v_row.id, '', 'import', 'standard', true);
    -- One refresh for both entries. Two refreshes can deadlock with a second user.
    SELECT array_agg(DISTINCT account_id) INTO v_accounts FROM journal_entry_lines
    WHERE journal_entry_id IN (v_entry, v_row.journal_entry_id);
    PERFORM ledger_refresh_balances(v_accounts);
  END IF;

  INSERT INTO payroll_imports AS p (
    id, restaurant_id, provider, provider_name, source_payroll_id, run_type, period_start, period_end, check_date, totals, departments, copy_number,
    net_pay, paper_checks, taxes, deductions, net_pay_account_id, taxes_account_id, deductions_account_id,
    journal_entry_id, status, revision, created_by)
  VALUES (
    v_row.id, p_restaurant_id, v_new->>'provider', v_new->>'provider_name', v_keep_source, v_new->>'run_type',
    (v_new->>'period_start')::date, (v_new->>'period_end')::date, v_check, v_totals, v_new->'departments', v_row.copy_number,
    v_net - v_checks, v_checks, v_taxes, v_deductions,
    v_row.net_pay_account_id, v_row.taxes_account_id, v_row.deductions_account_id,
    v_entry, 'posted', v_row.revision + 1, auth.uid())
  ON CONFLICT (id) DO UPDATE SET
    provider = excluded.provider, provider_name = excluded.provider_name,
    source_payroll_id = excluded.source_payroll_id, run_type = excluded.run_type,
    period_start = excluded.period_start, period_end = excluded.period_end, check_date = excluded.check_date,
    totals = excluded.totals, departments = excluded.departments,
    net_pay = excluded.net_pay, copy_number = excluded.copy_number, paper_checks = excluded.paper_checks, taxes = excluded.taxes, deductions = excluded.deductions,
    net_pay_account_id = excluded.net_pay_account_id, taxes_account_id = excluded.taxes_account_id,
    deductions_account_id = excluded.deductions_account_id, journal_entry_id = excluded.journal_entry_id,
    status = 'posted', revision = excluded.revision, updated_at = now();

  v_action := CASE v_action WHEN 'new' THEN 'posted' ELSE v_action END;
  -- This row holds totals only. The kernel also logs the lines of the entry, by
  -- department. A department with one employee is not in them: normalize_payroll
  -- puts it under "Other departments".
  PERFORM log_ledger_event(p_restaurant_id, 'payroll_' || v_action, 'payroll_import', v_row.id, NULL,
    jsonb_build_object('revision', v_row.revision + 1, 'check_date', v_check, 'journal_entry_id', v_entry,
                       'net_pay', v_net - v_checks, 'paper_checks', v_checks, 'taxes', v_taxes, 'deductions', v_deductions),
    NULL, 'import');
  RETURN jsonb_build_object('action', v_action, 'import_id', v_row.id, 'revision', v_row.revision + 1,
                            'journal_entry_id', v_entry, 'changes', v_changes,
                            'outdated_months', payroll_outdated_months(p_restaurant_id));
END $$;

DROP FUNCTION public.get_payroll_imports(uuid, integer);
CREATE FUNCTION public.get_payroll_imports(p_restaurant_id uuid, p_limit integer DEFAULT 50)
RETURNS TABLE (id uuid, provider text, run_type text, period_start date, period_end date, check_date date,
               net_pay numeric, paper_checks numeric, taxes numeric, deductions numeric,
               net_pay_open numeric, paper_checks_open numeric, taxes_open numeric, deductions_open numeric,
               matches jsonb, provider_name text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  PERFORM payroll_assert_access(p_restaurant_id, 'view:transactions');
  RETURN QUERY
  SELECT p.id, p.provider, p.run_type, p.period_start, p.period_end, p.check_date,
         p.net_pay, p.paper_checks, p.taxes, p.deductions,
         p.net_pay - m.net_pay, p.paper_checks - m.paper_checks, p.taxes - m.taxes, p.deductions - m.deductions, m.matches,
         p.provider_name
  FROM payroll_imports p
  JOIN journal_entries posted ON posted.id = p.journal_entry_id AND posted.reversed_by_entry_id IS NULL
  CROSS JOIN LATERAL (
    SELECT COALESCE(sum(b.amount) FILTER (WHERE b.kind = 'net_pay'), 0) AS net_pay,
           COALESCE(sum(b.amount) FILTER (WHERE b.kind = 'paper_checks'), 0) AS paper_checks,
           COALESCE(sum(b.amount) FILTER (WHERE b.kind = 'taxes'), 0) AS taxes,
           COALESCE(sum(b.amount) FILTER (WHERE b.kind = 'deductions'), 0) AS deductions,
           COALESCE(jsonb_agg(jsonb_build_object('bank_transaction_id', b.bank_transaction_id, 'kind', b.kind,
             'amount', b.amount, 'entry_date', b.entry_date) ORDER BY b.entry_date, b.bank_transaction_id, b.kind)
             FILTER (WHERE b.kind IS NOT NULL), '[]') AS matches
    FROM payroll_active_matches b WHERE b.payroll_import_id = p.id
  ) m
  WHERE p.restaurant_id = p_restaurant_id AND p.status = 'posted'
  ORDER BY p.check_date DESC, p.id
  LIMIT least(greatest(p_limit, 1), 1000);
END $$;

-- ---------------------------------------------------------------------------
-- 5. Accounts and bank match. A line can include the fee of the provider
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.setup_payroll_accounts(p_restaurant_id uuid)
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
      ('payroll_fees',               'Payroll Service Fees',       6014, 'expense',   'operating_expenses'),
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

CREATE OR REPLACE FUNCTION public.payroll_account(p_restaurant_id uuid, p_role text, p_department text DEFAULT '')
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
  IF p_role = 'payroll_fees'
     AND NOT EXISTS (SELECT 1 FROM chart_of_accounts WHERE id = v_account AND account_type IN ('expense', 'cogs')) THEN
    RAISE EXCEPTION 'The account for % must be a cost', p_role USING ERRCODE = 'LG004';
  END IF;
  RETURN v_account;
END $$;

CREATE OR REPLACE FUNCTION public.match_payroll_bank_transaction(p_bank_transaction_id uuid, p_allocations jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_restaurant uuid;
  v_txn        bank_transactions%ROWTYPE;
  v_imports    uuid[];
  v_count      integer;
  v_result     jsonb;
  v_lines      jsonb;
  v_sign       integer;
  v_fees       uuid;
BEGIN
  SELECT restaurant_id INTO v_restaurant FROM bank_transactions WHERE id = p_bank_transaction_id;
  PERFORM payroll_assert_access(v_restaurant);
  -- Check the types before a cast, so that no error text repeats a value.
  IF p_allocations IS NULL OR jsonb_typeof(p_allocations) <> 'array' OR jsonb_array_length(p_allocations) = 0
     OR EXISTS (SELECT 1 FROM jsonb_array_elements(p_allocations) a
                WHERE COALESCE(a->>'payroll_import_id', '') !~ '^[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$'
                   OR COALESCE(a->>'kind', '') NOT IN ('net_pay', 'paper_checks', 'taxes', 'deductions', 'fees')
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
  -- Some providers take their fee in the same line. The fee is a cost, and it pays
  -- no amount of the payroll. A line with a fee only needs a category, not a match.
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_allocations) a WHERE a->>'kind' = 'fees') THEN
    IF v_txn.amount >= 0 OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p_allocations) a WHERE a->>'kind' <> 'fees') THEN
      RAISE EXCEPTION 'A payroll fee needs a withdrawal that also pays a payroll' USING ERRCODE = 'LG001';
    END IF;
    v_fees := payroll_account(v_restaurant, 'payroll_fees');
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
    WHERE x.kind <> 'fees' AND x.amount > v_sign * (
      CASE x.kind WHEN 'net_pay' THEN p.net_pay WHEN 'paper_checks' THEN p.paper_checks
                  WHEN 'taxes' THEN p.taxes ELSE p.deductions END
      - payroll_paid_amount(p.id, x.kind, p_bank_transaction_id))
  ) THEN
    RAISE EXCEPTION 'The match is more than the amount to pay' USING ERRCODE = 'LG001';
  END IF;

  SELECT jsonb_agg(jsonb_build_object(
           'account_id', CASE x.kind WHEN 'fees' THEN v_fees WHEN 'taxes' THEN p.taxes_account_id
                                     WHEN 'deductions' THEN p.deductions_account_id ELSE p.net_pay_account_id END,
           'debit', CASE WHEN v_sign > 0 THEN x.amount ELSE 0 END,
           'credit', CASE WHEN v_sign > 0 THEN 0 ELSE x.amount END,
           'description', CASE x.kind WHEN 'net_pay' THEN 'Net pay' WHEN 'paper_checks' THEN 'Paper checks'
                                      WHEN 'taxes' THEN 'Payroll taxes' WHEN 'fees' THEN 'Payroll fee' ELSE 'Payroll deductions' END
                          || ' for ' || p.check_date)
         ORDER BY p.id, x.kind)
    INTO v_lines
  FROM jsonb_to_recordset(p_allocations) AS x(payroll_import_id uuid, kind text, amount numeric)
  JOIN payroll_imports p ON p.id = x.payroll_import_id;

  v_result := post_bank_transaction_entry(p_bank_transaction_id, v_lines, 'Payroll payment');

  DELETE FROM payroll_bank_matches WHERE bank_transaction_id = p_bank_transaction_id;
  INSERT INTO payroll_bank_matches
    (bank_transaction_id, payroll_import_id, kind, restaurant_id, amount, account_id, created_by)
  SELECT p_bank_transaction_id, p.id, x.kind, v_restaurant, v_sign * x.amount,
         CASE x.kind WHEN 'fees' THEN v_fees WHEN 'taxes' THEN p.taxes_account_id WHEN 'deductions' THEN p.deductions_account_id
                     ELSE p.net_pay_account_id END, auth.uid()
  FROM jsonb_to_recordset(p_allocations) AS x(payroll_import_id uuid, kind text, amount numeric)
  JOIN payroll_imports p ON p.id = x.payroll_import_id;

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

-- Bank lines that can pay a payroll. kinds is set when the open amounts of
-- those kinds add up to the line. A paper check can clear many weeks later.
-- p_show_all adds each free line near the check date, for a match by hand.
DROP FUNCTION public.suggest_payroll_withdrawals(uuid);
CREATE FUNCTION public.suggest_payroll_withdrawals(p_import_id uuid, p_show_all boolean DEFAULT false)
RETURNS TABLE (bank_transaction_id uuid, entry_day date, description text, amount numeric, is_deposit boolean, kinds text[])
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_row      payroll_imports%ROWTYPE;
  v_timezone text;
  v_words    text;
BEGIN
  SELECT * INTO v_row FROM payroll_imports WHERE id = p_import_id;
  PERFORM payroll_assert_access(v_row.restaurant_id, 'view:transactions');
  v_words := payroll_bank_pattern(v_row.provider, v_row.provider_name);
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
  -- The match check of a line is slow. OFFSET 0 sorts first, so the check stops at the limit.
  SELECT c.id, bank_txn_entry_day((c.line).transaction_date, v_timezone), (c.line).description, abs((c.line).amount),
         (c.line).amount > 0, c.kinds
  FROM (
  SELECT t.id, t AS line, x.kinds, x.kinds IS NULL AS has_no_kind, s.is_likely,
         abs(t.transaction_date::date - v_row.check_date) AS distance
  FROM bank_transactions t
  CROSS JOIN LATERAL (SELECT COALESCE(concat_ws(' ', t.description, t.merchant_name) ~* v_words, false) AS is_named) n
  LEFT JOIN LATERAL (
    -- A line from the provider is never a paper check. A TAX line is for taxes first.
    SELECT s.kinds FROM sets s
    WHERE s.side * s.amount = -t.amount AND NOT (n.is_named AND 'paper_checks' = ANY (s.kinds))
    ORDER BY (t.description ~* '\m(payroll)?tax(es)?\M' AND s.kinds = ARRAY['taxes']) DESC, cardinality(s.kinds), s.last_n
    LIMIT 1
  ) x ON true
  CROSS JOIN LATERAL (SELECT COALESCE(
    ((x.kinds IS NOT NULL OR n.is_named) AND t.transaction_date < v_row.check_date + 12)
    OR (concat_ws(' ', t.description, t.merchant_name) ~* '\m(check|chk)\M'
        AND -t.amount <= (SELECT max(o.amount) FROM open_amounts o WHERE o.side = 1 AND o.kind IN ('net_pay', 'paper_checks'))
        AND t.amount < 0), false) AS is_likely) s
  WHERE t.restaurant_id = v_row.restaurant_id AND t.amount <> 0
    AND NOT t.is_reconciled AND NOT t.is_transfer AND t.excluded_reason IS NULL
    AND t.transaction_date >= v_row.check_date - 11
    AND t.transaction_date <  v_row.check_date + 91
    AND NOT EXISTS (SELECT 1 FROM payroll_active_matches m WHERE m.bank_transaction_id = t.id)
    AND EXISTS (SELECT 1 FROM open_amounts o WHERE o.side = -sign(t.amount))
    -- With p_show_all, the person looks for a line with a different name and amount.
    AND (s.is_likely OR (p_show_all AND t.transaction_date < v_row.check_date + 46))
  ORDER BY has_no_kind, s.is_likely DESC, distance, t.id
  OFFSET 0) c
  WHERE NOT p_show_all OR c.is_likely OR bank_feed_match(c.line) IS NULL
  ORDER BY c.has_no_kind, c.is_likely DESC, c.distance, c.id
  LIMIT CASE WHEN p_show_all THEN 90 ELSE 50 END;
END $$;

-- ---------------------------------------------------------------------------
-- 6. Close check and the report of old lines
-- ---------------------------------------------------------------------------

-- The payroll bank lines that a cost account holds. An older entry can move a line
-- to a different account, so this uses the net amount of all the active entries.
-- is_payment: the line pays a payroll. A fee or a contractor is a correct cost.
-- p_start and p_end keep the close check of one month away from the full history.
DROP FUNCTION public.payroll_cost_lines(uuid);
CREATE FUNCTION public.payroll_cost_lines(p_restaurant_id uuid, p_start date DEFAULT NULL, p_end date DEFAULT NULL)
RETURNS TABLE (bank_transaction_id uuid, entry_date date, description text, amount numeric,
               account_name text, line_kind text, is_payment boolean, is_fee boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT x.id, x.entry_date, x.description, x.amount, x.account_name, x.line_kind,
         x.amount > 0 AND NOT x.is_fee AND (
           x.line_kind IS NOT NULL
           OR (x.account_subtype IN ('labor', 'payroll', 'tax_expense') AND EXISTS (
                 SELECT 1 FROM payroll_imports p
                 WHERE p.restaurant_id = p_restaurant_id AND p.status = 'posted'
                   AND abs(p.check_date - x.entry_date) <= 14
                   AND x.amount <= greatest(p.net_pay - payroll_paid_amount(p.id, 'net_pay'),
                                            p.taxes - payroll_paid_amount(p.id, 'taxes'),
                                            p.net_pay + p.taxes - payroll_paid_amount(p.id, 'net_pay')
                                              - payroll_paid_amount(p.id, 'taxes'))))), x.is_fee
  FROM (
    SELECT t.id, min(e.entry_date) AS entry_date, t.description, a.account_name, a.account_subtype::text AS account_subtype,
           sum(l.debit_amount - l.credit_amount) AS amount,
           CASE WHEN t.description ~* '\m(payroll)?tax(es)?\M' THEN 'taxes' WHEN t.description ~* '\mnet\M' THEN 'net_pay' END AS line_kind,
           -- The name of the provider is not a fee word, for example in "Coastal Billing".
           EXISTS (SELECT 1 FROM payroll_bank_words(p_restaurant_id) w
                   WHERE concat_ws(' ', t.description, t.merchant_name) ~* w.bank_pattern
                     AND regexp_replace(concat_ws(' ', t.description, t.merchant_name), w.name_pattern, '', 'gi') ~* w.fee_pattern) AS is_fee
    FROM bank_transactions t
    CROSS JOIN (SELECT string_agg(bank_pattern, '|') AS pattern FROM payroll_bank_words(p_restaurant_id)) named
    CROSS JOIN LATERAL ledger_bank_line_entries(t.restaurant_id, t.id, t.transfer_pair_id) e
    JOIN journal_entry_lines l ON l.journal_entry_id = e.entry_id
    JOIN chart_of_accounts a ON a.id = l.account_id AND a.account_type IN ('expense', 'cogs')
    WHERE t.restaurant_id = p_restaurant_id
      AND concat_ws(' ', t.description, t.merchant_name) ~* named.pattern
      -- The entry of a line has the day of the line. The caller compares the exact day.
      AND (p_start IS NULL OR t.transaction_date >= p_start - 31) AND (p_end IS NULL OR t.transaction_date < p_end + 32)
      -- The fee part of a match is a correct cost.
      AND NOT EXISTS (SELECT 1 FROM payroll_active_matches m
                      WHERE m.bank_transaction_id = t.id AND m.kind = 'fees' AND m.account_id = a.id)
    GROUP BY t.id, t.description, t.merchant_name, a.id, a.account_name, a.account_subtype
    HAVING sum(l.debit_amount - l.credit_amount) <> 0
  ) x;
$$;

CREATE OR REPLACE FUNCTION public.ledger_close_check_payroll(p_restaurant_id uuid, p_start date, p_end date)
RETURNS TABLE (check_key text, status text, count integer, detail text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_timezone text;
  v_words    text;
  v_names    text;
  v_estimate jsonb;
  v_items    text[];
  v_total    integer;
  v_lost     integer;
  v_lines    integer;
  v_cost     integer := 0;
  v_unpaid   integer := 0;
  v_orphans  integer;
  v_accrual  text;
  v_known    boolean;
BEGIN
  SELECT timezone INTO v_timezone FROM restaurants WHERE id = p_restaurant_id;
  SELECT string_agg(bank_pattern, '|') FILTER (WHERE is_certain), string_agg(bank_pattern, '|') FILTER (WHERE NOT is_certain)
    INTO v_words, v_names FROM payroll_bank_words(p_restaurant_id);
  SELECT count(*) INTO v_lost
  FROM payroll_imports p LEFT JOIN journal_entries e ON e.id = p.journal_entry_id
  WHERE p.restaurant_id = p_restaurant_id AND p.status = 'posted' AND p.check_date BETWEEN p_start AND p_end
    AND (e.id IS NULL OR e.reversed_by_entry_id IS NOT NULL);
  SELECT count(*) INTO v_lines
  FROM bank_transactions t
  WHERE t.restaurant_id = p_restaurant_id AND NOT t.is_categorized AND NOT t.is_transfer AND t.excluded_reason IS NULL
    AND t.transaction_date >= p_start - 1 AND t.transaction_date < p_end + 2
    AND bank_txn_entry_day(t.transaction_date, v_timezone) BETWEEN p_start AND p_end
    AND (concat_ws(' ', t.description, t.merchant_name) ~* v_words
         OR (t.amount < 0 AND concat_ws(' ', t.description, t.merchant_name) ~* v_names));
  -- A bank line that pays a payroll that somebody undid.
  SELECT count(DISTINCT m.bank_transaction_id) INTO v_orphans
  FROM payroll_active_matches m JOIN payroll_imports p ON p.id = m.payroll_import_id
  WHERE m.restaurant_id = p_restaurant_id AND p.status = 'reversed' AND m.entry_date BETWEEN p_start AND p_end;
  -- A provider takes net pay and taxes near the check date. A deduction can take a
  -- month. A restaurant with no bank lines cannot match them. A paper check can
  -- stay open for a long time, so it is not in this list. A manual entry can also
  -- clear an amount, for example a deduction that the company keeps. The payable
  -- account then has a balance of zero.
  IF EXISTS (SELECT 1 FROM bank_transactions WHERE restaurant_id = p_restaurant_id) THEN
    SELECT count(*) INTO v_unpaid
    FROM payroll_imports p JOIN journal_entries e ON e.id = p.journal_entry_id AND e.reversed_by_entry_id IS NULL
    WHERE p.restaurant_id = p_restaurant_id AND p.status = 'posted' AND p.check_date >= p_start - 92
      AND ((p.check_date + 7 <= p_end AND (
              (p.net_pay <> payroll_paid_amount(p.id, 'net_pay') AND payroll_has_balance(p.net_pay_account_id, p_end))
              OR (p.taxes <> payroll_paid_amount(p.id, 'taxes') AND payroll_has_balance(p.taxes_account_id, p_end))))
        OR (p.check_date + 30 <= p_end AND p.deductions <> payroll_paid_amount(p.id, 'deductions')
            AND payroll_has_balance(p.deductions_account_id, p_end)));
  END IF;

  -- A payroll near the month means that the restaurant uses payroll here.
  v_known := EXISTS (SELECT 1 FROM payroll_imports p
                     WHERE p.restaurant_id = p_restaurant_id AND p.status = 'posted'
                       AND p.period_start <= p_end AND p.period_end >= p_start - 92);
  -- The payroll has the cost. A payment in a cost account counts it two times.
  IF v_known THEN
    SELECT count(DISTINCT c.bank_transaction_id) INTO v_cost
    FROM payroll_cost_lines(p_restaurant_id, p_start, p_end) c WHERE c.is_payment AND c.entry_date BETWEEN p_start AND p_end;
  END IF;
  v_estimate := payroll_accrual_estimate(p_restaurant_id, p_end);
  v_accrual := CASE
    WHEN (v_estimate->>'is_outdated')::boolean THEN 'the month end payroll entry is out of date'
    WHEN NOT v_known OR (v_estimate->>'posted')::boolean OR (v_estimate->>'nothing_owed')::boolean THEN NULL
    WHEN v_estimate->>'basis' = 'stale' THEN 'the newer payrolls are missing'
    WHEN (v_estimate->>'total')::numeric > 0 THEN 'the month end entry for unpaid days is missing' END;

  v_total := v_lost + v_lines + v_cost + v_orphans + v_unpaid + (v_accrual IS NOT NULL)::integer;
  v_items := array_remove(ARRAY[
    CASE WHEN v_lost > 0 THEN v_lost || ' payrolls with no entry' END,
    CASE WHEN v_lines > 0 THEN v_lines || ' payroll bank lines with no match' END,
    CASE WHEN v_cost > 0 THEN v_cost || ' payroll bank lines in a cost account' END,
    CASE WHEN v_orphans > 0 THEN v_orphans || ' bank lines that pay an undone payroll' END,
    CASE WHEN v_unpaid > 0 THEN v_unpaid || ' payrolls with an amount that the bank did not pay' END,
    v_accrual], NULL);
  RETURN QUERY SELECT 'payroll'::text,
    CASE WHEN v_total > 0 THEN 'open' WHEN v_known THEN 'ok' ELSE 'not_applicable' END, v_total,
    CASE WHEN v_total > 0 THEN 'Payroll has open items: ' || array_to_string(v_items, ', ') || '.'
         WHEN v_known THEN 'Each payroll of the month is in the books.'
         ELSE 'This restaurant has no payroll near this month.' END;
END $$;

-- The bank lines that pay a payroll and went to a cost account. A provider fee is a
-- correct cost, so it is not in the list. The report changes nothing.
CREATE OR REPLACE FUNCTION public.report_old_payroll_lines(p_restaurant_id uuid, p_limit integer DEFAULT 500)
RETURNS TABLE (bank_transaction_id uuid, entry_date date, description text, amount numeric,
               account_name text, line_kind text, total_count bigint, total_amount numeric)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  PERFORM payroll_assert_access(p_restaurant_id, 'view:transactions');
  RETURN QUERY
  SELECT c.bank_transaction_id, c.entry_date, c.description, c.amount, c.account_name, c.line_kind,
         count(*) OVER (), sum(c.amount) OVER ()
  FROM payroll_cost_lines(p_restaurant_id) c
  WHERE NOT c.is_fee
  ORDER BY c.entry_date DESC, c.bank_transaction_id
  LIMIT least(greatest(p_limit, 1), 1000);
END $$;

-- ---------------------------------------------------------------------------
-- 7. Grants of the new functions
-- ---------------------------------------------------------------------------
DO $$
DECLARE f record;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS signature,
                  p.proname IN ('get_payroll_imports', 'suggest_payroll_withdrawals', 'get_last_payroll_provider') AS is_open
           FROM pg_proc p
           WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN (
             'get_payroll_imports', 'suggest_payroll_withdrawals', 'get_last_payroll_provider',
             'payroll_known_providers', 'payroll_provider_key', 'payroll_provider_label', 'payroll_bank_pattern',
             'payroll_find_provider', 'payroll_has_employee_name', 'payroll_cost_lines', 'payroll_source_id', 'payroll_row_of_source', 'payroll_bank_words')
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f.signature);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f.signature);
    IF f.is_open THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', f.signature);
    END IF;
  END LOOP;
END $$;
