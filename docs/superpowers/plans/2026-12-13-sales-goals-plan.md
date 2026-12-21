# Item sales goals — implementation plan

Design: `docs/superpowers/specs/2026-12-13-sales-goals-design.md`
Branch: `claude/funny-fermat-hbtll8`

Rules for every task:

- TDD: write the failing test first, see it fail, then write the code.
- Commit each task with explicit paths (`git add <paths>`). Never `git add -A`.
- Never stage `supabase/config.toml` (it has a local-only Realtime change).
- Before the push that opens the PR, fetch `origin/main` and check that the
  migration prefixes below are later than every migration on main.

Migration files (prefix generated 2026-12-13, later than
`20261210120100_get_item_sales.sql`):

| File | Content |
|---|---|
| `20261213120000_goals_area.sql` | Area row, renumber, builtin grants, `user_has_capability` rewrite |
| `20261213120100_sales_goals.sql` | Table, guard trigger, RLS, `_sales_goal_local_today`, both RPCs |
| `20261213120200_idx_unified_sales_goal_units.sql` | `CREATE INDEX CONCURRENTLY` only (`-- supabase: no-transaction`) |
| `20261213120300_assert_idx_unified_sales_goal_units_valid.sql` | `indisvalid` check |

## TLA+ (done before the build, at the user's request)

`specs/tla/sales-goals/SalesGoals.tla` and 4 configs. Result: 4/4 configs
matched their EXPECT (design section 11). Commit them with the design change.
Run `.claude/skills/run-tla/tlc.sh all specs/tla/sales-goals` again if a task
changes the save or the read shape.

## Database

### Task 1 — `goals` area and capabilities

1. Write `supabase/tests/goals_area_test.sql` (RED):
   - `area_catalog` has `goals` in band `Main`, `sort_order` 4,
     `max_level_collaborator = 'view'`.
   - Main band order: dashboard 1, integrations 2, sales 3, goals 4,
     reviews 6, returning_guests 7.
   - Builtin grants: Owner, Manager, Operations Manager `manage`; Chef `view`;
     no row for Employee, Kiosk, collaborators.
   - `user_has_capability` for `view:goals` and `manage:goals`: legacy role
     path (owner, manager, operations_manager, chef, staff,
     collaborator_operations_manager) and `role_id` path (builtin Owner,
     Chef, Employee).
   - `view:pos_sales` still answers as before (regression).
   - `has_function_privilege('authenticated', 'public.user_has_capability(uuid,text)', 'EXECUTE')`.
2. Change the pinned tests: `roles_schema_test.sql:391-393` (33),
   `page_areas_catalog_test.sql:4` (33), `reviews_area_catalog_test.sql:28-30`
   (reviews 6), `roles_seed_test.sql:145` fixture and expected lists.
3. Write `20261213120000_goals_area.sql` per design section 6. Rewrite with
   full-line anchors, exact-1 match counts, RAISE on a miss, skip when
   `'view:goals'` is in the body.
4. Run `npm run test:db`. All green.

### Task 2 — `sales_goals` table, trigger, RLS

1. Write `supabase/tests/sales_goals_test.sql` part A (RED): CHECKs (name,
   item list, NULL item, target range, percent max 100, period), guard
   trigger (`created_by = auth.uid()` on insert; `restaurant_id`,
   `created_by`, `created_at` unchanged on update; `updated_at` moves on
   every update, an archive too, so the version check of design 8.2 works;
   an UPDATE with a stale `updated_at` in WHERE changes 0 rows), RLS
   (owner and manager insert and update, chef select only, staff nothing,
   other restaurant nothing, no DELETE for anyone, anon nothing).
2. Write the table part of `20261213120100_sales_goals.sql`.
3. Run the test file. Green.

### Task 3 — `get_sales_goal_progress`

1. Add part B to `sales_goals_test.sql` (RED). Seed `unified_sales` with
   dates relative to the restaurant's today (helper function, like
   `supabase/tests/returning_guest_trends.test.sql:14-15`). Cases:
   units goal, percent goal, two items in one goal, POS scope, split child not
   counted, adjustment row not counted, `tip` row not counted, NULL
   `item_type` counted, all-NULL quantity gives 0, ISO week boundary (Sunday
   vs Monday), month boundary, `periods[0].is_current`, period count,
   `met` exact comparison, percent goal with no sales gives `met = false`,
   `days_elapsed` counts days before today, archived goal not returned,
   empty list returns `goals: []`, another restaurant raises `42501`,
   chef can read, each goal has `updated_at`, `p_periods` 0 and 13 raise `22023`, time zone `''` and
   `'Not/AZone'` fall back, anon has no EXECUTE.
2. Write `_sales_goal_local_today` and the RPC (design 7.1), set-based.
3. Run the test file. Green.

### Task 4 — `get_sales_goal_item_options`

1. Add part C (RED): chef raises `42501`, manager gets rows, 90-day window
   (day -89 in, day -90 out), filter of design 5.3, `pos_systems` list,
   order by units.
2. Write the RPC.
3. Run the test file. Green.

### Task 5 — index and speed check

1. Write the two index migrations (design 5.3).
2. Add a pgTAP check in `sales_goals_test.sql` that the index exists, is
   valid, and has the expected predicate.
3. Write `dev-tools/bench/sales-goals-explain.sql` (not run in CI). It seeds
   one restaurant with about 1,500 sale rows each day for 365 days, 3 POS
   values, and 3 monthly goals (one percent). It runs
   `EXPLAIN (ANALYZE, BUFFERS)` of the RPC body with 6 and 12 periods.
4. Run it locally. Record the time and the plan shape in `progress.md` for
   the PR body. If a target of design section 9 fails, change the SQL and
   repeat.

### Task 6 — types

1. Regenerate `src/integrations/supabase/types.ts` from the local database
   (`npx supabase@2.65.5 gen types typescript --local`). Keep only the diff
   for the new table and RPCs, if the regenerated file has unrelated drift.
2. `npm run typecheck`. Green.

## Frontend

### Task 7 — permissions wiring

1. Change tests first (RED): `tests/unit/areas.test.ts` (33 areas, `goals`
   after `sales`, capabilities), `tests/unit/routeAreas.test.ts` (`/goals`
   maps to `goals` at `view`), `tests/unit/usePermissions.test.ts` if it
   lists legacy capabilities.
2. Change `src/lib/permissions/types.ts`, `areas.ts`, `areaData.ts`,
   `definitions.ts` per design section 6.
3. `npm run test -- areas routeAreas usePermissions`. Green.

### Task 8 — helpers `src/lib/salesGoals.ts`

1. Write `tests/unit/salesGoals.test.ts` (RED): `posLabel` (known and
   unknown), `paceStatus` (met, on pace, behind with units, percent on/below
   target, no current period), `formatGoalHeadline` (units and percent),
   `formatSecondaryLine`, `validateGoalForm` (each rule), `mergeItemOptions`
   (groups by name across POS, adds saved items with no sales, keeps order),
   `filterItemOptions` (case-insensitive, max 100, `hasMore`),
   `periodLabel` (week range, month name), `restaurantToday(tz)`.
2. Write the helpers.
3. Run the test file. Green.

### Task 9 — hooks `src/hooks/useSalesGoals.ts`

1. Write `tests/unit/useSalesGoals.test.ts` (RED): query keys (with
   `today`), `enabled` false without capability or restaurant, RPC args,
   save sends explicit columns for insert and update (no `is_active`), the
   edit update filters on `id`, `is_active = true` and the loaded
   `updated_at`, zero rows throws `GoalConflictError`, save invalidates the
   progress prefix, archive sets `is_active = false`, removes the goal from
   the cache, and invalidates; errors reach the hook result.
2. Write the hooks.
3. Run the test file. Green.

### Task 10 — nav and route

1. Change `tests/unit/AppSidebar.nav.test.ts` (RED): `/goals` after
   `/pos-sales` in Main for owner, manager, chef, operations manager;
   not in the collaborator navs; in `getNavigationForAreas` only with a
   `goals` grant.
2. Add the nav item (`Goal` icon) and the lazy route with `Suspense`.
3. Add a placeholder `src/pages/Goals.tsx` so the route resolves.
4. Run the nav tests and `npm run typecheck`. Green.

### Task 11 — `GoalProgress` and `GoalCard`

1. Write `tests/unit/GoalCard.test.tsx` (RED): progressbar role with
   `aria-valuenow` clamped (0, 50, 100 for 120%), `aria-valuetext`, headline
   and second line for both goal types, pace text, history list with
   sr-only text, actions menu only with `canManage`, trigger `aria-label`.
2. Write both components.
3. Run the test file. Green.

### Task 12 — `GoalsIntro` and the page states

1. Write `tests/unit/GoalsPage.test.tsx` (RED) with mocked hooks: skeleton
   before permissions resolve, no-access state, loading, error with Retry
   calling `refetch`, intro with the button for a manager, intro text for a
   chef, grid of cards, "New goal" button only for `manage:goals`.
2. Write `GoalsIntro.tsx` and `Goals.tsx`.
3. Run the test file. Green.

### Task 13 — `GoalItemPicker`

1. Write `tests/unit/GoalItemPicker.test.tsx` (RED): search filters, max 100
   options with the "Type to find more" line, select adds a chip, check icon
   on a selected option, chip remove button, saved item with no sales shows
   with the note, loading, error with Retry, empty state with the link.
2. Write the component.
3. Run the test file. Green.

### Task 14 — `GoalFormDialog` and archive

1. Write `tests/unit/GoalFormDialog.test.tsx` (RED): create sends the right
   payload, edit pre-fills once and keeps the draft when the `goal` prop
   object changes, POS select hidden with one POS and shown for a scoped
   goal, stored POS kept, ToggleGroup ignores `''`, validation messages,
   `GoalConflictError` keeps the dialog open with the draft and shows the
   conflict message,
   Save disabled while pending, toasts on success and error.
2. Write the dialog. Wire the page: one dialog, one archive `AlertDialog`,
   focus back to the opener.
3. Run the test file. Green.

## End to end

### Task 15 — Playwright `tests/e2e/sales-goals.spec.ts`

1. Seed an owner and a restaurant with `unified_sales` rows (two items, two
   POS values) through the helpers in `tests/helpers/e2e-supabase`.
2. Flow: open `/goals`, see the intro, create a units goal for one item on
   all POS, see the progress numbers that match the seed, edit the target,
   see the change, archive, see the intro again.
3. Run the spec. Green.

## After the tasks

Phases 5-9 of the development workflow run as written in
`.claude/skills/development-workflow/SKILL.md`.
