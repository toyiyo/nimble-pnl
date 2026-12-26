-- 1. An opening balance entry counts in opening_cash, not in financing.
-- 2. running_balance has the sign of the statement line, also in "other".
-- 3. A new account type clears a section that does not fit it.

-- The lines that are not cash, in the entries that have a cash line, show where
-- the cash went. A positive amount is cash in. An opening balance is money that
-- was there before the books started, so it is in opening_cash.
CREATE OR REPLACE FUNCTION public.get_cash_flow_statement(p_restaurant_id uuid, p_start date, p_end date)
RETURNS TABLE (line_order int, section text, line_type text, line_key text,
               account_id uuid, account_code text, account_name text,
               is_active boolean, amount numeric)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_cash uuid[];
BEGIN
  PERFORM ledger_assert_report(p_restaurant_id, p_start, p_end);
  v_cash := ARRAY(SELECT ledger_cash_accounts(p_restaurant_id));
  RETURN QUERY
  WITH cash AS (
    SELECT COALESCE(sum(l.debit_amount - l.credit_amount) FILTER (WHERE e.entry_date < p_start
             OR e.entry_kind = 'opening' OR e.reference_type = 'opening_balance'), 0) AS opening,
           COALESCE(sum(l.debit_amount - l.credit_amount), 0) AS closing
    FROM journal_entries e JOIN journal_entry_lines l ON l.journal_entry_id = e.id
    WHERE e.restaurant_id = p_restaurant_id AND e.entry_date <= p_end AND l.account_id = ANY (v_cash)
  ), cash_entries AS (
    SELECT DISTINCT e.id
    FROM journal_entries e JOIN journal_entry_lines l ON l.journal_entry_id = e.id
    WHERE e.restaurant_id = p_restaurant_id AND e.entry_date BETWEEN p_start AND p_end
      AND l.account_id = ANY (v_cash)
      AND e.entry_kind <> 'opening' AND e.reference_type IS DISTINCT FROM 'opening_balance'
  ), mv AS (
    SELECT l.account_id AS id, sum(l.credit_amount - l.debit_amount) AS amt
    FROM cash_entries ce JOIN journal_entry_lines l ON l.journal_entry_id = ce.id
    WHERE l.account_id <> ALL (v_cash)
    GROUP BY l.account_id
  ), acc AS (
    SELECT c.id, c.account_code AS code, c.account_name AS name, c.is_active AS active, mv.amt,
           ledger_cash_flow_section(c.account_type::text, c.account_subtype::text, c.report_section) AS sec
    FROM mv JOIN chart_of_accounts c ON c.id = mv.id AND c.restaurant_id = p_restaurant_id
    WHERE mv.amt <> 0
  ), t AS (
    SELECT COALESCE(sum(amt) FILTER (WHERE sec = 'operating'), 0) AS op,
           COALESCE(sum(amt) FILTER (WHERE sec = 'investing'), 0) AS inv,
           COALESCE(sum(amt) FILTER (WHERE sec = 'financing'), 0) AS fin
    FROM acc
  ), out_rows AS (
    SELECT array_position(ARRAY['operating', 'investing', 'financing'], a.sec) * 10 AS pos,
           a.sec, 'account' AS kind, a.id::text AS key, a.id, a.code, a.name, a.active, a.amt
    FROM acc a
    UNION ALL
    SELECT v.pos, v.sec, 'total', v.key, NULL, NULL, v.name, NULL, v.amt
    FROM t CROSS JOIN cash CROSS JOIN LATERAL (VALUES
      (11, 'operating', 'net_operating', 'Net cash from operating activities', t.op),
      (21, 'investing', 'net_investing', 'Net cash from investing activities', t.inv),
      (31, 'financing', 'net_financing', 'Net cash from financing activities', t.fin),
      (41, 'cash', 'net_change', 'Net change in cash', t.op + t.inv + t.fin),
      (42, 'cash', 'opening_cash', 'Cash at the start', cash.opening),
      (43, 'cash', 'closing_cash', 'Cash at the end', cash.closing)
    ) AS v(pos, sec, key, name, amt)
  )
  SELECT (row_number() OVER (ORDER BY o.pos, o.code))::int,
         o.sec, o.kind, o.key, o.id, o.code, o.name, o.active, o.amt
  FROM out_rows o ORDER BY 1;
END $$;

CREATE OR REPLACE FUNCTION public.get_general_ledger(
  p_restaurant_id uuid, p_start date, p_end date,
  p_account_id uuid DEFAULT NULL, p_limit int DEFAULT 500, p_offset int DEFAULT 0)
RETURNS TABLE (account_id uuid, account_code text, account_name text,
               journal_entry_id uuid, line_id uuid, entry_number text,
               entry_date date, description text, reference_type text,
               reference_id uuid, debit numeric, credit numeric,
               running_balance numeric, segment_id uuid, entry_source text,
               entry_kind text, total_count bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  PERFORM ledger_assert_report(p_restaurant_id, p_start, p_end);
  RETURN QUERY
  WITH opening AS (
    SELECT l.account_id AS id, sum(l.debit_amount - l.credit_amount) AS net_debit
    FROM journal_entries e
    JOIN journal_entry_lines l ON l.journal_entry_id = e.id
    JOIN chart_of_accounts c ON c.id = l.account_id
    WHERE e.restaurant_id = p_restaurant_id AND e.entry_date < p_start
      AND (p_account_id IS NULL OR l.account_id = p_account_id)
      AND c.account_type IN ('asset', 'liability', 'equity')
    GROUP BY l.account_id
  )
  SELECT c.id, c.account_code, c.account_name, e.id, l.id, e.entry_number, e.entry_date,
         COALESCE(NULLIF(l.description, ''), e.description), e.reference_type, e.reference_id,
         l.debit_amount, l.credit_amount,
         CASE WHEN c.account_type = 'asset' THEN 1
              WHEN c.account_type IN ('liability', 'equity') THEN -1
              WHEN ledger_income_section(c.account_type::text, c.account_subtype::text, c.report_section) = 'sales' THEN -1
              ELSE 1 END
           * (COALESCE(o.net_debit, 0) + sum(l.debit_amount - l.credit_amount) OVER (
               PARTITION BY c.id ORDER BY e.entry_date, e.created_at, e.id, l.id
               ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW)),
         l.segment_id, e.entry_source, e.entry_kind, count(*) OVER ()
  FROM journal_entries e
  JOIN journal_entry_lines l ON l.journal_entry_id = e.id
  JOIN chart_of_accounts c ON c.id = l.account_id AND c.restaurant_id = p_restaurant_id
  LEFT JOIN opening o ON o.id = c.id
  WHERE e.restaurant_id = p_restaurant_id AND e.entry_date BETWEEN p_start AND p_end
    AND (p_account_id IS NULL OR l.account_id = p_account_id)
  ORDER BY c.account_code, e.entry_date, e.created_at, e.id, l.id
  LIMIT p_limit  -- NULL reads all lines
  OFFSET p_offset;
END $$;

CREATE FUNCTION public.reset_report_section_on_type_change()
RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  IF NEW.account_type <> OLD.account_type AND NEW.report_section IS NOT DISTINCT FROM OLD.report_section THEN
    NEW.report_section := suggest_report_section(NEW.account_type::text, NEW.account_subtype::text, NEW.account_name);
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER reset_report_section_on_type_change
  BEFORE UPDATE OF account_type ON public.chart_of_accounts
  FOR EACH ROW EXECUTE FUNCTION public.reset_report_section_on_type_change();
