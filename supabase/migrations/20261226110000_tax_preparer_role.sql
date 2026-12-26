-- The tax preparer: a read-only builtin role for the books, plus the area
-- `tax_package`. Design: docs/accounting/packages/11-tax-package.md.
--
-- The accountant role does not lose a right. It gets the new area.

-- 1. The area. The page is /tax-package in the Accounting group.
INSERT INTO public.area_catalog (area_key, ui_group, band, sort_order, max_level_collaborator)
SELECT 'tax_package', 'Accounting', 'Accounting', max(sort_order) + 1, 'manage'
FROM public.area_catalog WHERE band = 'Accounting';

-- 2. The role string
ALTER TABLE public.user_restaurants DROP CONSTRAINT user_restaurants_role_check;
ALTER TABLE public.user_restaurants ADD CONSTRAINT user_restaurants_role_check CHECK (role IN (
  'owner', 'manager', 'operations_manager', 'chef', 'staff', 'kiosk',
  'collaborator_accountant', 'collaborator_inventory', 'collaborator_chef',
  'collaborator_operations_manager', 'collaborator_custom', 'collaborator_tax_preparer'));

CREATE OR REPLACE FUNCTION public.builtin_role_id_for(p_role TEXT)
RETURNS UUID LANGUAGE sql IMMUTABLE AS $$
  SELECT m.builtin_role_id
  FROM (VALUES
    ('owner',                           'b0000000-0000-0000-0000-000000000001'::uuid),
    ('manager',                         'b0000000-0000-0000-0000-000000000002'::uuid),
    ('operations_manager',              'b0000000-0000-0000-0000-000000000003'::uuid),
    ('chef',                            'b0000000-0000-0000-0000-000000000004'::uuid),
    ('staff',                           'b0000000-0000-0000-0000-000000000005'::uuid),
    ('kiosk',                           'b0000000-0000-0000-0000-000000000006'::uuid),
    ('collaborator_accountant',         'b0000000-0000-0000-0000-000000000007'::uuid),
    ('collaborator_inventory',          'b0000000-0000-0000-0000-000000000008'::uuid),
    ('collaborator_chef',               'b0000000-0000-0000-0000-000000000009'::uuid),
    ('collaborator_operations_manager', 'b0000000-0000-0000-0000-00000000000a'::uuid),
    ('collaborator_tax_preparer',       'b0000000-0000-0000-0000-00000000000b'::uuid)
  ) AS m(legacy_role, builtin_role_id)
  WHERE m.legacy_role = p_role;
$$;

INSERT INTO public.roles (id, restaurant_id, name, description, flavor, builtin, legacy_role) VALUES
  ('b0000000-0000-0000-0000-00000000000b', NULL, 'Tax Preparer',
   'Read-only access to the books, and the tax package', 'collaborator', true, 'collaborator_tax_preparer');

INSERT INTO public.role_areas (role_id, area_key, level) VALUES
  ('b0000000-0000-0000-0000-00000000000b', 'transactions', 'view'),
  ('b0000000-0000-0000-0000-00000000000b', 'chart_of_accounts', 'view'),
  ('b0000000-0000-0000-0000-00000000000b', 'financial_statements', 'view'),
  ('b0000000-0000-0000-0000-00000000000b', 'assets', 'view'),
  ('b0000000-0000-0000-0000-00000000000b', 'settings', 'view'),
  ('b0000000-0000-0000-0000-00000000000b', 'tax_package', 'manage'),
  ('b0000000-0000-0000-0000-000000000001', 'tax_package', 'manage'),  -- Owner
  ('b0000000-0000-0000-0000-000000000002', 'tax_package', 'manage'),  -- Manager
  ('b0000000-0000-0000-0000-000000000007', 'tax_package', 'manage');  -- Accountant

-- 3. The invite matrix. tests/unit/inviteMatrixMirror.test.ts reads both
--    functions from the last file that defines the first one.
CREATE OR REPLACE FUNCTION public.invitable_roles(p_inviter TEXT)
RETURNS TEXT[] LANGUAGE sql IMMUTABLE AS $$
  SELECT m.targets
  FROM (VALUES
    ('owner', ARRAY['owner','manager','operations_manager','chef','staff',
                    'collaborator_accountant','collaborator_inventory',
                    'collaborator_chef','collaborator_operations_manager',
                    'collaborator_tax_preparer']),
    ('manager', ARRAY['manager','operations_manager','chef','staff',
                      'collaborator_accountant','collaborator_inventory',
                      'collaborator_chef','collaborator_operations_manager',
                      'collaborator_tax_preparer']),
    ('operations_manager', ARRAY['staff'])
  ) AS m(inviter, targets)
  WHERE m.inviter = p_inviter;
$$;

CREATE OR REPLACE FUNCTION public.can_invite_custom_role(p_inviter TEXT)
RETURNS BOOLEAN LANGUAGE sql IMMUTABLE AS $$
  SELECT p_inviter = ANY (ARRAY['owner','manager']);
$$;

-- 4. Change the live body of user_has_capability, as 20261213120000_goals_area.sql
--    does. An invited member has role_id NULL, so the legacy path is the usual one.
DO $$
DECLARE
  v_def text := pg_get_functiondef('public.user_has_capability(uuid,text)'::regprocedure);
  -- Before the first use of the legacy path: read the areas of this role.
  v_a1 constant text := '^([ \t]*)IF v_role_id IS NULL AND p_capability IN \(''view:pay_rates'', ''view:employee_pii''\) THEN$';
  v_a2 constant text := '^([ \t]*)WHEN ''edit:assets'' THEN v_role IN .*$';
  v_a3 constant text := '^([ \t]*)\(''edit:assets'',[ \t]*''assets'',[ \t]*''manage''\),$';
  v_anchor text;
BEGIN
  FOREACH v_anchor IN ARRAY ARRAY[v_a1, v_a2, v_a3] LOOP
    IF (SELECT count(*) FROM regexp_matches(v_def, v_anchor, 'gn')) <> 1 THEN
      RAISE EXCEPTION 'user_has_capability: the anchor % does not match one time', v_anchor;
    END IF;
  END LOOP;
  v_def := regexp_replace(v_def, v_a1,
    '\1-- The tax preparer has no legacy branch. The areas of the builtin role answer.' || chr(10) ||
    '\1IF v_role_id IS NULL AND v_role = ''collaborator_tax_preparer'' THEN' || chr(10) ||
    '\1  v_role_id := public.builtin_role_id_for(v_role);' || chr(10) ||
    '\1END IF;' || chr(10) || chr(10) || '\&', 'n');
  v_def := regexp_replace(v_def, v_a2, '\&' || chr(10) ||
    '\1WHEN ''view:tax_package'' THEN v_role IN (''owner'', ''manager'', ''collaborator_accountant'')' || chr(10) ||
    '\1WHEN ''edit:tax_line_map'' THEN v_role IN (''owner'', ''manager'', ''collaborator_accountant'')', 'n');
  v_def := regexp_replace(v_def, v_a3, '\&' || chr(10) ||
    '\1(''view:tax_package'',           ''tax_package'',         ''view''),' || chr(10) ||
    '\1(''edit:tax_line_map'',          ''tax_package'',         ''manage''),', 'n');
  EXECUTE v_def;
END $$;
