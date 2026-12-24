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

-- close_fiscal_month and reopen_fiscal_month (package 6) log the month events.

REVOKE ALL ON FUNCTION public.ledger_history_guard(), public.log_bank_transaction_category()
  FROM PUBLIC, anon, authenticated;
