# Design: stale salary, local-day labor, and tip auto-include (PR 1)

Date: 2026-12-06. Status: approved scope (Jose). STE-aligned.

Repro restaurant: Wetzel's - Cold Stone - Alamo Ranch, tz `America/Chicago`,
pay period 2026-11-23 to 2026-12-06. The production read (`get_labor_costs`,
2026-12-06) shows `salary.cost` 1200, `salary.employees` 0, Alejandra Perez
`total_cost_cents` 120000 with 0 hours, Austin Kahrs 14.62 h on 2026-12-03,
and 2.99 h on 2026-11-26 (store closed).

Note: no production SQL access was available in this session (the
`supabase-prod` MCP server is not connected). The cause of Bug 1 below comes
from code and from the MCP output. The data-fix SQL in the PR body starts
with SELECTs, so Jose sees the real rows before any write.

## Bug 1: hourly employee charged a stale salary

### Facts about the current code

- The MCP labor tools use the legacy engine
  `supabase/functions/_shared/laborCalculations.ts`
  (`ai-execute-tool/index.ts:2126`, `:2394`, `:231`).
- The legacy `resolveCompensationForDate` takes the newest history row on or
  before the day, with no check against the current
  `employees.compensation_type` (`_shared/laborCalculations.ts:189-215`).
  A salary row with no later hourly row therefore makes every day a salary
  day.
- The newer engine `_shared/labor/compensationCalculations.ts:100-118` has an
  `isStaleTail` guard from an earlier fix. Its regression test names this
  case: "Reproduces the Alejandra bug"
  (`tests/unit/compensation-edge-cases.test.ts:1284`). The fixture shape is
  hourly rows, then a newer `salary` row (60000 cents, `pay_period_type`
  null). The `pay_period_type` comes from the employee record, which still
  holds the old value. The web engine resolves this to hourly. The MCP tools
  still use the legacy engine, which has no guard. This is the root cause of
  Bug 1 in `get_labor_costs`.
- A second gap stays in the newer engine. When NO row of the current type
  exists, its fallback `?? history.find(h => h.effective_date <= dateStr)`
  (line 117) returns the stale row.
- The legacy engine charges salary for every employee
  (`_shared/laborCalculations.ts:607`). The bucket `employees` count uses the
  current type and `status = 'active'` (`:617`). The two sets differ, so
  `cost` 1200 and `employees` 0 can show together.
- The newer engine has the opposite gap. It only charges salary for employees
  whose CURRENT type is salary (`_shared/labor/laborCalculations.ts:621-624`).
  An employee who changed from salary to hourly mid-period loses the salaried
  days. `calculateHoursPerEmployee` charges salary for all employees
  (`:741`), so the two outputs can disagree.
- `distributeFixedCosts` spreads the period salary evenly over every day in
  the range (`_shared/labor/laborCalculations.ts:265-300`). A mid-period
  switch therefore puts salary on days after the switch.
- On a type change the web form sends `salary_amount: undefined`
  (`src/components/EmployeeDialog.tsx:712`). supabase-js drops undefined
  keys, so the old `salary_amount` stays on the row.

### Fix

1. `resolveCompensationForDate` (newer engine): history rows newer than the
   newest row of the current type are stale. Ignore them. If no row of the
   current type exists, all rows are stale for dates on or after the oldest
   row, and the current record governs. Dates before any history row use the
   current record (no change).
   Result: Alejandra resolves to `hourly` on every day of the period.
2. `calculateActualLaborCost` (newer engine): run salary and contractor for
   ALL employees. Each day gets that day's own allocation, from the snapshot
   for that day (new helper `fixedCostCentsForDay`). The bucket counts become
   "employees with cost > 0 in this bucket in this period". `cost` and
   `employees` then come from one set and cannot disagree.
3. New migration: a `BEFORE UPDATE OF compensation_type` trigger on
   `employees` sets `salary_amount`, `pay_period_type`, `allocate_daily` to
   NULL when the type changes away from `salary`, and the contractor amount
   and interval to NULL when it changes away from `contractor`. This applies
   to every writer (web, MCP, SQL). History rows keep their own amounts, so a
   future-dated change still resolves from history.
4. The web form sends explicit `null` for the amount fields of the types that
   are not selected.
5. One-off data fix for Alejandra: SQL in the PR body (not a migration).

## Bug 2: labor on the UTC day, not the restaurant day

### Facts about the current code

- The legacy engine buckets a work period by `formatDateLocal(startTime)`
  (`_shared/laborCalculations.ts:548`). That uses the host clock, which is
  UTC in the edge runtime. A 20:00 CST clock-in is 02:00 UTC the next day.
- `get_labor_costs` and `get_payroll_summary` build the window with
  `laborServerNow()` (`ai-execute-tool/index.ts:2127`, `:2395`), so the window
  is UTC days, not restaurant days.
- The newer engine already buckets by `toBusinessDay(period.startTime, tz)`
  (`_shared/labor/laborCalculations.ts:560`), the shared "business date of a
  timestamp" helper (`_shared/labor/restaurantClock.ts:165`). The web
  dashboard uses it through `loadPeriodLaborCost`
  (`_shared/labor/periodLaborCost.ts:166`).

### Fix

1. Move every MCP labor path to the newer engine with the restaurant tz:
   `get_labor_costs`, `get_payroll_summary`, `get_kpis` labor, and the
   `get_schedule_overview` projection. `timePunchShifts.ts` moves too.
2. Build each window with `restaurantDayBounds(startDay, endDay, tz)` for the
   fetch, and `dayTokens(startDay, endDay)` for the engine day list. This is
   the split `periodLaborCost.ts:10-17` documents.
3. Delete the legacy engine `_shared/laborCalculations.ts`, `laborServerNow`,
   and `laborWindowMismatchReason`. The labor window and the sales window are
   now the same restaurant days, so the mismatch guard has no job.
4. The rule: a work period belongs to the restaurant-local date of its
   clock-in. A close from 16:15 to 00:30 stays on the start day. This is the
   existing `toBusinessDay` rule.

Search result for other UTC day grouping in labor code: none outside the
legacy engine. `src/lib/laborPnlAnalytics.ts:376-392` does date math on
`YYYY-MM-DD` strings, which is safe.

## Feature: auto-include new employees in tip sharing

### Facts about the current code

- `employees.tip_eligible` exists, default `TRUE`
  (`supabase/migrations/20251205164747_add_non_hourly_compensation.sql:25`).
  The web form has no control for it.
- `filterTipEligible` keeps active, non-salary, `tip_eligible` employees
  (`src/utils/tipPooling.ts:677-684`).
- The participant list is a saved team list,
  `tip_pool_settings.enabled_employee_ids` (`src/pages/Tips.tsx:327-329`).
  It is edited in the settings dialog
  (`src/components/tips/TipPoolSettingsDialog.tsx:477`). A new hire is not in
  the saved list, so the split leaves them out with no notice.
- A split is per day (`tip_splits.split_date`). Approve and draft call
  `saveTipSplit` (`src/pages/Tips.tsx:546`, `:620`).
- An approved split can be reopened to draft (`src/hooks/useTipSplits.tsx:295`).
  Lock for payroll sets `archived` (`src/pages/Tips.tsx:233-237`).
- On resume, saved hours replace punch hours (`src/pages/Tips.tsx:537-538`),
  so a reopened split never picks up a missed employee.

### Design

1. Pure helper `resolveTipParticipants` in
   `supabase/functions/_shared/labor/tipParticipants.ts` (shim in
   `src/utils/`). Web and MCP use the same rule:
   - `eligible` = active, non-salary, `tip_eligible`.
   - `selected` = (saved list ∩ eligible) ∪ (eligible with hours > 0 that
     day and no exclusion).
   - `autoAdded` = selected, hours > 0, not in the saved list.
   - `newlyAdded` = autoAdded and not in the previous saved split for the
     restaurant. With no previous split, nobody is badged.
   - `missingWithHours` = eligible, hours > 0, share 0, no exclusion reason.
   - "Hours > 0" means at least `MIN_TIP_HOURS` (0.05 h, 3 minutes) in
     `tipParticipants.ts`. A shorter punch pair is a clock error, not a
     shift. The auto-include, the hours grid, the toggle, and the gap check
     all use `hasTipHours`, so the four use one threshold.
2. Daily entry screen: a participant checkbox on each hours row. A
   **"New - added automatically"** badge on `newlyAdded` rows. One banner:
   "2 people worked this period and were added to tips: Alfredo Dominguez,
   Susannah Norris. Review before saving."
3. Uncheck an eligible employee with hours: one dialog (single dialog
   pattern) asks for a reason. The reason is stored on the split in a new
   column `tip_splits.exclusions jsonb` (array of
   `{employee_id, reason, excluded_by, excluded_at}`).
4. Approve or save: if `missingWithHours` is not empty, show a blocking
   AlertDialog that lists them, with **Add them** and **Exclude anyway**.
   Exclude anyway needs one reason, stored for each person.
   The check runs only for the `full_pool` model. In the percentage
   contribution model, a share comes from the role rules, not from hours,
   so a person with hours and no share is not a gap.
5. Reopen: a draft or reopened split fills punch hours for eligible employees
   that have no saved item. The saved hours of saved items stay. An `archived`
   (locked) split cannot reopen. This is the existing rule.
6. Employee form: a "Shares in tips" switch. For a new employee it defaults to
   off when the position matches manager or owner, else on.
7. `get_tip_summary` returns `eligible_with_hours_not_in_pool`: one row per
   employee and day that has a split, where the employee is eligible, has
   hours on that restaurant-local day, has no share or a $0 share, and has no
   exclusion. Rows: `{employee_id, name, date, hours}`.
   It also checks only for `full_pool`. `tip_splits` does not store the
   pooling model, so the check uses the current `tip_pool_settings` model
   for every split in the range. After a model change, old splits use the
   new model. A per-split model needs a new column; this is a follow-up.
   If the check fails, the tool returns the tip data with
   `eligible_with_hours_not_in_pool: null` and an `_error` field.

## Decided trade-offs

- Stale history with no row of the current type: the current record governs
  from the oldest history row onward. If the employee really was salaried
  before an unrecorded switch, those past salaried days now read as the
  current type. The PR body has an INSERT template for the missing history
  row. Jose runs it for each such employee, with the real dates, after the
  read-only count. The template brings the past days back. The trigger and form fix stop new cases.
- `tip_eligible` defaults stay `TRUE` in the schema. A migration that flips
  existing managers would write production data on deploy. The PR body has
  that SQL for Jose instead. Corey Trussell ("Operations Manager", hourly,
  68 h) is a decision for Jose and is not in the default fix.
- The lock-for-payroll button does not run the missing-employee check across
  every day of the week. The check runs on each daily save, and
  `get_tip_summary` reports the whole period.
- `calculateScheduledLaborCost` (projection) keeps its current-type filter.
  It projects the future, where the current type is correct.

## TLA+ check

The `run-tla` triggers are concurrent writers, cron, retries, cursors,
watermarks, locks, idempotency, and multi-step state machines. This change
has none. The trigger is a single-row BEFORE UPDATE. The split save is the
existing one-row upsert plus items. No TLA+ model is needed.

## Tests

- Unit: stale history (salary row only, current hourly) gives 0 salary.
  Mid-period salary→hourly charges salary only on salaried days, hourly
  after. Bucket counts match costs.
- Unit: day bucketing at 17:59 and 18:01 CST, a close past midnight, and a
  punch on the DST change day (2026-03-08, 2026-11-01).
- Unit: Austin-shaped fixture gives 9.65 h on 12-02 and 11.62 h on 12-03;
  a 20:10-23:10 CST punch on 11-25 stays on 11-25.
- Unit: `resolveTipParticipants` cases; `get_tip_summary` missing list.
- pgTAP: the employees trigger; the `exclusions` column default and check.
- E2E: Tips daily entry shows the badge and banner for a new employee with
  punches; uncheck needs a reason; approve with a missing employee blocks.

## Changes after design review (Phase 2.5)

These changes replace the matching parts above. Where this section and an
earlier section disagree, this section is correct.

### Database

1. **Trigger scope.** History has no interval column
   (`20251216093000_add_employee_compensation_history.sql:11-14`), and the
   resolver reads `contractor_payment_interval` from the record. The trigger
   therefore clears ONLY `salary_amount`, `pay_period_type`, and
   `allocate_daily`, and only when `compensation_type` changes away from
   `salary` (`OLD.compensation_type IS DISTINCT FROM NEW.compensation_type`).
   Contractor, daily-rate, and hourly fields stay: the record is their only
   source, and no other type reads them. The function is `SECURITY INVOKER`
   with `SET search_path = public`.
2. **Exclusions in their own table.** Staff can read approved and archived
   `tip_splits` rows (`20260220000000_add_staff_tip_read_policies.sql:21-30`),
   so a jsonb column on `tip_splits` leaks reasons. New table
   `tip_split_exclusions (id, tip_split_id → tip_splits ON DELETE CASCADE,
   restaurant_id, employee_id, reason text NOT NULL CHECK (length(btrim(reason)) > 0),
   excluded_by uuid, created_at)`, unique on `(tip_split_id, employee_id)`.
   RLS: owner and manager only (the same rule as the `tip_splits` manager
   policies). A BEFORE INSERT trigger sets `excluded_by := auth.uid()` and
   `created_at := now()`, so a client cannot forge them. The rows are the
   audit record of who excluded whom and why.
3. **Archived splits stay locked.** `reopenSplit` updates any id with no
   status filter (`src/hooks/useTipSplits.tsx:301-308`); only the UI hides the
   button (`src/components/tips/RecentTipSplits.tsx:80`). Add
   `.eq('status', 'approved')` to `reopenSplit`, and a BEFORE UPDATE trigger
   on `tip_splits` that raises when `OLD.status = 'archived'` and
   `NEW.status <> 'archived'`. No code moves a split out of `archived`
   (only `src/pages/Tips.tsx:236` writes that status).
4. **The save is not atomic today.** `saveTipSplit` is a select, then an
   update or insert, then a delete and insert of items
   (`src/hooks/useTipSplits.tsx:121-200`). This PR adds one more step: replace
   the split's exclusions. Both the insert path and the update path write
   them. If that step fails, the split has no exclusions, so the
   missing-employee check flags the people again. The failure is safe for the
   employee. The design adds no concurrent writer, cron, retry, or cursor, so
   the `run-tla` triggers do not match.

### Engine and MCP

5. `calculateHoursPerEmployee` keeps `calculateSalaryForPeriod`
   (`_shared/labor/laborCalculations.ts:741`). That function already walks
   each day with the day snapshot (`compensationCalculations.ts:735-760`), so
   its total equals the per-day sum. A test checks the per-employee total of
   a mid-period switch (`tests/unit/laborFixedCostBuckets.test.ts`).
6. The legacy delete also changes these importers:
   `ai-execute-tool/index.ts:60` (type import), `:231`, `:2126`, `:2284`,
   `:2394`, `supabase/functions/_shared/timePunchShifts.ts:18`, and the tests
   `tests/unit/scheduleOverview.test.ts`, `tests/unit/timePunchShifts.test.ts`,
   `tests/unit/punchWindow.test.ts`.
7. The move keeps the `hasLaborAccess` gate (`ai-execute-tool/index.ts:225-229`)
   and keeps the employee read through `fetchLaborEmployees` (gated columns).
8. One fetch helper: `restaurantDayBounds` (`_shared/restaurantDate.ts:169`)
   for the instants, `dayTokens` (`_shared/labor/dateOnly.ts:79`) for the
   engine day list.

### Tips UI

9. **Rule, restated.** `newlyAdded` = included, hours > 0 on the split date,
   and not in the items of the previous split before that date. With no
   previous split, nobody is badged. When `enabled_employee_ids` is empty,
   every eligible person is selected today (`src/pages/Tips.tsx:370-372`);
   the badge rule does not depend on the saved list, so this case does not
   badge everyone.
10. **Separate state.** The per-split include state is new state
    (`splitExcluded: Record<employeeId, reason>`). The team list
    `selectedEmployees` autosaves (`src/pages/Tips.tsx:657-669`), so the
    per-row checkbox must not write it.
11. **Rows.** The hours grid maps `participants` only (`src/pages/Tips.tsx:768`).
    It maps every eligible employee with hours > 0 plus the team list, and
    shows an excluded row muted. The checkbox sits outside the name `<Label>`
    (`src/pages/Tips.tsx:776`) with `aria-label="Include {name} in tips"`.
12. **Cadence.** A split row has one `split_date` for every `split_cadence`
    (`20251217000001_create_tip_pooling_tables.sql:24`). The check uses the
    hours the page computes for the split date.
13. **Reason dialog.** One dialog for the page. A `<Textarea>` with a label in
    the 12px uppercase style. Save stays disabled until the reason has text.
    Cancel puts the checkbox back to checked.
14. **Blocking dialog.** `AlertDialog`, `max-h-[80vh]`, a scrolling name list.
    Initial focus on "Add them". Esc and Cancel stop the save. "Add them"
    includes the people and returns to entry, so the shares are calculated
    again; the old shares are not saved. "Exclude anyway" is the destructive
    button and stays disabled until the reason has text.
15. **Loading.** The badge waits for the previous-split query (staleTime
    30 s). On error, the banner shows without badges.
16. **Styles.** Banner: `Alert` with `bg-muted/30 border-border/40 text-[13px]`
    and `role="status"`. Badge: `text-[11px] px-1.5 py-0.5 rounded-md bg-muted`.
    Switch: `<Label htmlFor>` and `data-[state=checked]:bg-foreground`. The
    position match ignores case.
17. `tip_eligible` has no web control today: the only `src/` reader is
    `src/utils/tipPooling.ts:682`.

### Decided trade-offs (added)

- Two tabs that save the same split at the same time can lose an exclusion
  reason. The save deletes the stored rows and then inserts its own list,
  in two requests with no version check (TLC invariant `NoLostReason`).
  One RPC that saves the split, the items, and the exclusions, and rejects
  an old `updated_at`, is a follow-up. The same race exists today for
  `tip_split_items`.
- An archived split is locked for every role, also the service role. To
  unlock a split that a user locked by mistake, support adds a migration
  (or an admin runs SQL in one transaction) that disables
  `tip_splits_guard_archived`, changes the status, and enables the trigger
  again.

- The employee save and the history write stay two client calls
  (`EmployeeDialog.tsx:438-470`). A move to one RPC is out of scope. If the
  history write fails, the existing flow shows an error toast.
