-- The database refuses a ledger entry that does not balance, for each writer.
-- Design: docs/accounting/packages/01-ledger.md.

-- Each line has one positive side. NOT VALID: the rule applies to new rows
-- only, so an old row does not block this migration. The ledger check lists
-- the old rows.
ALTER TABLE public.journal_entry_lines
  ADD CONSTRAINT journal_entry_lines_one_side
  CHECK (debit_amount >= 0 AND credit_amount >= 0 AND (debit_amount > 0) <> (credit_amount > 0)) NOT VALID;

-- Check one entry. It passes when it has two or more lines, the debits equal
-- the credits, and the header has the same totals. The one exception is the
-- exact opposite of an old entry that does not balance: the pair must net to
-- zero for each account and brand (see ledger_reverse_legacy_entry).
CREATE FUNCTION public.ledger_check_entry(p_entry_id uuid)
RETURNS void LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_entry  journal_entries%ROWTYPE;
  v_count  integer;
  v_debit  numeric;
  v_credit numeric;
BEGIN
  SELECT * INTO v_entry FROM journal_entries WHERE id = p_entry_id;
  IF v_entry.id IS NULL THEN
    RETURN;  -- The entry was deleted, for example with its restaurant.
  END IF;
  SELECT count(*), COALESCE(sum(debit_amount), 0), COALESCE(sum(credit_amount), 0)
    INTO v_count, v_debit, v_credit
  FROM journal_entry_lines WHERE journal_entry_id = p_entry_id;
  IF v_count >= 2 AND v_debit = v_credit
     AND v_entry.total_debit = v_debit AND v_entry.total_credit = v_credit THEN
    RETURN;
  END IF;

  IF v_entry.reverses_entry_id IS NOT NULL
     AND NOT ledger_entry_is_clean(v_entry.reverses_entry_id)
     AND NOT EXISTS (
       SELECT 1 FROM journal_entry_lines
       WHERE journal_entry_id IN (p_entry_id, v_entry.reverses_entry_id)
       GROUP BY account_id, segment_id
       HAVING sum(debit_amount - credit_amount) <> 0) THEN
    RETURN;
  END IF;
  RAISE EXCEPTION 'The entry % does not balance: % lines, debits %, credits %, header % and %',
    v_entry.entry_number, v_count, v_debit, v_credit, v_entry.total_debit, v_entry.total_credit
    USING ERRCODE = 'LG001';
END $$;

CREATE FUNCTION public.ledger_check_entry_trigger()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  IF TG_TABLE_NAME = 'journal_entries' THEN
    PERFORM ledger_check_entry(NEW.id);
  ELSE
    IF TG_OP <> 'INSERT' THEN
      PERFORM ledger_check_entry(OLD.journal_entry_id);
    END IF;
    IF TG_OP <> 'DELETE' AND (TG_OP = 'INSERT' OR NEW.journal_entry_id <> OLD.journal_entry_id) THEN
      PERFORM ledger_check_entry(NEW.journal_entry_id);
    END IF;
  END IF;
  RETURN NULL;
END $$;

-- Deferred: an entry gets its lines after its header, so the check runs at
-- commit. The header trigger does not fire for reversed_by_entry_id, the only
-- column that the kernel changes on a posted entry.
CREATE CONSTRAINT TRIGGER journal_entries_balance
  AFTER INSERT OR UPDATE OF total_debit, total_credit, reverses_entry_id ON public.journal_entries
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION public.ledger_check_entry_trigger();
CREATE CONSTRAINT TRIGGER journal_entry_lines_balance
  AFTER INSERT OR UPDATE OR DELETE ON public.journal_entry_lines
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION public.ledger_check_entry_trigger();

REVOKE ALL ON FUNCTION public.ledger_check_entry(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.ledger_check_entry_trigger() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ledger_check_entry(uuid) TO service_role;

-- Clients read the ledger. Only the posting functions write it.
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.journal_entries, public.journal_entry_lines FROM anon, authenticated;
