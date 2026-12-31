-- The accounting home page: the state of each setup step, and what needs
-- attention now. Both functions only read.
-- Design: docs/superpowers/specs/2026-12-29-accounting-guide-design.md

-- 1. The access rule of both functions.
CREATE FUNCTION public.accounting_guide_assert_access(p_restaurant_id uuid)
RETURNS void LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  PERFORM ledger_assert_access(p_restaurant_id, 'view:transactions');
  -- The tax preparer reads the books, but does not set them up.
  PERFORM refuse_tax_preparer(p_restaurant_id);
END $$;
REVOKE ALL ON FUNCTION public.accounting_guide_assert_access(uuid) FROM PUBLIC, anon, authenticated;

-- 2. One boolean for each step. Each EXISTS stops at the first row.
CREATE FUNCTION public.get_accounting_setup(p_restaurant_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  PERFORM accounting_guide_assert_access(p_restaurant_id);
  RETURN jsonb_build_object(
    -- NULL: the role cannot read this fact.
    'has_accounts', CASE WHEN user_has_capability(p_restaurant_id, 'view:chart_of_accounts') THEN EXISTS (
      SELECT 1 FROM chart_of_accounts WHERE restaurant_id = p_restaurant_id AND is_active) END,
    'has_bank', EXISTS (
        SELECT 1 FROM connected_banks WHERE restaurant_id = p_restaurant_id AND status <> 'disconnected')
      OR EXISTS (SELECT 1 FROM bank_transactions WHERE restaurant_id = p_restaurant_id),
    'has_rule', EXISTS (
      SELECT 1 FROM categorization_rules
      WHERE restaurant_id = p_restaurant_id AND is_active AND applies_to IN ('bank_transactions', 'both')),
    'has_opening', EXISTS (
      SELECT 1 FROM journal_entries
      WHERE restaurant_id = p_restaurant_id AND reference_type = 'opening_balance'
        AND reversed_by_entry_id IS NULL AND reverses_entry_id IS NULL),
    -- With no register sale there is nothing to post, so the app makes that step optional.
    'has_sales', EXISTS (
      SELECT 1 FROM unified_sales WHERE restaurant_id = p_restaurant_id),
    'has_sales_posting', EXISTS (
      SELECT 1 FROM sales_posting_settings WHERE restaurant_id = p_restaurant_id),
    'has_payroll', CASE WHEN user_has_capability(p_restaurant_id, 'view:payroll') THEN EXISTS (
      SELECT 1 FROM payroll_imports WHERE restaurant_id = p_restaurant_id AND status = 'posted') END,
    'has_loan', EXISTS (
      SELECT 1 FROM loans WHERE restaurant_id = p_restaurant_id),
    'has_equipment', CASE WHEN user_has_capability(p_restaurant_id, 'view:assets') THEN EXISTS (
      SELECT 1 FROM assets WHERE restaurant_id = p_restaurant_id) END,
    'has_brands', (
      SELECT count(*) >= 2 FROM ledger_segments WHERE restaurant_id = p_restaurant_id AND is_active),
    'has_reconciliation', EXISTS (
      SELECT 1 FROM bank_reconciliations WHERE restaurant_id = p_restaurant_id AND status = 'completed'),
    'has_closed_month', EXISTS (
      SELECT 1 FROM fiscal_periods WHERE restaurant_id = p_restaurant_id AND is_closed));
END $$;

-- 3. What waits for a person now.
CREATE FUNCTION public.get_accounting_attention(p_restaurant_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_month_start date := date_trunc('month', ledger_local_today(p_restaurant_id))::date;
  v_timezone    text := (SELECT timezone FROM restaurants WHERE id = p_restaurant_id);
  v_open_month  date;
  v_open_months integer := 0;
BEGIN
  PERFORM accounting_guide_assert_access(p_restaurant_id);

  -- A store with no entry has no month to close.
  IF EXISTS (SELECT 1 FROM journal_entries WHERE restaurant_id = p_restaurant_id) THEN
    SELECT min(m.period_start), count(*) INTO v_open_month, v_open_months
    FROM get_close_months(p_restaurant_id) m WHERE NOT m.is_closed;
  END IF;

  RETURN jsonb_build_object(
    -- The page shows "100 or more", so the count stops there.
    'lines_to_review', (
      SELECT count(*) FROM (
        SELECT 1 FROM bank_transactions
        WHERE restaurant_id = p_restaurant_id AND NOT is_categorized AND NOT is_split AND excluded_reason IS NULL
        LIMIT 100) x),
    'loan_payments', (
      -- Two loans can match one line.
      SELECT count(DISTINCT c.transaction_id) FROM get_loan_payment_candidates(p_restaurant_id) c),
    'sales_days', (
      SELECT count(*) FROM pos_sales_days d
      WHERE d.restaurant_id = p_restaurant_id AND (d.status LIKE 'waiting%' OR d.status = 'error')),
    'monthly_entries', CASE WHEN user_has_capability(p_restaurant_id, 'view:assets') THEN (
      SELECT count(*) FROM get_monthly_entry_summary(p_restaurant_id) s WHERE s.due_count > 0) END,
    -- The rule of the month-end checklist for one account, for the last month.
    'statement_banks', (
      SELECT count(DISTINCT COALESCE(b.account_id, b.connected_bank_id)) FROM reconciliation_banks(p_restaurant_id) b
      WHERE b.is_open
        AND EXISTS (SELECT 1 FROM bank_transactions bt
                    WHERE bt.connected_bank_id = b.connected_bank_id AND bank_txn_entry_day(bt.transaction_date, v_timezone) < v_month_start)
        AND reconciliation_covers(
          (SELECT max(r.statement_date) FROM bank_reconciliations r
           WHERE r.account_id = b.account_id AND r.status = 'completed'),
          b.is_card, v_month_start - 1) = 'no'),
    'open_month', v_open_month,
    'open_months', v_open_months);
END $$;

REVOKE ALL ON FUNCTION public.get_accounting_setup(uuid), public.get_accounting_attention(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_accounting_setup(uuid), public.get_accounting_attention(uuid) TO authenticated, service_role;

COMMENT ON FUNCTION public.get_accounting_setup(uuid) IS
  'The state of each accounting setup step, from the data. Reads only.';
COMMENT ON FUNCTION public.get_accounting_attention(uuid) IS
  'The accounting work that waits for a person now. Reads only.';

-- 4. The catalog keeps the menu groups of src/components/AppSidebar.nav.data.ts.
UPDATE public.area_catalog c SET ui_group = m.ui_group, band = m.ui_group, sort_order = m.sort_order
FROM (VALUES
  ('banking', 'Money In & Out', 1), ('transactions', 'Money In & Out', 2), ('expenses', 'Money In & Out', 3),
  ('print_checks', 'Money In & Out', 4), ('customers', 'Money In & Out', 5), ('invoices', 'Money In & Out', 6),
  ('stripe_account', 'Money In & Out', 7),
  ('chart_of_accounts', 'Books', 1), ('assets', 'Books', 2),
  ('financial_statements', 'Reports & Taxes', 1), ('budget', 'Reports & Taxes', 2),
  ('financial_intelligence', 'Reports & Taxes', 3), ('tax_package', 'Reports & Taxes', 4)
) m(area_key, ui_group, sort_order)
WHERE c.area_key = m.area_key;
