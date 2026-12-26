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

-- Production has some older split helpers that no migration makes. They write
-- splits with no ledger entry, and no code calls them. Their trigger on bank
-- lines never fires its rule, because category_id always points to an account.
-- A database that comes from the migrations does not have them.
DROP TRIGGER IF EXISTS trigger_auto_apply_bank_split_rules ON public.bank_transactions;
DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'apply_rules_to_bank_transactions_debug(uuid,integer)', 'apply_rules_to_pos_sales_debug(uuid,integer)',
    'apply_split_rule_to_bank_transaction(uuid,uuid,numeric)', 'apply_split_rule_to_pos_sale(uuid,uuid,numeric)',
    'auto_apply_bank_split_rules()', 'auto_apply_pos_split_rules()']
  LOOP
    IF to_regprocedure('public.' || f) IS NOT NULL THEN
      EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM PUBLIC, anon, authenticated', f);
    END IF;
  END LOOP;
END $$;
