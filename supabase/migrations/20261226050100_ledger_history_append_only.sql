-- Package 5: an append-only history of the books.
-- Design: docs/accounting/packages/05-journal-entries.md, section 3.4.

-- Refuse each change. A delete passes only when the restaurant row is gone,
-- thus only in the cascade of a deleted restaurant. The foreign key makes a
-- different row with no restaurant impossible.
CREATE FUNCTION public.ledger_history_guard()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  IF TG_OP = 'DELETE' AND NOT EXISTS (SELECT 1 FROM restaurants WHERE id = OLD.restaurant_id) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'The history of the books cannot change' USING ERRCODE = 'LG006';
END $$;

CREATE TRIGGER ledger_history_no_change BEFORE UPDATE OR DELETE ON public.ledger_history
  FOR EACH ROW EXECUTE FUNCTION public.ledger_history_guard();
CREATE TRIGGER ledger_history_no_truncate BEFORE TRUNCATE ON public.ledger_history
  FOR EACH STATEMENT EXECUTE FUNCTION public.ledger_history_guard();

-- A trigger sees each writer of a category: the page, a rule, the AI, a sync.
CREATE FUNCTION public.log_bank_transaction_category()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  PERFORM log_ledger_event(NEW.restaurant_id, 'categorized', 'bank_transaction', NEW.id,
    jsonb_build_object('category_id', OLD.category_id, 'is_split', OLD.is_split, 'is_transfer', OLD.is_transfer),
    jsonb_build_object('category_id', NEW.category_id, 'is_split', NEW.is_split, 'is_transfer', NEW.is_transfer),
    NULL, CASE WHEN auth.uid() IS NULL THEN 'system' ELSE 'user' END);
  RETURN NULL;
END $$;

CREATE TRIGGER log_bank_transaction_category AFTER UPDATE ON public.bank_transactions
  FOR EACH ROW
  WHEN ((OLD.category_id, OLD.is_split, OLD.is_transfer) IS DISTINCT FROM (NEW.category_id, NEW.is_split, NEW.is_transfer))
  EXECUTE FUNCTION public.log_bank_transaction_category();

CREATE FUNCTION public.log_fiscal_period_state()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_was  boolean := TG_OP <> 'INSERT' AND OLD.is_closed;
  v_is   boolean := TG_OP <> 'DELETE' AND NEW.is_closed;
  v_row  fiscal_periods%ROWTYPE := CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  v_old  jsonb := CASE WHEN TG_OP <> 'INSERT' THEN jsonb_build_object('period_start', OLD.period_start, 'period_end', OLD.period_end, 'is_closed', OLD.is_closed) END;
  v_new  jsonb := CASE WHEN TG_OP <> 'DELETE' THEN jsonb_build_object('period_start', NEW.period_start, 'period_end', NEW.period_end, 'is_closed', NEW.is_closed) END;
  v_event text;
BEGIN
  v_event := CASE
    WHEN v_is AND NOT v_was THEN 'closed'
    WHEN v_was AND NOT v_is THEN 'reopened'
    WHEN v_was AND v_is AND (OLD.period_start, OLD.period_end) IS DISTINCT FROM (NEW.period_start, NEW.period_end) THEN 'period_changed'
  END;
  -- In the cascade of a deleted restaurant the history has no parent row.
  IF v_event IS NOT NULL AND EXISTS (SELECT 1 FROM restaurants WHERE id = v_row.restaurant_id) THEN
    PERFORM log_ledger_event(v_row.restaurant_id, v_event, 'fiscal_period', v_row.id, v_old, v_new,
      NULL, CASE WHEN auth.uid() IS NULL THEN 'system' ELSE 'user' END);
  END IF;
  RETURN NULL;
END $$;

CREATE TRIGGER log_fiscal_period_state AFTER INSERT OR UPDATE OR DELETE ON public.fiscal_periods
  FOR EACH ROW EXECUTE FUNCTION public.log_fiscal_period_state();

REVOKE ALL ON FUNCTION public.ledger_history_guard(), public.log_bank_transaction_category(),
  public.log_fiscal_period_state() FROM PUBLIC, anon, authenticated;
