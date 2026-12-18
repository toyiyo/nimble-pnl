-- Apply record table for apply_week_template_plan.
-- The executor writes one row per apply. The planner reads the rows to set
-- the edited_after_apply flag (from written) and the deleted_day flag (from
-- slots).
-- Design: docs/superpowers/specs/2026-11-28-mcp-week-template-tools-design.md (3.2)

CREATE TABLE public.schedule_template_applications (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES public.restaurants ON DELETE CASCADE,
  template_id   uuid REFERENCES public.schedule_plan_templates ON DELETE SET NULL,
  week_start    date NOT NULL,
  mode          text NOT NULL CHECK (mode IN ('replace', 'fill_gaps')),
  applied_at    timestamptz NOT NULL DEFAULT now(),
  applied_by    uuid REFERENCES auth.users ON DELETE SET NULL,
  slots         text[] NOT NULL,
  -- One entry for each live shift of the week that the apply inserts,
  -- changes or keeps equal: {id, start_time, end_time, break_duration,
  -- position, notes}, with the stored values. The planner compares these
  -- edit tuples to set the edited_after_apply flag (design 3.1, revision 4).
  written       jsonb NOT NULL
);

CREATE INDEX idx_schedule_template_applications_restaurant_week
  ON public.schedule_template_applications (restaurant_id, week_start, applied_at DESC);

ALTER TABLE public.schedule_template_applications ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Users with view:scheduling read apply records"
  ON public.schedule_template_applications
  FOR SELECT
  USING (public.user_has_capability(restaurant_id, 'view:scheduling'));

-- The executor is SECURITY INVOKER, so it needs this policy. A direct
-- insert can write a false record. Only a user who can edit every shift can
-- do this, and the record changes only two planner flags (design 7). The
-- template must be a template of the same restaurant: no cross-tenant
-- reference.
CREATE POLICY "Users with edit:scheduling insert own apply records"
  ON public.schedule_template_applications
  FOR INSERT
  WITH CHECK (
    public.user_has_capability(restaurant_id, 'edit:scheduling')
    AND applied_by = auth.uid()
    AND (
      template_id IS NULL
      OR EXISTS (
        SELECT 1 FROM public.schedule_plan_templates t
        WHERE t.id = template_id
          AND t.restaurant_id = schedule_template_applications.restaurant_id
      )
    )
  );

-- The record is append-only.
REVOKE UPDATE, DELETE ON public.schedule_template_applications FROM anon, authenticated;
