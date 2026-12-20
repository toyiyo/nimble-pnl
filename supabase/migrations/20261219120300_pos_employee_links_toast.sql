-- ============================================================================
-- Toast order server: allow Toast in pos_employee_links (design D6)
--
-- A link maps a POS login to an employee. Toast logins use the server GUID
-- as pos_employee_id.
-- ============================================================================
ALTER TABLE public.pos_employee_links
  DROP CONSTRAINT IF EXISTS pos_employee_links_pos_system_check;
ALTER TABLE public.pos_employee_links
  ADD CONSTRAINT pos_employee_links_pos_system_check
  CHECK (pos_system IN ('focus', 'toast'));
