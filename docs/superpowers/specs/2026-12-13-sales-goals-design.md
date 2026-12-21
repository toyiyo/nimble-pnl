# Item sales goals — design

Date: 2026-12-13
Status: approved in chat (Phase 2). Phase 2.5 review findings are folded in
(section 14).

## 1. Problem

An owner wants a target for a menu item. Example: "sell 1,000 waffle bowls
this month", or "waffle bowls are 15% of all units we sell each week". Today
the app shows what sold, but it has no target and no progress against one.

The restaurant can have more than one POS. A goal can count all POS systems
or one POS only.

The page must load fast and stay simple. A restaurant with no goals sees an
introduction to the feature.

## 2. Decisions from the user (chat, 2026-12-13)

| Question | Answer |
|---|---|
| Period | Repeats each week or each month. No end date. |
| Percent of what | Total units sold in the same period and the same POS scope. |
| Items per goal | One or more items. Their units add together. |
| POS scope | Per goal: "All POS" (default) or one POS. |
| Speed | Live query with a slim covering index. No rollup table, no cron. |
| Access | A new `goals` area. Owner, Manager, Operations Manager manage. Chef views. |

## 3. Facts about the current code (cited)

1. The "units sold" filter of `get_item_sales` on `unified_sales` is
   `adjustment_type IS NULL AND lower(COALESCE(item_type, 'sale')) = 'sale'
   AND parent_sale_id IS NULL`
   (`supabase/migrations/20261210120100_get_item_sales.sql:139-141`).
   `parent_sale_id IS NULL` keeps the base row of a split sale. The base row
   keeps the original name, quantity, and total (same file, lines 15-17).
2. `item_type` is nullable, with `DEFAULT 'sale'` and a CHECK that allows only
   lowercase values
   (`supabase/migrations/20251030142231_3f51b8cc-51ab-4cb0-97d2-86bafff06490.sql:9`).
   So `COALESCE(item_type, 'sale') = 'sale'` is enough. `lower()` is not
   necessary.
3. A voided Focus check has no sale rows in `unified_sales`. The sync deletes
   the check's rows and writes one `adjustment_type = 'void'` row
   (`supabase/migrations/20260719154500_focus_fee_classification.sql:143-191`).
4. A voided Toast item has no sale row. The sync deletes it
   (`supabase/migrations/20260529130000_unified_sales_sold_at.sql:86-94`), and
   the void offset row has `item_type = 'discount'` (same file, line 221).
   Facts 3 and 4 mean the filter of fact 1 does not count voids.
5. Focus writes one `unified_sales` row per priced item line, with
   `quantity = 1` and `item_type = 'sale'`
   (`supabase/migrations/20260719154500_focus_fee_classification.sql:287-304`).
   Priced modifier lines are in this set (no `parent_key` filter there).
6. `get_item_sales` reads Focus from `focus_order_items`, not from
   `unified_sales` (`supabase/migrations/20261210120100_get_item_sales.sql:83-115`
   and line 138). It does this for modifiers and POS logins. Goals do not
   need those, so goals read `unified_sales` for every POS. This gives one
   code path for all POS systems.
7. The POS Sales grouped view calls `get_unified_sales_grouped_by_item`. It
   filters only on `parent_sale_id IS NULL`
   (`supabase/migrations/20260720000000_unified_sales_grouped_by_item.sql:51-55`).
   It has no `adjustment_type` or `item_type` filter. So its unit counts can
   differ from goal counts (section 13).
8. `sale_date` is the business date in restaurant local time. The
   `(restaurant_id, sale_date, created_at, id)` index exists
   (`supabase/migrations/20260720120001_bulk_deduction_keyset_batching.sql:159-160`).
   It finds the rows, but each row needs a heap read for `item_name`,
   `quantity`, and `pos_system`.
9. The covering-index pattern (INCLUDE columns, `CONCURRENTLY`, one statement
   in its own `-- supabase: no-transaction` file, a validity check later) is
   in `supabase/migrations/20260926120000_idx_unified_sales_restaurant_item_name_cover.sql:1-20`
   and `supabase/migrations/20260926120100_assert_idx_unified_sales_item_name_cover_valid.sql`.
10. `pos_system` values: `'square' | 'toast' | 'clover' | 'resy' | 'shift4' |
    'revel' | 'focus' | 'manual' | 'manual_upload'` (`src/types/pos.ts:3`).
11. The restaurant time zone is `restaurants.timezone`. The safe read uses
    `NULLIF(v_tz, '')` and falls back on `invalid_parameter_value`
    (`supabase/migrations/20261128120100_schedule_change_logs_tracking.sql:59-66`).
12. PostgREST caps a response at 1,000 rows (`supabase/config.toml:9`). An RPC
    that returns one `jsonb` value is not capped
    (`supabase/migrations/20261210120100_get_item_sales.sql:4-6`).
13. `user_has_capability` is the latest definition in
    `supabase/migrations/20260806140000_legacy_role_sensitive_flags.sql:27`.
    The text `ELSE FALSE` occurs 3 times in that body: in comments at lines
    64 and 280, and in the CASE at line 158. The text `'view:pos_sales'`
    occurs 2 times: the CASE at line 128 and the VALUES map at line 222.
14. A new area with a manage tier follows
    `supabase/migrations/20260804100000_reviews_area.sql:14-27`: an
    `area_catalog` row and builtin `role_areas` rows. The trigger
    `role_areas_block_builtin_mutation` blocks UPDATE and DELETE only, so an
    INSERT of builtin rows is allowed (same file, lines 21-23).
15. Main band rows today: dashboard 1, integrations 2, sales 3
    (`supabase/migrations/20260805120000_page_areas.sql:22-23`), reviews 5
    (same file, line 24), returning_guests 6
    (`supabase/migrations/20261112180100_returning_guests_area.sql:10-12`).
    Slot 4 is empty: `ops_inbox` was deleted
    (`supabase/migrations/20260915120000_decommission_weekly_brief_ops_inbox.sql:213`).
16. Frontend area wiring: `AreaKey` union (`src/lib/permissions/areas.ts:39`),
    `AREA_CAPABILITIES` (`src/lib/permissions/areas.ts:208`),
    `PAGE_AREA_ROWS` (`src/lib/permissions/areaData.ts:39-45`), legacy
    `ROLE_CAPABILITIES` (`src/lib/permissions/definitions.ts:23`), and route
    eligibility from `AREA_DEFINITIONS`
    (`src/lib/permissions/routeAreas.ts:48`).
17. Sidebar: `navigationGroups` Main group
    (`src/components/AppSidebar.nav.data.ts:56-66`). Role navs derive from it
    (`src/components/AppSidebar.nav.ts:146-259`). Custom internal roles get the
    full `navigationGroups` (`src/components/AppSidebar.nav.ts:268-269`).
    `Target` is in use for Budget (`src/components/AppSidebar.nav.data.ts:91`).
18. Pages gate a manage button with `usePermissions().hasCapability`
    (`src/pages/Reviews.tsx:29-31`). `usePermissions` returns `isResolved`
    (`src/hooks/usePermissions.ts:92`).
19. Lazy pages each have their own `Suspense` boundary
    (`src/App.tsx:431-445`).
20. `src/components/ui/progress.tsx:9-13` does not pass `value` to
    `ProgressPrimitive.Root`, so Radix does not set `aria-valuenow`.
21. The only searchable select is the single-select Popover + Command in
    `src/components/SearchablePOSItemSelector.tsx:97-120`. It passes
    `modal={useInsideScrollLock()}` so that it works inside a dialog. It keeps
    a selected value that is not in the options.
22. A SQL function with `SET search_path` is not inlined, and the generic
    plan can run the `unified_sales` RLS subplan per row. The fix is
    `SECURITY DEFINER` plus an explicit `user_has_capability` check
    (lesson 2026-10-06, `memory/lessons.md:3686-3690`).

## 4. Approaches considered

| Approach | Fresh | Speed | Parts that can fail |
|---|---|---|---|
| A. Live RPC + partial covering index (chosen) | Same as POS Sales | Index-only scan, one call | None new |
| B. Daily rollup table + cron | Lags the cron | Fastest read | Cron, watermark, backfill |
| C. Client aggregation over `unified_sales` rows | Same | Slow, 1,000-row cap | Pagination |

The user chose A.

## 5. Data model

### 5.1 Table `public.sales_goals`

```sql
CREATE TABLE public.sales_goals (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  name          text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 80),
  item_names    text[] NOT NULL
                CHECK (cardinality(item_names) BETWEEN 1 AND 50
                       AND array_position(item_names, NULL) IS NULL),
  pos_system    text NULL,          -- NULL means all POS
  target_type   text NOT NULL CHECK (target_type IN ('units', 'percent')),
  target_value  numeric(12,2) NOT NULL
                CHECK (target_value > 0
                       AND (target_type <> 'percent' OR target_value <= 100)),
  period        text NOT NULL CHECK (period IN ('week', 'month')),
  is_active     boolean NOT NULL DEFAULT true,
  created_by    uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_sales_goals_restaurant ON public.sales_goals (restaurant_id)
  WHERE is_active;
```

- `item_names` holds exact `unified_sales.item_name` values. The user picks
  them from a list, so a typo cannot occur. One goal can hold the Toast name
  and the Focus name of the same item.
- `pos_system` has no CHECK list. A new POS must not need a migration here.
- "Archive" in the UI sets `is_active = false`. Archived goals do not show.
- Trigger `sales_goals_guard` (BEFORE INSERT OR UPDATE):
  - On INSERT: `NEW.created_by := auth.uid()`.
  - On UPDATE: `NEW.restaurant_id := OLD.restaurant_id`,
    `NEW.created_by := OLD.created_by`, `NEW.created_at := OLD.created_at`,
    `NEW.updated_at := now()`.
  - One exception: `created_by` can become NULL when the author is no
    longer in `auth.users`. The FK action `ON DELETE SET NULL` is an UPDATE.
    The trigger is SECURITY DEFINER so that it can read `auth.users`.
  This replaces the generic `update_updated_at_column()` trigger.

### 5.2 RLS

- SELECT `USING (public.user_has_capability(restaurant_id, 'view:goals'))`.
- INSERT `WITH CHECK (public.user_has_capability(restaurant_id, 'manage:goals'))`.
- UPDATE `USING (...'manage:goals')` and `WITH CHECK (...'manage:goals')`.
- No DELETE policy. The UI archives.
- `REVOKE ALL ON public.sales_goals FROM anon`.

### 5.3 Index for speed (separate migration files)

```sql
-- supabase: no-transaction
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_unified_sales_goal_units
  ON public.unified_sales (restaurant_id, sale_date)
  INCLUDE (pos_system, item_name, quantity)
  WHERE adjustment_type IS NULL
    AND parent_sale_id IS NULL
    AND COALESCE(item_type, 'sale') = 'sale';
```

- The query WHERE clause uses the same three conditions with the same text,
  so the planner proves the predicate.
- A second migration checks `pg_index.indisvalid` for this index and RAISEs
  with the fix steps if it is not valid (pattern of fact 9).
- The PR body records the index size from production with a read-only query.

## 6. Permissions — the `goals` area

Migration `..._goals_area.sql`:

1. Main band, before → after: dashboard 1, integrations 2, sales 3,
   **goals 4**, reviews 5 → 6, returning_guests 6 → 7. Steps, in one
   `DO` block that runs only when no `goals` row exists:
   `UPDATE area_catalog SET sort_order = sort_order + 1 WHERE band = 'Main'
   AND sort_order >= 4`, then `INSERT ... VALUES ('goals', 'Main', 'Main', 4,
   'view')`. (The renumber keeps a free slot 4 for later areas too.)
2. Builtin grants (INSERT only, `ON CONFLICT DO NOTHING`):
   Owner `manage`, Manager `manage`, Operations Manager `manage`, Chef `view`.
   Employee, Kiosk, and the collaborator builtins get nothing.
3. Change `user_has_capability` with a dynamic rewrite
   (`pg_get_functiondef` → `regexp_replace` → `EXECUTE`), the technique in
   `memory/lessons.md:914`:
   - Anchor 1 (legacy CASE): the full line
     `^(\s*)WHEN 'manage:reviews' THEN v_role IN \('owner', 'manager', 'operations_manager'\)$`
     (flag `n`). Add two WHEN lines after it:
     `WHEN 'view:goals' THEN v_role IN ('owner', 'manager', 'operations_manager', 'chef')`
     and `WHEN 'manage:goals' THEN v_role IN ('owner', 'manager', 'operations_manager')`.
   - Anchor 2 (VALUES map): the full line that starts with
     `('view:pos_sales',` and ends with `'sales', 'view'),` with any spaces
     between. Add `('view:goals', 'goals', 'view'),` and
     `('manage:goals', 'goals', 'manage'),` after it.
   - Count the matches of each anchor before the change. RAISE unless each
     count is exactly 1.
   - Skip the whole rewrite if the body already contains `'view:goals'`.
   - Do not change the grants. `CREATE OR REPLACE` keeps the ACL. A pgTAP
     test checks `has_function_privilege('authenticated', ...)`.

Frontend:

- `Capability` union: `'view:goals' | 'manage:goals'`.
- `AreaKey`: `'goals'`. `AREA_CAPABILITIES.goals = { view: ['view:goals'],
  manageAdds: ['manage:goals'] }`.
- `PAGE_AREA_ROWS`: `['goals', '/goals', true, 'view', 'Item sales targets and
  progress', 'create and edit goals']`, right after `sales`.
- `ROLE_CAPABILITIES` for the legacy roles: the same lists as the SQL CASE.
- Sidebar: `{ path: '/goals', label: 'Goals', icon: Goal }` (lucide `Goal`)
  after POS Sales in the Main group. The collaborator Operations Manager nav
  keeps only `/pos-sales` in Main
  (`src/components/AppSidebar.nav.ts:174`), so it does not show Goals.
- Route `/goals` in `src/App.tsx`, lazy, inside `ProtectedRoute`, with its own
  `Suspense` and a skeleton fallback (fact 19).
- No subscription gate. Goals is on every plan, like POS Sales. `/goals` does
  not go in `FEATURE_GATED_PATHS` (`src/components/AppSidebar.tsx:49`).

## 7. RPCs

Both RPCs are `plpgsql`, `STABLE`, `SECURITY DEFINER`,
`SET search_path = public, pg_temp`, schema-qualified, and start with a
capability check that raises `42501` (fact 22). `REVOKE ALL FROM PUBLIC,
anon`; `GRANT EXECUTE TO authenticated`.

Shared helper `public._sales_goal_local_today(p_restaurant_id uuid) RETURNS
date`: the time zone guard of fact 11 with a fallback to `'America/Chicago'`
(the column default), then `(now() AT TIME ZONE v_tz)::date`. EXECUTE only for
the two RPC owners (revoked from PUBLIC, anon, authenticated).

### 7.1 `get_sales_goal_progress(p_restaurant_id uuid, p_periods int DEFAULT 6) RETURNS jsonb`

Check: `view:goals`. `p_periods` must be 1 to 12, else `22023`.

Steps (one SQL statement after the checks, set-based, no per-goal loop).
Steps 3-8 must stay in ONE statement: the goal rows, the scan window, units,
and total_units all come from one snapshot (section 11). Do not put the
window or the goal list in a PL/pgSQL variable from an earlier statement:

1. `v_today := public._sales_goal_local_today(p_restaurant_id)`.
2. If the restaurant has no active goals, return
   `{ "today": v_today, "goals": [] }` with no `unified_sales` read.
3. `v_has_week`, `v_has_month` from the active goals. `v_start` = the earliest
   period start: `date_trunc('week', v_today::timestamp)::date - 7 *
   (p_periods - 1)` for weeks, and the month start `p_periods - 1` months back
   for months. `v_end = v_today`.
4. CTE `rows`: one scan, with the predicate text of section 5.3, grouped by
   `sale_date, pos_system, item_name`, `SUM(COALESCE(quantity, 0))`.
5. CTE `buckets`: each row maps to its week start
   (`date_trunc('week', sale_date::timestamp)::date`) when `v_has_week`, and
   to its month start when `v_has_month`. Group by
   `(period, period_start, pos_system, item_name)`.
6. CTE `totals`: `SUM(units)` by `(period, period_start, pos_system)`.
7. CTE `periods`: for each goal, `generate_series` over its period starts
   (current first). `period_end` = start + 6 days, or the month end.
8. Per goal and period:
   - `units` = SUM over `buckets` joined on `item_name = ANY(goal.item_names)`
     and (`goal.pos_system IS NULL OR pos_system = goal.pos_system`).
   - `total_units` = SUM over `totals` in the same POS scope. It is computed
     for every goal, so the UI can show the share of a units goal.
   - `target_units`: `target_value` for a units goal;
     `ceil(total_units * target_value / 100)` for a percent goal (display only).
   - `share_pct` = `round(units * 100 / NULLIF(total_units, 0), 1)`.
   - `met`: units goal `units >= target_value`; percent goal
     `total_units > 0 AND units * 100 >= total_units * target_value`.
   - Current period only: `days_elapsed = v_today - period_start` (days before
     today), `days_total`, and for units goals `expected_units =
     target_value * days_elapsed / days_total`.
9. Every SUM uses `COALESCE(..., 0)` (lesson at `memory/lessons.md:1765`).

Output shape:

```json
{
  "today": "2026-12-13",
  "goals": [{
    "id": "...", "updated_at": "2026-12-10T15:04:05.123456+00:00",
    "name": "Waffle bowls", "item_names": ["Waffle Bowl"],
    "pos_system": null, "target_type": "units", "target_value": 1000,
    "period": "month",
    "periods": [{
      "start": "2026-12-01", "end": "2026-12-31", "is_current": true,
      "units": 412, "total_units": 5120, "target_units": 1000,
      "share_pct": 8.0, "met": false,
      "days_elapsed": 12, "days_total": 31, "expected_units": 387.1
    }]
  }]
}
```

`periods[0]` is the current period. Earlier periods follow, newest first.
Goals sort by `created_at`.

### 7.2 `get_sales_goal_item_options(p_restaurant_id uuid) RETURNS jsonb`

Check: `manage:goals`.

```sql
SELECT item_name, pos_system, SUM(COALESCE(quantity, 0)) AS units
FROM public.unified_sales
WHERE restaurant_id = p_restaurant_id
  AND sale_date BETWEEN v_today - 89 AND v_today
  AND <predicate of section 5.3>
GROUP BY item_name, pos_system
ORDER BY units DESC, item_name
LIMIT 2000
```

Returns `{ "items": [...], "pos_systems": [...] }`. `pos_systems` is the
distinct list from the same rows.

## 8. Frontend

### 8.1 Files

| File | Purpose |
|---|---|
| `src/lib/salesGoals.ts` | Pure helpers: pace status, labels, POS names, number format, form validation, option merge. |
| `src/hooks/useSalesGoals.ts` | `useSalesGoalProgress`, `useSalesGoalItemOptions`, `useSaveSalesGoal`, `useArchiveSalesGoal`. |
| `src/pages/Goals.tsx` | The page: header, states, goal cards, one form dialog, one archive dialog. |
| `src/components/goals/GoalsIntro.tsx` | First-use introduction (empty state). |
| `src/components/goals/GoalCard.tsx` | One goal: progress, numbers, pace, history. |
| `src/components/goals/GoalProgress.tsx` | Accessible progress bar (section 8.4). |
| `src/components/goals/GoalFormDialog.tsx` | Create and edit. |
| `src/components/goals/GoalItemPicker.tsx` | Searchable multi-select of items. |

### 8.2 Data hooks

- Progress key: `['sales-goal-progress', restaurantId, today]`. `today` is
  the restaurant-local date, so the key changes at local midnight (lesson at
  `memory/lessons.md:1271`). `staleTime: 60_000`, `refetchOnWindowFocus:
  true`. `enabled` only when `restaurantId` is set and the user has
  `view:goals`.
- Item options key: `['sales-goal-item-options', restaurantId]`, enabled only
  while the dialog is open and the user has `manage:goals`.
  `staleTime: 60_000`.
- Save, create: `insert` with explicit columns (no `is_active`, no
  `created_by`).
- Save, edit: one `update` with explicit columns (no `is_active`) and three
  guards in the WHERE clause (section 11):
  `.eq('id', id).eq('is_active', true).eq('updated_at', loadedUpdatedAt)`,
  then `.select('id')`. `loadedUpdatedAt` is the `updated_at` string that the
  dialog loaded when it opened. The progress RPC returns `updated_at` for each
  goal for this reason.
  - Zero rows back: the hook throws `GoalConflictError`. The dialog stays
    open with the draft and shows "Someone changed or archived this goal.
    Close and open it again to see the latest version." It does not write.
- On success, invalidate `['sales-goal-progress', restaurantId]`.
- Archive: `update({ is_active: false })`. On success, remove the goal from
  the cached progress data at once, then invalidate.

### 8.3 Page states

1. Permissions not resolved (`!isResolved`): skeleton.
2. No `view:goals`: a "You do not have access to goals" state. No query runs.
3. Loading: skeleton cards.
4. Error: a message and a Retry button that calls `refetch`.
5. No goals: `GoalsIntro`. It explains the feature in 3 short points, shows a
   sample goal card with an "Example" label ("Waffle bowls — 640 of 1,000
   this month"), and has a "Create your first goal" button for users with
   `manage:goals`. A view-only user reads "Ask someone who manages goals to
   set one."
6. Goals: a grid of `GoalCard` (one column at 390px, two at `md`). A "New
   goal" button in the header for `manage:goals` users.

### 8.4 Goal card

- Title, a POS badge ("All POS" or the POS name), and a period badge
  ("Weekly" or "Monthly").
- Big number: `412 / 1,000 units`, or `8.0% / 15% of units`.
- `GoalProgress`: Radix Progress Root with `value` clamped to 0–100,
  `aria-label` = goal name, `aria-valuetext` = "412 of 1,000 units".
  It does not change the shared `progress.tsx`.
- Second line shows the other form: a units goal shows "8.0% of all units";
  a percent goal shows "412 of 768 units needed".
- Pace text for the current period: "On pace", "Behind pace by 7 units", or
  "Goal met". Percent goals show "On target" or "Below target".
- History: `<ul aria-label="Earlier periods">` with up to 5 `<li>` bars. Each
  `<li>` has sr-only text like "November 2026: 980 of 1,000, missed", and a
  met or missed icon, so color is not the only signal.
- Actions menu (manage users only): Edit, Archive. The trigger has
  `aria-label="Actions for {name}"`.

### 8.5 Form dialog

Fields, in order:

1. Name (input, required, max 80).
2. Items (`GoalItemPicker`, required, max 50).
3. POS (select): "All POS" plus each value in `pos_systems`. It shows when
   `pos_systems` has more than one value, or when the edited goal has a
   `pos_system`. When it does not show, the form keeps the stored value.
4. Goal type (`ToggleGroup type="single"`, `aria-label="Goal type"`):
   "Number of units" or "Percent of all units". An empty value (`''`) is
   ignored. A change of type clears the target error and revalidates.
5. Target (number input). Units: whole number >= 1. Percent: 0.1 to 100.
6. Period (`ToggleGroup`, `aria-label="Period"`): "Each week" or "Each month".

Rules:

- Single-dialog pattern: the page holds one dialog and an `editingGoal`
  state. Form values are set one time each time the dialog opens, keyed by
  the goal `id` (or `'new'`). A background refetch does not reset the draft.
- Layout: `DialogContent` is a flex column with `max-h-[90vh]`. The header and
  the footer stay fixed. Only the body scrolls. Cancel and Save are always
  visible at 390px.
- Validation messages show under each field after the first submit.
- Save is disabled while the request runs. A toast shows on success and on
  error.
- Focus goes back to the opener on close (lesson at `memory/lessons.md:3656`).
- The dialog uses the CLAUDE.md dialog structure and `DialogDescription`.

### 8.6 Item picker

- Popover + Command, like fact 21, with `modal={useInsideScrollLock()}` and
  `shouldFilter={false}`. The filter runs in the client (case-insensitive
  substring).
- The list shows at most 100 matches. A line under the list says "Type to
  find more" when more match.
- Each option: item name, units in the last 90 days, POS badges, and a check
  icon when selected. The same name on two POS systems is one option.
- Selected items show as chips under the trigger. Each chip has a remove
  button with `aria-label="Remove {item}"`.
- A saved item that is not in the options still shows as a chip, with the
  note "No sales in 90 days".
- Loading: skeleton rows. Error: a message and Retry. No items: "No sales in
  the last 90 days" and a link to `/integrations`.

### 8.7 Archive

- One `AlertDialog` at page level, with the goal name in the text.
- Focus goes back to the actions trigger on close.

### 8.8 Labels for POS values

A map in `src/lib/salesGoals.ts`: `focus` → "Focus", `shift4` → "Shift4",
`toast` → "Toast", `square` → "Square", `clover` → "Clover", `revel` →
"Revel", `resy` → "Resy", `manual` → "Manual", `manual_upload` → "Upload".
An unknown value shows as is.

## 9. Performance budget

- One RPC call for the whole page. No call per goal.
- No `unified_sales` read when the restaurant has no goals.
- Set-based SQL. Bucket and total work happens in one statement.
- Index-only scan on the new partial covering index.
- Targets on local seed data that matches a busy tenant (about 1,500 sale rows
  each day): under 150 ms with 6 monthly periods, under 300 ms with 12 monthly
  periods. The plan has an `EXPLAIN (ANALYZE, BUFFERS)` step, and the PR body
  records the plan shape.

## 10. Tests

New:

- pgTAP `supabase/tests/sales_goals_test.sql`:
  - Table CHECKs, the guard trigger (`created_by`, immutable
    `restaurant_id`).
  - RLS per role: owner and manager write, chef reads only, staff none, other
    restaurant none, anon none.
  - Progress math: units goal, percent goal, multi-item, POS scope, split
    child not counted, adjustment row not counted, NULL `item_type` counted,
    `tip` row not counted, all-NULL quantity gives 0, week and month
    boundaries, a percent goal with `total_units = 0` gives `met = false`.
  - Empty goals list returns `goals: []`.
  - RPC for another restaurant raises `42501`. `p_periods` 0 and 13 raise
    `22023`. The time zone fallback works for `''` and an invalid zone.
  - Item options: capability check, 90-day window.
  - anon has no EXECUTE on both RPCs.
- pgTAP: `user_has_capability` for `view:goals` and `manage:goals` on both
  paths (legacy role and `role_id`); `has_function_privilege` for
  `authenticated` still true; the area catalog row and builtin grants.
- Vitest: `tests/unit/salesGoals.test.ts` (helpers),
  `tests/unit/useSalesGoals.test.ts` (hooks).
- Playwright `tests/e2e/sales-goals.spec.ts`: an owner sees the intro,
  creates a goal from seeded sales, sees progress, edits it, archives it.

Existing tests to change:

- `supabase/tests/roles_schema_test.sql:391-393` (32 → 33 areas).
- `supabase/tests/page_areas_catalog_test.sql:4` (32 → 33).
- `supabase/tests/reviews_area_catalog_test.sql:28-30` (reviews
  `sort_order` 5 → 6).
- `supabase/tests/roles_seed_test.sql:145` fixture and expected lists: add
  the `goals` rows.
- `tests/unit/areas.test.ts:111` (32 → 33) and the area order checks.
- `tests/unit/AppSidebar.nav.test.ts` and `tests/unit/routeAreas.test.ts`
  where they list Main paths.

## 11. TLA+ check

The user asked for a TLA+ check of the plan. The model covers the parts with
more than one actor: two managers who edit and archive the same goal, a POS
sync that commits `unified_sales` rows, and the progress read. Period math and
progress math have one actor, so pgTAP tests cover them (section 10).

- Spec: `specs/tla/sales-goals/SalesGoals.tla`.
- Invariants:
  - `NoLostUpdate`: a save never writes over a version its dialog did not
    load.
  - `NoEditOfArchived`: a save never changes an archived goal.
  - `ReadConsistent`: in one read result, `units <= total_units`, and a
    month goal never gets a week-sized scan window.
- Guards in the design (each is a flag in the model):
  - `VersionCheck`: the edit UPDATE has `updated_at = <loaded value>`
    (section 8.2). The guard trigger moves `updated_at` on every UPDATE, an
    archive too (section 5.1).
  - `ActiveFilter`: the edit UPDATE has `is_active = true` (section 8.2).
  - `SingleStatement`: steps 3-8 of the read are one statement (section 7.1).

Result of `.claude/skills/run-tla/tlc.sh all specs/tla/sales-goals`:

```text
OK    SalesGoals: pass (expected pass; 2777 distinct states found)
OK    SalesGoals_NoSaveGuards: violation (expected violation; 73 distinct states found)
OK    SalesGoals_NoVersionCheck: violation (expected violation; 201 distinct states found)
OK    SalesGoals_SplitRead: violation (expected violation; 1388 distinct states found)
---- 4/4 configs matched their EXPECT
```

What the check changed: the first version of this design had a plain
`update` with explicit columns (no version check). That is the
`SalesGoals_NoVersionCheck` config. TLC found a lost update: managers A and B
open the same goal, A saves, then B saves and writes over A's change with no
warning. Section 8.2 now has the version check and the active filter.

## 12. Out of scope

- Dollar-based goals and category-based percent goals.
- Notifications when a goal is met or missed.
- A dashboard widget and an MCP tool. Both can use the same RPC later.
- A restaurant-specific week start day. Weeks start on Monday (ISO).

## 13. Decided trade-offs

- Goal counts use only sale rows (fact 1). The POS Sales grouped view counts
  every parent row (fact 7). For an item name that only sale rows carry, the
  two numbers agree. Tips, tax, and discount rows never match a menu item
  name in practice, so the difference shows only in `total_units` of a
  percent goal, where goals give the more correct number.
- Priced Focus modifier lines count as units in the total (fact 5).
- Goals match exact item names. A POS rename makes a new name. The owner edits
  the goal to add it. The picker shows live names, so this is easy.

## 14. Phase 2.5 review — folded findings

Supabase reviewer:

| Finding | Severity | Result |
|---|---|---|
| Fact 2 citation false | critical | Fixed (new file, CHECK note). |
| "Same numbers as POS Sales" uncited | critical | Claim deleted; fact 7 and section 13 state the difference. |
| `ELSE FALSE` / `view:pos_sales` anchors not unique | major | Full-line anchors, exact-1 count, RAISE (section 6). |
| Item filter makes `total_units` wrong for units goals | major | Filter deleted; totals for every goal (7.1). |
| Pinned pgTAP counts | major | Listed in section 10. |
| Main band before/after; conditional renumber | major | Section 6 step 1. |
| Percent path scan cost at 12 months | major | Set-based buckets, 12-month benchmark (7.1, 9). |
| Time zone can raise | major | Shared guard helper (section 7). |
| COALESCE can be in the predicate | minor | Fixed (5.3). |
| INVALID index on failed build | minor | Validity check migration (5.3). |
| INSERT policy with USING | minor | Fixed (5.2). |
| `created_by` spoof | minor | Guard trigger (5.1). |
| Do not re-apply grants | minor | Fixed, plus a privilege test. |
| `date_trunc` on date | minor | `::timestamp` cast (7.1). |
| `met` with fractional quantity | minor | Exact comparison (7.1). |
| Pace counts today as elapsed | minor | Days before today (7.1). |
| More pgTAP cases | minor | Added (section 10). |

Frontend reviewer:

| Finding | Severity | Result |
|---|---|---|
| POS Sales match claim false | critical | Deleted (see above). |
| `progress.tsx` does not set `aria-valuenow` | critical | `GoalProgress` wrapper (8.4). |
| Edit can drop the POS scope | major | Select shows for a scoped goal (8.5). |
| Saved item not in options disappears | major | Chip with note (8.6). |
| No multi-select primitive | major | `GoalItemPicker` spec (8.6). |
| History bar labels have no effect | major | List with sr-only text and icons (8.4). |
| Lazy route needs `Suspense` | major | Section 6. |
| No-access state | major | Section 8.3 states 1-2. |
| Save button out of view on a phone | major | Dialog layout (8.5). |
| Item options states | major | Section 8.6. |
| Form rules and draft safety | major | Section 8.5 rules. |
| Citation lines in `areas.ts` | minor | Fixed (fact 16). |
| `Target` icon in use | minor | `Goal` icon. |
| Tests that pin 32 areas | minor | Section 10. |
| ToggleGroup can clear | minor | Section 8.5. |
| Archive dialog, trigger label, focus | minor | Sections 8.4, 8.7. |
| Intro text | minor | Section 8.3. |
| Subscription gate | minor | No gate (section 6). |
