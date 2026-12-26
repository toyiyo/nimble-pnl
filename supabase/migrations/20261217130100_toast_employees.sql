-- Toast employee display names, plus name sync status on toast_connections.
CREATE TABLE IF NOT EXISTS public.toast_employees (
  restaurant_id uuid NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  toast_employee_guid text NOT NULL,
  display_name text NULL CHECK (display_name <> ''),
  deleted boolean NOT NULL DEFAULT false,
  synced_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (restaurant_id, toast_employee_guid)
);

ALTER TABLE public.toast_employees ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "POS and payroll viewers can view Toast employees" ON public.toast_employees;
CREATE POLICY "POS and payroll viewers can view Toast employees"
  ON public.toast_employees FOR SELECT TO authenticated
  USING (
    user_has_capability(restaurant_id, 'view:pos_sales')
    OR user_has_capability(restaurant_id, 'view:payroll')
  );

REVOKE ALL ON public.toast_employees FROM anon, PUBLIC;
REVOKE ALL ON public.toast_employees FROM authenticated;
GRANT SELECT ON public.toast_employees TO authenticated;

ALTER TABLE public.toast_connections
  ADD COLUMN IF NOT EXISTS employees_synced_at timestamptz NULL,
  ADD COLUMN IF NOT EXISTS employees_sync_status text NULL
    CHECK (employees_sync_status IN ('ok', 'no_access', 'error'));
