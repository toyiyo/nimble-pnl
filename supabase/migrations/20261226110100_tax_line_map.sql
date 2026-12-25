-- The tax return line of each account. The tax preparer writes it. The app
-- never fills a line. Design: docs/accounting/packages/11-tax-package.md.
CREATE TABLE public.tax_line_map (
  restaurant_id uuid NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  account_id    uuid NOT NULL,
  tax_line      varchar(200) NOT NULL CHECK (btrim(tax_line) <> ''),
  tax_form      varchar(100) NOT NULL DEFAULT '',
  note          varchar(1000) NOT NULL DEFAULT '',
  updated_at    timestamptz NOT NULL DEFAULT now(),
  updated_by    uuid,
  PRIMARY KEY (restaurant_id, account_id),
  FOREIGN KEY (account_id, restaurant_id) REFERENCES public.chart_of_accounts (id, restaurant_id) ON DELETE CASCADE
);
CREATE INDEX idx_tax_line_map_account ON public.tax_line_map (account_id);
ALTER TABLE public.tax_line_map ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Tax package users view tax lines" ON public.tax_line_map FOR SELECT TO authenticated
  USING (public.user_has_capability(restaurant_id, 'view:tax_package'));
REVOKE ALL ON public.tax_line_map FROM anon, authenticated;
GRANT SELECT ON public.tax_line_map TO authenticated;

-- NULL keeps the value, so two users can change two fields of one account.
-- An empty line deletes the mapping. The same values write nothing.
CREATE FUNCTION public.set_tax_line(
  p_restaurant_id uuid, p_account_id uuid, p_tax_line text DEFAULT NULL, p_tax_form text DEFAULT NULL, p_note text DEFAULT NULL)
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_line text;
  v_form text;
  v_note text;
  v_old  jsonb;
  v_new  jsonb;
BEGIN
  PERFORM ledger_assert_access(p_restaurant_id, 'edit:tax_line_map');
  -- The account row lock puts two edits of one account in sequence, also when
  -- the map has no row yet. So the old value in the history is correct.
  PERFORM 1 FROM chart_of_accounts
  WHERE id = p_account_id AND restaurant_id = p_restaurant_id FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'The account is not in this restaurant' USING ERRCODE = 'LG004';
  END IF;

  SELECT jsonb_build_object('tax_line', tax_line, 'tax_form', tax_form, 'note', note) INTO v_old
  FROM tax_line_map WHERE restaurant_id = p_restaurant_id AND account_id = p_account_id;
  v_line := btrim(COALESCE(p_tax_line, v_old->>'tax_line', ''));
  v_form := btrim(COALESCE(p_tax_form, v_old->>'tax_form', ''));
  v_note := btrim(COALESCE(p_note, v_old->>'note', ''));
  IF v_line <> '' THEN
    v_new := jsonb_build_object('tax_line', v_line, 'tax_form', v_form, 'note', v_note);
  END IF;
  IF v_new IS NOT DISTINCT FROM v_old THEN
    RETURN;
  END IF;

  IF v_new IS NULL THEN
    DELETE FROM tax_line_map WHERE restaurant_id = p_restaurant_id AND account_id = p_account_id;
  ELSE
    INSERT INTO tax_line_map (restaurant_id, account_id, tax_line, tax_form, note, updated_by)
    VALUES (p_restaurant_id, p_account_id, v_line, v_form, v_note, auth.uid())
    ON CONFLICT (restaurant_id, account_id) DO UPDATE
      SET tax_line = EXCLUDED.tax_line, tax_form = EXCLUDED.tax_form, note = EXCLUDED.note,
          updated_at = now(), updated_by = EXCLUDED.updated_by;
  END IF;
  PERFORM log_ledger_event(p_restaurant_id, 'tax_line_changed', 'chart_of_accounts', p_account_id, v_old, v_new);
END $$;
-- A change of an account changes the reports, so it goes in the history. The
-- cached balance and the segments do not change the tax package.
CREATE FUNCTION public.log_account_change()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  PERFORM log_ledger_event(NEW.restaurant_id, 'account_changed', 'chart_of_accounts', NEW.id,
    jsonb_build_object('account_code', OLD.account_code, 'account_name', OLD.account_name, 'account_type', OLD.account_type,
      'account_subtype', OLD.account_subtype, 'report_section', OLD.report_section, 'is_active', OLD.is_active),
    jsonb_build_object('account_code', NEW.account_code, 'account_name', NEW.account_name, 'account_type', NEW.account_type,
      'account_subtype', NEW.account_subtype, 'report_section', NEW.report_section, 'is_active', NEW.is_active));
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.log_account_change() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER chart_of_accounts_log_change AFTER UPDATE ON public.chart_of_accounts
  FOR EACH ROW WHEN ((OLD.account_code, OLD.account_name, OLD.account_type, OLD.account_subtype, OLD.report_section, OLD.is_active)
    IS DISTINCT FROM (NEW.account_code, NEW.account_name, NEW.account_type, NEW.account_subtype, NEW.report_section, NEW.is_active))
  EXECUTE FUNCTION public.log_account_change();

REVOKE ALL ON FUNCTION public.set_tax_line(uuid, uuid, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_tax_line(uuid, uuid, text, text, text) TO authenticated, service_role;
