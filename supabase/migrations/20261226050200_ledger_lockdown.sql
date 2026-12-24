-- Package 5: no role changes or deletes a posted entry.
-- Design: docs/accounting/packages/05-journal-entries.md, section 3.4.
-- This migration needs package 1, which moves the last direct writers.

-- 1. The rights and the policies of the clients and of the service role.
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.journal_entries, public.journal_entry_lines
  FROM anon, authenticated, service_role;
DROP POLICY "Owners and managers can manage journal entries" ON public.journal_entries;
DROP POLICY "Users can insert journal_entries for their restaurants" ON public.journal_entries;
DROP POLICY "Users can update journal_entries for their restaurants" ON public.journal_entries;
DROP POLICY "Users can delete journal_entries for their restaurants" ON public.journal_entries;
DROP POLICY "Owners and managers can manage journal entry lines" ON public.journal_entry_lines;

-- Two old policies let each member read the books, also staff and a kiosk.
DROP POLICY "Users can view journal entries for their restaurants" ON public.journal_entries;
DROP POLICY "Users can view journal_entries for their restaurants" ON public.journal_entries;
DROP POLICY "Users can view journal entry lines for their restaurants" ON public.journal_entry_lines;
CREATE POLICY "Members with book access view journal entries" ON public.journal_entries FOR SELECT TO authenticated
  USING (public.user_has_capability(restaurant_id, 'view:transactions')
      OR public.user_has_capability(restaurant_id, 'view:financial_statements'));
-- The policy of journal_entries also applies to this subquery.
CREATE POLICY "Members with book access view journal entry lines" ON public.journal_entry_lines FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.journal_entries e WHERE e.id = journal_entry_id));

-- 2. The triggers also stop SECURITY DEFINER functions and the table owner.
CREATE FUNCTION public.journal_entries_guard()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  -- is_balanced is a generated column. A BEFORE trigger does not see its new value.
  v_free constant text[] := ARRAY['reversed_by_entry_id', 'updated_at', 'is_balanced'];
BEGIN
  -- Only the cascade of a deleted restaurant deletes an entry.
  IF TG_OP = 'DELETE' AND NOT EXISTS (SELECT 1 FROM restaurants WHERE id = OLD.restaurant_id) THEN
    RETURN OLD;
  END IF;
  -- The one permitted change: the link to the entry that reverses this entry.
  IF TG_OP = 'UPDATE' AND to_jsonb(NEW) - v_free = to_jsonb(OLD) - v_free
     AND (NEW.reversed_by_entry_id IS NOT DISTINCT FROM OLD.reversed_by_entry_id
          OR (OLD.reversed_by_entry_id IS NULL AND EXISTS (
                SELECT 1 FROM journal_entries r
                WHERE r.id = NEW.reversed_by_entry_id AND r.reverses_entry_id = OLD.id))) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'A posted entry cannot change. Reverse it and post a new entry' USING ERRCODE = 'LG006';
END $$;

CREATE FUNCTION public.journal_entry_lines_guard()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  IF TG_OP = 'DELETE' AND NOT EXISTS (SELECT 1 FROM journal_entries WHERE id = OLD.journal_entry_id) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'A line of a posted entry cannot change. Reverse the entry and post a new entry' USING ERRCODE = 'LG006';
END $$;

CREATE TRIGGER journal_entries_no_change BEFORE UPDATE OR DELETE ON public.journal_entries
  FOR EACH ROW EXECUTE FUNCTION public.journal_entries_guard();
CREATE TRIGGER journal_entries_no_truncate BEFORE TRUNCATE ON public.journal_entries
  FOR EACH STATEMENT EXECUTE FUNCTION public.journal_entries_guard();
CREATE TRIGGER journal_entry_lines_no_change BEFORE UPDATE OR DELETE ON public.journal_entry_lines
  FOR EACH ROW EXECUTE FUNCTION public.journal_entry_lines_guard();
CREATE TRIGGER journal_entry_lines_no_truncate BEFORE TRUNCATE ON public.journal_entry_lines
  FOR EACH STATEMENT EXECUTE FUNCTION public.journal_entry_lines_guard();
REVOKE ALL ON FUNCTION public.journal_entries_guard(), public.journal_entry_lines_guard() FROM PUBLIC, anon, authenticated;

-- 3. The cascade of a deleted restaurant deletes the accounts before the
-- lines. A check at commit lets the cascade end first. An account with posted
-- lines still cannot be deleted.
ALTER TABLE public.journal_entry_lines
  DROP CONSTRAINT journal_entry_lines_account_id_fkey,
  ADD CONSTRAINT journal_entry_lines_account_id_fkey
    FOREIGN KEY (account_id) REFERENCES public.chart_of_accounts(id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE public.journal_entry_lines
  ALTER CONSTRAINT journal_entry_lines_segment_id_fkey DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE public.connected_banks
  ALTER CONSTRAINT connected_banks_ledger_account_fkey DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE public.ledger_account_roles
  ALTER CONSTRAINT ledger_account_roles_account_id_restaurant_id_fkey DEFERRABLE INITIALLY DEFERRED;
