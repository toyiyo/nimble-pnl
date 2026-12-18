# Plan: week template apply follow-up (on top of PR #908)

Design: `docs/superpowers/specs/2026-11-28-mcp-week-template-tools-design.md`
(revision 3). TLA+: `specs/tla/week-template-apply/` (10/10 configs pass).
Branch: `claude/zen-ramanujan-yv5jhi`.

Rules for every task: TDD (red, green, refactor, commit). Stage explicit
paths only. Prose in STE-aligned English. Migration versions must sort after
the highest version on `origin/main` at commit time.

## Tasks

### T1. Apply record table
- Migration `<ts>_schedule_template_applications.sql`: the DDL of design
  3.2. RLS SELECT with `view:scheduling`. RLS INSERT with `edit:scheduling`
  and `applied_by = auth.uid()`. REVOKE UPDATE, DELETE from `anon`,
  `authenticated`.
- Migration `<ts>_idx_shifts_restaurant_start.sql` (own file):
  `CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_shifts_restaurant_start ON
  shifts (restaurant_id, start_time)`.
- pgTAP `supabase/tests/schedule_template_applications.test.sql`: RLS read
  for a scheduler, no read for another tenant, an insert with another
  `applied_by` is refused, an insert without `edit:scheduling` is refused,
  UPDATE and DELETE are refused.

### T2. Executor `apply_week_template_plan`
- Migration `<ts>_apply_week_template_plan.sql`. The signature, the
  function clauses, the grants and steps 1-7 of design 3.2. Same lock keys
  and order as `mcp_apply_week_template`. `COMMENT ON FUNCTION ...
  'DEPRECATED ...'` on `apply_schedule_plan_template` and
  `mcp_apply_week_template` (no `CREATE OR REPLACE`).
- pgTAP `supabase/tests/apply_week_template_plan.test.sql`: one test per
  check in design section 6.

### T3. Shared planner, pure part
- `supabase/functions/_shared/weekTemplatePlan.ts`: move the time math from
  `mcpWeekTemplateTools.ts:124` and `:149`. Add `planWeek(input)`: live and
  pinned shifts, the equality tuple, replace and fill rules, skips, flags,
  notify, expected (raw `updated_at` strings, employees with `is_active`).
- `tests/unit/weekTemplatePlan.test.ts`: the rules, idempotency on
  generated weeks, the TLA+ counterexample traces as fixed cases (stale
  state, protected shift, cancelled shift), DST gap and repeat, and an
  import-list test (no `mcp*.ts`, `tools-registry.ts`, `Deno.`, `npm:`,
  `jsr:` or URL import).

### T4. Shared planner, loader
- `loadWeekPlanInput(client: LaborQueryClient, restaurantId, templateId,
  monday, tz)`: template, shifts of the read range (keyset, #908 loader),
  the shift ids with a punch or an active trade, approved time off of the
  week, employees, last apply. Uses only `labor/loaderQuery.ts` and
  `labor/fetchAllRows.ts`. A capped read throws.
- Unit tests with a fake client.

### T5. MCP `apply_week_template`
- Use the planner and the executor. Args `mode: replace | fill_gaps`
  (`merge` alias) and `time_off: skip | trade`. Preview fields of design 3.4.
  Map `PT409` to `STALE_PREVIEW`. Delete `planApply` and `weekHash`.
- Change the tool definition (args only) in the registry file that holds it.
- Unit tests in `tests/unit/mcpWeekTemplateTools.test.ts`.

### T6. MCP `get_week_template`
- Add `by_employee` (days, local `HH:MM`, hours = span minus break,
  overnight wraps) and `total_hours`. Keep `entries`.
- Unit tests.

### T7. Client time math
- `src/lib/schedulePlanTemplates.ts`: re-export the shared time math; keep
  `buildTemplateSnapshot`. Fix the imports and the existing tests.

### T8. App apply flow
- `useWeekTemplatePlan` (`useQuery`, key and `staleTime: 0` of design 3.4)
  and `applyTemplatePlan` (`useMutation`, sends the plan on screen,
  invalidates the five keys of design 3.4). Remove the old `applyTemplate`.
- `TemplateMergeMode` becomes `'replace' | 'fill_gaps'`. New labels and the
  time-off fieldset in `TemplateApplyFields.tsx`.
- New `WeekTemplatePlanReview` component: the review content of design 3.4,
  10 rows per disclosure, `aria-live` counts, icon plus text flags.
- `ApplyWeekTemplateDialog` and the template tab of `CopyWeekDialog`: the
  states pick, planning, plan error, review, done. Focus moves to each
  state heading. `PT409`, `55P03`, `22023`, `42501` show inline text, no
  generic toast. `max-w-md max-h-[80vh]`, sticky header and footer.
- Unit tests for the hooks (`tests/unit/useWeekTemplatePlan.test.ts`).

### T9. E2E
- `tests/e2e/week-templates.spec.ts`: wait for
  `rpc/apply_week_template_plan`; the summary shows before the confirm;
  apply writes; a second apply shows "This week already matches the
  template."; fill gaps keeps an edited shift; one Copy Week case.

### T10. Types and docs
- Add the new RPC and table to `src/integrations/supabase/types.ts`.
- `docs/CLAUDE_INTEGRATION.md`: the new args of `apply_week_template`.

## Order and dependencies

T1 → T2 → T3 → T4 → T5 → T6 → T7 → T8 → T9 → T10.
T3 does not depend on T1 or T2, but the order keeps one task at a time.

## Done

Unit tests, pgTAP for the new SQL, `tlc.sh all` green, typecheck, lint,
build, E2E for the dialog, QA pass, PR to `main` with green CI and every
review comment triaged.
