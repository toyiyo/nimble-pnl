# Item sales goals — design

Date: 2026-12-13
Status: approved in chat (Phase 2), waiting for design review (Phase 2.5)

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

1. The canonical "units sold" filter on `unified_sales` is
   `adjustment_type IS NULL AND lower(COALESCE(item_type, 'sale')) = 'sale'
   AND parent_sale_id IS NULL`
   (`supabase/migrations/20261210120100_get_item_sales.sql:139-141`).
   `parent_sale_id IS NULL` keeps the base row of a split sale. The base row
   keeps the original name, quantity, and total (same file, lines 15-17).
2. `item_type` is nullable with `DEFAULT 'sale'`
   (`supabase/migrations/20251031005001_0b5d8830-49d6-4630-9d79-433f354340ab.sql:9`).
   This is why the filter uses `COALESCE`.
3. A voided Focus check has no sale rows in `unified_sales`. The sync deletes
   the check's rows and writes one `adjustment_type = 'void'` row
   (`supabase/migrations/20260719154500_focus_fee_classification.sql:143-191`).
4. A voided Toast item has no sale row. The sync deletes it
   (`supabase/migrations/20260529130000_unified_sales_sold_at.sql:86-94`), and
   the void offset row has `item_type = 'discount'` (same file, line 221).
   So facts 3 and 4 mean the filter in fact 1 does not count voids.
5. Focus writes one `unified_sales` row per priced item line, with
   `quantity = 1` and `item_type = 'sale'`
   (`supabase/migrations/20260719154500_focus_fee_classification.sql:287-304`).
   Priced modifier lines are in this set (no `parent_key` filter there).
6. `get_item_sales` reads Focus from `focus_order_items`, not from
   `unified_sales` (`supabase/migrations/20261210120100_get_item_sales.sql:83-115`
   and line 138). It does this for modifiers and POS logins. Goals do not
   need those, so goals read `unified_sales` for every POS. This gives one
   code path and the same numbers as the POS Sales page.
7. `sale_date` is the business date in restaurant local time. The
   `(restaurant_id, sale_date, created_at, id)` index exists
   (`supabase/migrations/20260720120001_bulk_deduction_keyset_batching.sql:159-160`).
   It finds the rows, but each row needs a heap read for `item_name`,
   `quantity`, and `pos_system`.
8. The covering-index pattern (INCLUDE columns, `CONCURRENTLY`, one statement
   in its own `-- supabase: no-transaction` file) is in
   `supabase/migrations/20260926120000_idx_unified_sales_restaurant_item_name_cover.sql:1-20`.
9. `pos_system` values: `'square' | 'toast' | 'clover' | 'resy' | 'shift4' |
   'revel' | 'focus' | 'manual' | 'manual_upload'` (`src/types/pos.ts:3`).
10. The restaurant time zone is `restaurants.timezone`
    (`supabase/migrations/20261128120100_schedule_change_logs_tracking.sql:59`).
11. PostgREST caps a response at 1,000 rows (`supabase/config.toml:9`). An RPC
    that returns one `jsonb` value is not capped
    (`supabase/migrations/20261210120100_get_item_sales.sql:4-6`).
12. `user_has_capability` is the latest definition in
    `supabase/migrations/20260806140000_legacy_role_sensitive_flags.sql:27`.
    The legacy CASE ends at line 158 (`ELSE FALSE`). The area VALUES map has
    `('view:pos_sales', 'sales', 'view')` at line 222.
13. A new area with a manage tier follows
    `supabase/migrations/20260804100000_reviews_area.sql:14-27`: an
    `area_catalog` row and builtin `role_areas` rows. The trigger
    `role_areas_block_builtin_mutation` blocks UPDATE and DELETE only, so an
    INSERT of builtin rows is allowed (same file, lines 21-23).
14. The newest area is `returning_guests`
    (`supabase/migrations/20261112180100_returning_guests_area.sql:10-12`),
    Main band, `sort_order` 6.
15. Frontend area wiring: `AreaKey` union (`src/lib/permissions/areas.ts:44`),
    `AREA_CAPABILITIES` (`src/lib/permissions/areas.ts:217-248`),
    `PAGE_AREA_ROWS` (`src/lib/permissions/areaData.ts:39-45`), legacy
    `ROLE_CAPABILITIES` (`src/lib/permissions/definitions.ts:23`), and route
    eligibility from `AREA_DEFINITIONS`
    (`src/lib/permissions/routeAreas.ts:48`).
16. Sidebar: `navigationGroups` Main group
    (`src/components/AppSidebar.nav.data.ts:56-66`). Role navs derive from it
    (`src/components/AppSidebar.nav.ts:146-259`).
17. A SQL function with `SET search_path` is not inlined, and the generic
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
  created_by    uuid NULL DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE SET NULL,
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
  The form offers only values that occur in the sales data.
- "Delete" in the UI sets `is_active = false`. This keeps the row for audit
  and keeps the RPC simple. Inactive goals do not show.
- An `updated_at` trigger uses the repo trigger function
  `public.update_updated_at_column()`
  (`supabase/migrations/20251115165031_3275bc7c-bc33-4b20-b42c-fd1a9c022d07.sql:348`
  is one definition; the plan task uses the live one).

### 5.2 RLS

- SELECT: `public.user_has_capability(restaurant_id, 'view:goals')`.
- INSERT, UPDATE: `public.user_has_capability(restaurant_id, 'manage:goals')`
  in `USING` and `WITH CHECK`.
- No DELETE policy. The UI archives.
- `REVOKE ALL ... FROM anon`.

### 5.3 Index for speed (separate migration file)

```sql
-- supabase: no-transaction
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_unified_sales_goal_units
  ON public.unified_sales (restaurant_id, sale_date)
  INCLUDE (pos_system, item_name, quantity, item_type)
  WHERE adjustment_type IS NULL AND parent_sale_id IS NULL;
```

The partial predicate matches the filter of fact 1, so the planner can use it.
`item_type` is in INCLUDE, because the `COALESCE` check cannot be part of the
predicate in a way the planner matches. The scan is index-only for all
visible pages.

## 6. Permissions — the `goals` area

Migration `..._goals_area.sql`:

1. `INSERT INTO area_catalog (area_key, ui_group, band, sort_order,
   max_level_collaborator) VALUES ('goals', 'Main', 'Main', 4, 'view')
   ON CONFLICT (area_key) DO NOTHING`. First renumber
   `sort_order >= 4 WHERE band = 'Main'` by +1 (pattern of fact 13). Sales has
   `sort_order` 3 in the Main band
   (`supabase/migrations/20260805120000_page_areas.sql:23`), so Goals comes
   right after Sales. Since 2026-08-05, `ui_group` equals the sidebar group
   (same file, lines 21-24).
2. Builtin grants (INSERT only):
   Owner `manage`, Manager `manage`, Operations Manager `manage`, Chef `view`.
   Employee, Kiosk, and the collaborator builtins get nothing.
3. Change `user_has_capability` with a dynamic rewrite
   (`pg_get_functiondef` → `replace` → `EXECUTE`), the technique in
   `memory/lessons.md:914`:
   - Legacy CASE: add
     `WHEN 'view:goals' THEN v_role IN ('owner','manager','operations_manager','chef')`
     and `WHEN 'manage:goals' THEN v_role IN ('owner','manager','operations_manager')`
     before `ELSE FALSE`.
   - VALUES map: add `('view:goals','goals','view')` and
     `('manage:goals','goals','manage')` after the `view:pos_sales` row.
   - RAISE if an anchor text is missing. Skip if `'view:goals'` is already in
     the body (idempotent).
   - Re-apply the grants of the function after `CREATE OR REPLACE`.

Frontend:

- `Capability` union: `'view:goals' | 'manage:goals'`.
- `AreaKey`: `'goals'`. `AREA_CAPABILITIES.goals = { view: ['view:goals'],
  manageAdds: ['manage:goals'] }`.
- `PAGE_AREA_ROWS`: `['goals', '/goals', true, 'view', 'Item sales targets and
  progress', 'create and edit goals']`, right after `sales`.
- `ROLE_CAPABILITIES` for the legacy roles: the same lists as the SQL CASE.
- Sidebar: `{ path: '/goals', label: 'Goals', icon: Target }` after POS Sales
  in the Main group. The collaborator Operations Manager nav keeps only
  `/pos-sales` in Main, so it does not show Goals (fact 16, line 173).
- Route `/goals` in `src/App.tsx`, lazy, inside `ProtectedRoute`.

## 7. RPCs

Both RPCs are `plpgsql`, `STABLE`, `SECURITY DEFINER`,
`SET search_path = public, pg_temp`, schema-qualified, and start with a
capability check that raises `42501` (fact 17). `REVOKE ALL FROM PUBLIC,
anon`; `GRANT EXECUTE TO authenticated`.

### 7.1 `get_sales_goal_progress(p_restaurant_id uuid, p_periods int DEFAULT 6) RETURNS jsonb`

Check: `view:goals`. `p_periods` must be 1 to 12.

Steps:

1. `v_today := (now() AT TIME ZONE COALESCE(r.timezone, 'America/Chicago'))::date`.
2. Read the active goals. If none, return `{ "today": ..., "goals": [] }`
   at once, with no `unified_sales` read.
3. For each goal, the period list: the current period plus `p_periods - 1`
   earlier periods. Week = ISO week, Monday start
   (`date_trunc('week', d)`). Month = calendar month.
4. `v_start` = the earliest period start over all goals. `v_end` = `v_today`.
5. One scan, grouped:
   ```sql
   SELECT sale_date, pos_system, item_name, SUM(COALESCE(quantity, 0)) AS units
   FROM public.unified_sales
   WHERE restaurant_id = p_restaurant_id
     AND sale_date BETWEEN v_start AND v_end
     AND adjustment_type IS NULL AND parent_sale_id IS NULL
     AND lower(COALESCE(item_type, 'sale')) = 'sale'
   GROUP BY 1, 2, 3
   ```
   If no goal is a percent goal, add `AND item_name = ANY(v_all_item_names)`.
   Then the scan reads only goal items.
6. Per goal and period:
   - `units` = SUM of rows with `item_name = ANY(goal.item_names)` and
     (`goal.pos_system IS NULL OR pos_system = goal.pos_system`).
   - `total_units` = SUM of all rows in the same POS scope (percent goals;
     also returned for unit goals so the UI can show the share).
   - `target_units` = `target_value` for a units goal;
     `ceil(total_units * target_value / 100)` for a percent goal.
   - `share_pct` = `units / NULLIF(total_units, 0) * 100`, rounded to 1 place.
   - `met` = `units >= target_units` when `target_units > 0`.
     For a percent goal with `total_units = 0`, `met` is false.
   - For the current period only: `days_elapsed`, `days_total`, and
     `expected_units` = `target_units * days_elapsed / days_total`
     (units goals only). The UI shows "On pace" or "Behind pace".
7. Every SUM uses `COALESCE(..., 0)` (lesson at `memory/lessons.md:1765`).

Output shape:

```json
{
  "today": "2026-12-13",
  "goals": [{
    "id": "...", "name": "Waffle bowls", "item_names": ["Waffle Bowl"],
    "pos_system": null, "target_type": "units", "target_value": 1000,
    "period": "month",
    "periods": [{
      "start": "2026-12-01", "end": "2026-12-31", "is_current": true,
      "units": 412, "total_units": 5120, "target_units": 1000,
      "share_pct": 8.0, "met": false,
      "days_elapsed": 13, "days_total": 31, "expected_units": 419.4
    }]
  }]
}
```

`periods[0]` is the current period. Earlier periods follow, newest first.

### 7.2 `get_sales_goal_item_options(p_restaurant_id uuid) RETURNS jsonb`

Check: `manage:goals`. It feeds the item picker in the form.

```sql
SELECT item_name, pos_system, SUM(COALESCE(quantity,0)) AS units
FROM public.unified_sales
WHERE restaurant_id = p_restaurant_id
  AND sale_date BETWEEN v_today - 89 AND v_today
  AND <units-sold filter>
GROUP BY item_name, pos_system
ORDER BY units DESC, item_name
LIMIT 2000
```

Returns `{ "items": [...], "pos_systems": [...] }`. `pos_systems` is the
distinct list from the same rows. The form groups the rows by `item_name` in
the client and shows the POS badges on each name.

## 8. Frontend

### 8.1 Files

| File | Purpose |
|---|---|
| `src/lib/salesGoals.ts` | Pure helpers: pace status, labels, format, form validation. |
| `src/hooks/useSalesGoals.ts` | `useSalesGoalProgress`, `useSalesGoalItemOptions`, `useSaveSalesGoal`, `useArchiveSalesGoal`. |
| `src/pages/Goals.tsx` | The page: header, states, list of goal cards, one dialog. |
| `src/components/goals/GoalsIntro.tsx` | First-use introduction (empty state). |
| `src/components/goals/GoalCard.tsx` | One goal: progress bar, numbers, pace, history bars. |
| `src/components/goals/GoalFormDialog.tsx` | Create and edit. |

### 8.2 Data hooks

- Progress key: `['sales-goal-progress', restaurantId, today]`. `today` is
  the restaurant-local date from the client, so the key changes at local
  midnight (lesson at `memory/lessons.md:1271`). `staleTime: 60_000`,
  `refetchOnWindowFocus: true`.
- Item options key: `['sales-goal-item-options', restaurantId]`, enabled only
  while the dialog is open. `staleTime: 60_000`.
- Save: an upsert on `sales_goals` with explicit columns. On success,
  invalidate `['sales-goal-progress', restaurantId]`.
- Archive: `update({ is_active: false })`, then the same invalidation.

### 8.3 Page states

1. Loading: skeleton cards.
2. Error: a message and a Retry button that calls `refetch`.
3. No goals: `GoalsIntro`. It explains the feature in 3 short points, shows a
   sample goal card ("Waffle bowls — 640 of 1,000 this month"), and has a
   "Create your first goal" button for users with `manage:goals`. A user
   with view only reads "Ask an owner or manager to set a goal."
4. Goals: a grid of `GoalCard`, current period first. A "New goal" button
   in the header for `manage:goals` users.

### 8.4 Goal card

- Title, a POS badge ("All POS" or the POS name), and a period badge.
- Big number: `412 / 1,000 units` or `8.0% / 15% of units`.
- One progress bar, `aria-valuenow` set.
- Second line shows the other form: a units goal shows "8.0% of all units";
  a percent goal shows "412 of 768 units needed". This meets the request to
  show both forms.
- Pace text for the current period: "On pace" or "Behind pace by 7 units".
  A met goal shows "Goal met".
- History: up to 5 small bars for earlier periods with a met or missed
  label. Each bar has an `aria-label`.
- Menu (manage users only): Edit, Archive. Archive asks for confirmation.

### 8.5 Form dialog

Fields, in order:

1. Name (input, required).
2. Items (searchable multi-select from item options, required, max 50).
   Each option shows its units in the last 90 days and its POS badges.
3. POS (select): "All POS" plus each value in `pos_systems`. Shown only
   when `pos_systems` has more than one value; else "All POS" is stored.
4. Goal type (two-option segmented control): "Number of units" or
   "Percent of all units".
5. Target (number input). Units: whole number >= 1. Percent: 0.1 to 100.
6. Period (segmented control): "Each week" or "Each month".

Single-dialog pattern: the page holds one dialog and an `editingGoal` state.
The dialog uses the CLAUDE.md dialog structure and `DialogDescription`.
Focus goes back to the opener on close (lesson at `memory/lessons.md:3656`).

### 8.6 Labels for POS values

A map in `src/lib/salesGoals.ts`: `focus` → "Focus", `shift4` → "Shift4",
`toast` → "Toast", `square` → "Square", `clover` → "Clover", `revel` →
"Revel", `resy` → "Resy", `manual` → "Manual", `manual_upload` → "Upload".
An unknown value shows as is.

## 9. Performance budget

- One RPC call for the whole page. No call per goal.
- No `unified_sales` read when the restaurant has no goals.
- The scan window is at most 12 periods. With the default of 6 periods it is
  about 6 weeks or about 6 months.
- Index-only scan on the new partial covering index.
- Target: under 150 ms for a busy tenant with monthly goals (about 180 days
  of rows). The plan includes an `EXPLAIN (ANALYZE, BUFFERS)` check on local
  seed data, and the PR body records the plan shape.

## 10. Tests

- pgTAP `supabase/tests/sales_goals_test.sql`: table CHECKs, RLS per role
  (owner, manager, chef read only, staff none, other restaurant none),
  progress math (units goal, percent goal, multi-item, POS scope, split
  child not counted, adjustment row not counted, NULL `item_type` counted,
  all-NULL quantity gives 0, week and month boundaries, empty goals list),
  item options (capability check, 90-day window).
- pgTAP: `user_has_capability` for `view:goals` and `manage:goals` on both
  paths (legacy role and `role_id`), and the area catalog row.
- Vitest: `tests/unit/salesGoals.test.ts` (helpers), hook tests
  `tests/unit/useSalesGoals.test.ts`, and updates to `areas.test.ts`,
  `AppSidebar.nav.test.ts`, `routeAreas.test.ts`.
- Playwright `tests/e2e/sales-goals.spec.ts`: an owner sees the intro,
  creates a goal from seeded sales, sees progress, edits it, archives it.

## 11. TLA+ check

The design has no concurrent writers, no cron, no cursor, no watermark, no
lock, and no multi-step state machine. It is a read RPC plus a simple CRUD
table. No `run-tla` trigger matches, so no model.

## 12. Out of scope

- Dollar-based goals and category-based percent goals.
- Notifications when a goal is met or missed.
- A dashboard widget and an MCP tool. Both can use the same RPC later.
- A restaurant-specific week start day. Weeks start on Monday.

## 13. Decided trade-offs

- Priced Focus modifier lines count as units in the total (fact 5). The POS
  Sales page counts them the same way, so the numbers match that page.
- Goals match exact item names. A POS rename makes a new name; the owner
  edits the goal to add it. The form shows the live names, so this is easy.
