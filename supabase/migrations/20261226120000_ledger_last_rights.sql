-- The last rights of the accounting work. This file runs after all packages,
-- because it changes objects of packages 3, 8 and 9. Owner: package 1.

-- Clients call none of these without a sign-in. The account triggers run as the
-- signed-in user, so that role keeps the right.
DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'ledger_income_section(text,text,text)', 'ledger_cash_flow_section(text,text,text)',
    'suggest_report_section(text,text,text)', 'set_suggested_report_section()',
    'reset_report_section_on_type_change()', 'calculate_asset_depreciation(uuid,date,date)']
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM PUBLIC, anon', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO authenticated, service_role', f);
  END LOOP;
END $$;

-- TRUNCATE ignores the row access rules.
REVOKE TRUNCATE ON public.ledger_segments, public.ledger_account_roles,
  public.ledger_segment_items, public.ledger_export_layouts FROM anon, authenticated;
