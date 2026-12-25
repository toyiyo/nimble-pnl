-- Expense health for the connector. Sales and costs come from the income
-- statement. Fees and outflows are bank facts that the ledger does not label.
CREATE FUNCTION public.get_ledger_expense_health(
  p_restaurant_id uuid, p_start date, p_end date,
  p_fee_patterns text[], p_connected_bank_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_tz     text;
  v_income jsonb;
  v_bank   jsonb;
  v_open   numeric;
BEGIN
  PERFORM ledger_assert_report(p_restaurant_id, p_start, p_end);
  -- The caller sends the patterns, so the result tells facts about bank text.
  PERFORM ledger_assert_access(p_restaurant_id, 'view:transactions');
  SELECT r.timezone INTO v_tz FROM restaurants r WHERE r.id = p_restaurant_id;

  SELECT jsonb_object_agg(i.line_key, i.amount) INTO v_income
  FROM get_income_statement(p_restaurant_id, p_start, p_end) i
  WHERE i.line_key IN ('net_sales', 'total_cogs', 'total_labor', 'prime_cost');

  SELECT jsonb_build_object(
      'total_outflows', COALESCE(sum(-b.amount), 0),
      'processing_fees', COALESCE(sum(-b.amount) FILTER (WHERE
        lower(concat_ws(' ', b.description, b.merchant_name)) LIKE ANY (COALESCE(p_fee_patterns, '{}'))), 0))
    INTO v_bank
  FROM bank_transactions b
  WHERE b.restaurant_id = p_restaurant_id AND b.amount < 0
    AND NOT b.is_transfer AND b.excluded_reason IS NULL AND b.status <> 'void'
    AND (p_connected_bank_id IS NULL OR b.connected_bank_id = p_connected_bank_id)
    AND b.transaction_date >= (p_start - 1)::timestamp AT TIME ZONE 'UTC'
    AND b.transaction_date <  (p_end + 2)::timestamp AT TIME ZONE 'UTC'
    AND bank_txn_entry_day(b.transaction_date, v_tz) BETWEEN p_start AND p_end;

  SELECT u.outflow INTO v_open
  FROM get_uncategorized_bank_summary(p_restaurant_id, p_start, p_end, p_connected_bank_id) u;

  RETURN v_income || v_bank || jsonb_build_object('uncategorized_spend', v_open);
END $$;

REVOKE ALL ON FUNCTION public.get_ledger_expense_health(uuid, date, date, text[], uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_ledger_expense_health(uuid, date, date, text[], uuid) TO authenticated, service_role;
