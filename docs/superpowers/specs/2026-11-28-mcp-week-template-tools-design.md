# Week template apply: follow-up to PR #908 (design, revision 4)

Date: 2026-12-14. Branch: `claude/zen-ramanujan-yv5jhi`.
Revision 1 (2026-11-28) planned the tools from zero. PR #908 shipped them on
2026-12-08. Revision 2 closes only the gaps that #908 left. Revision 3
(2026-12-17) folds in the Supabase and frontend design reviews. It adds
protected shifts, the cancelled-shift rule, the executor signature, the
apply record DDL, the payload checks, and the dialog states.

## 1. What #908 shipped (cited)

- Four MCP tools in `supabase/functions/_shared/mcpWeekTemplateTools.ts`:
  `list_week_templates`, `get_week_template` (`:380`),
  `update_week_template` (`:395`), `apply_week_template`.
- The apply preview reads the shifts near the week (`:460`), hashes them
  (`:472`), and plans in TypeScript with `planApply` (`:490`). The confirm
  calls `mcp_apply_week_template` (`:624`).
- `mcp_apply_week_template`
  (`supabase/migrations/20261208190000_mcp_apply_week_template_overlap_read.sql`)
  takes a lock for each restaurant (`:67`) and the employee activity locks
  (`:73`). It locks the read range `FOR UPDATE` (`:100`), compares the
  (id, updated_at) set with the preview (`:115`), checks the template
  `updated_at` (`:88`), and compares the insert count with the preview
  (`:196`).
- The Week Templates tab still calls `apply_schedule_plan_template`
  (`src/hooks/useSchedulePlanTemplates.ts:146`). That function takes no lock
  and checks no expected state
  (`supabase/migrations/20261006120000_editable_week_templates.sql:250`).

## 2. Gaps

| # | Gap | Evidence |
|---|---|---|
| G1 | Five copies of the apply rules. | Time math: `src/lib/schedulePlanTemplates.ts:111` and `mcpWeekTemplateTools.ts:124`. Plan: `planApply` (`:490`). SQL: `apply_schedule_plan_template` and `mcp_apply_week_template`. |
| G2 | `replace` is not idempotent. It deletes every unlocked shift and inserts every entry again. | `mcpWeekTemplateTools.ts:500`. TLA+ `OldReplace` breaks `Idempotent`. |
| G3 | The preview shows creates and deletes only. No "changed" list. | `planApply` returns `create`, `deleted`, `skipped`, `keptLocked`. |
| G4 | No flags for lost manual edits: time-off covers, edits after the last apply, deleted days. Holiday hours are not tracked. | No apply record exists. No holiday table exists. |
| G5 | No notify list on a published week. | The preview has no recipients. |
| G6 | No time-off option. | `planApply` skips inactive employees and, in merge mode, overlaps (`mcpWeekTemplateTools.ts:507`). It has no time-off rule. |
| G7 | The mode name is `merge`, not `fill_gaps`. | `readMode` (`:516`). |
| G8 | `get_week_template` gives a flat list with no hours per employee or per day. | `getWeekTemplate` (`:380`). |
| G9 | No TLA+ spec for the week apply. | `specs/tla/` has no such spec. |

## 3. Design: one planner, one executor

The simplest design that closes all gaps has two parts.

1. **Planner** (`supabase/functions/_shared/weekTemplatePlan.ts`, new). It
   has two exports.
   - `planWeek(input)`: pure, no I/O. It returns the dry run.
   - `loadWeekPlanInput(client: LaborQueryClient, ...)`: reads the week.
     It uses only `labor/loaderQuery.ts` and `labor/fetchAllRows.ts`.

   The file has no `Deno.`, `npm:`, `jsr:` or URL imports. It never imports
   `mcp*.ts` or `tools-registry.ts` (a unit test checks the import list),
   so the app bundle does not grow. The app imports it with the same
   pattern as `src/lib/restaurantClock.ts:3`. The MCP imports it directly.
   It replaces the time math of `src/lib/schedulePlanTemplates.ts:111` and
   `mcpWeekTemplateTools.ts:124`, and `planApply`.
2. **Executor** (`apply_week_template_plan`, new SQL, `SECURITY INVOKER`).
   It has **no plan logic**. It checks that the state did not change, then
   runs the dry-run operations exactly as listed.

The confirm cannot compute a different plan from the dry run, because no
second plan exists. This is the main simplification over revision 1 and
over #908.

### 3.1 Planner rules

- Slot = (employee, local day). Instants come from the restaurant `tz`
  through the shared `parseWallClock`
  (`supabase/functions/_shared/labor/restaurantClock.ts:355-380`). It
  resolves a DST gap or repeat like Postgres `AT TIME ZONE`.
- **Live shift**: a shift with `status <> 'cancelled'`. The planner pairs
  only live shifts. A cancelled shift stays untouched in both modes, and
  it does not fill a slot or count as an overlap. TLA+ `PairsCancelled`
  shows the fault of the #908 rule: an equal cancelled shift leaves the
  slot empty.
- **Pinned shift**: a live shift that is `locked`, or that has a time
  punch or an active trade (`shift_trades.status IN ('open',
  'pending_approval')`). The planner never deletes or changes a pinned
  shift. A delete would cascade the trade
  (`20260104120000_create_shift_trades.sql:10`) and unlink the punch
  (`create_time_tracking_tables.sql:10`).
- **Equal**: the tuple (start_time, end_time, position, break_duration,
  notes) has no difference with `IS DISTINCT FROM` semantics. So `null`
  and `''` are different, and `null` and `0` are different. This is the
  tuple of the `log_shift_changes` trigger
  (`20261128120200_log_shift_change_published.sql:70-76`), without the
  employee (fixed by the slot) and the status (live only). So the planner
  lists a change exactly when the trigger logs one.
- `replace`, per slot: an equal live shift stays (no operation). An
  unequal unpinned shift is **changed in place** (same id). Extra unpinned
  shifts are deleted. An entry that meets a pinned shift is skipped
  (`locked`, `has_punch` or `in_trade`). An empty slot gets an insert.
- `fill_gaps`: insert only when the employee has no overlapping live shift
  (#908 merge rule, `mcpWeekTemplateTools.ts:507`). No change, no delete.
  The MCP accepts `merge` as an alias.
- Skips: `employee_inactive`, `locked`, `has_punch`, `in_trade`,
  `overlaps_existing_shift`, `time_off` (with `time_off: "skip"`),
  `dst_no_length`.
- `time_off: "trade"`: the insert goes in with `post_for_trade: true`.
- Flags, on the shifts that the apply deletes or changes:
  - `edited_after_apply` (revision 4): the last apply record has no
    entry for the shift id, or the entry tuple (start_time, end_time,
    break_duration, position, notes) is different from the shift now
    (`IS DISTINCT FROM` semantics). The flag does not use `updated_at`.
    A publish, an unpublish, a lock change or a status write changes
    `updated_at` but is not a lost hand edit.
  - `time_off_cover`: the shift is on a day where a template employee has
    approved time off.
  - `deleted_day`, on an insert: the last apply wrote this slot, and the
    slot is empty now.
  - "Last apply" is the latest `schedule_template_applications` row for
    (restaurant, week_start), whatever the template.
  - With no earlier apply, `last_apply` is `null` and the first and third
    flags cannot fire.
- `holiday_hours: "not_tracked"`. A separate session adds the exceptions.
- `notify[]`: the employees whose **published** shift the apply deletes or
  changes. Inserts are drafts and notify nobody.
- `expected`: the (id, updated_at) set of the read range, the
  (id, updated_at) set of approved time off in the week, and each template
  employee with its `is_active` value. So a deactivation or a
  reactivation after the dry run gives `PT409`. All `updated_at` values
  stay raw strings from the server. A JS `Date` drops microseconds, and
  the compare then always fails.

### 3.2 Executor (`apply_week_template_plan`)

Signature:

```sql
apply_week_template_plan(
  p_restaurant_id uuid,
  p_template_id   uuid,
  p_week_start    date,      -- local Monday
  p_mode          text,      -- 'replace' | 'fill_gaps'
  p_operations    jsonb,     -- {delete: [id], change: [...], insert: [...]}
  p_expected      jsonb      -- {shifts, time_off, employees}
) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY INVOKER
SET search_path = public, pg_temp
SET lock_timeout = '5s'
```

The two `SET` lines are function clauses, as in #908
(`20261208190000_mcp_apply_week_template_overlap_read.sql:35`). A plain
`SET` in the body stays on a pooled session. Grants: `REVOKE EXECUTE ...
FROM PUBLIC, anon` and `GRANT EXECUTE ... TO authenticated`, as in
`20261006120000_editable_week_templates.sql:360-365`.

Week bounds: the function reads `restaurants.timezone` and uses the
half-open interval `[start, end)`, with
`start = p_week_start::timestamp AT TIME ZONE tz` and
`end = (p_week_start + 7)::timestamp AT TIME ZONE tz`. A shift is "in the
week" when `start <= start_time < end`. The read range is the #908 overlap
range: the week ± 1 day, with `end_time >= start - 1 day` and
`start_time <= end + 1 day`. Revision 4 adds a lower bound:
`start_time >= start - 2 days` (the read start minus 24 hours). So the
`(restaurant_id, start_time)` index bounds the scan. The planner loader
and the executor use the same three predicates, so `expected` and the
post-check read the same rows. A shift longer than 24 hours that starts
before the bound is not seen (see §7). Time off is in the week when
`start_date <= p_week_start + 6 AND end_date >= p_week_start`.

Steps:

1. Check `edit:scheduling` (else `42501`).
2. Take the restaurant advisory lock. Then take the employee activity
   locks for the sorted union of the insert employees and the
   `expected.employees` ids (the #908 keys, `:67-79`). Lock the read range
   `FOR UPDATE`.
3. Compare the state with `expected`: shifts (id, updated_at), approved
   time off (id, updated_at), employees (id, is_active). A difference
   raises `PT409`.
4. Check the operations. A failure raises `22023`.
   - Each delete or change id is in `expected`, starts in the week, is
     live, and is not pinned (not `locked`, no time punch, no active
     trade). The punch and trade check is free of races: their FK insert
     takes a KEY SHARE lock on the shift, and step 2 holds `FOR UPDATE`.
   - No id is in both the delete list and the change list, and no id
     repeats.
   - A change sets only `start_time, end_time, break_duration, position,
     notes`. The new `start_time` is in the week, `end_time > start_time`,
     and `break_duration >= 0`.
   - Each insert starts in the week. `end_time > start_time`,
     `break_duration >= 0`. Its employee is in the restaurant and active.
   - The insert count is 500 or less (the template limit,
     `20261006120000_editable_week_templates.sql:37`).
5. DELETE by id, then UPDATE by id. After each, `GET DIAGNOSTICS
   ROW_COUNT` must equal the op count, as in #908 (`:142-146`). Else
   `PT409`. Then INSERT with fixed values: `status = 'scheduled'`,
   `is_published = false`, `locked = false`, `source = 'template'` (the
   existing CHECK, `20260411200000_add_shift_source_column.sql:3-4`). Then
   call `create_shift_trade_for_employee` for each `post_for_trade` row
   (`20260821120000_trade_approval_area_grant.sql:164-183`; it is
   SECURITY DEFINER and checks `edit:scheduling`).
6. Post-check: the id set of the read range must be
   (expected − deleted) ∪ inserted. Approved time off must still match.
   Else `PT409`, and the transaction rolls back.
7. Insert a `schedule_template_applications` row. Return the counts and
   the ids. `written` gets the stored edit tuple of each inserted, changed
   and kept shift. The planner sends the ids of the equal shifts that it
   keeps in `p_operations.keep`. Each keep id must be in `expected`, live,
   in the week, and not in an operation (else `22023`).

Apply record table:

```sql
CREATE TABLE schedule_template_applications (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants ON DELETE CASCADE,
  template_id   uuid REFERENCES schedule_plan_templates ON DELETE SET NULL,
  week_start    date NOT NULL,
  mode          text NOT NULL CHECK (mode IN ('replace', 'fill_gaps')),
  applied_at    timestamptz NOT NULL DEFAULT now(),
  applied_by    uuid REFERENCES auth.users ON DELETE SET NULL,
  slots         text[] NOT NULL,
  written       jsonb NOT NULL   -- revision 4
);
CREATE INDEX ON schedule_template_applications
  (restaurant_id, week_start, applied_at DESC);
```

RLS is on. SELECT needs `view:scheduling`. INSERT needs
`user_has_capability(restaurant_id, 'edit:scheduling') AND applied_by =
auth.uid()`. The executor is SECURITY INVOKER, so it needs this INSERT
policy. UPDATE and DELETE are revoked from `anon` and `authenticated`.
A direct PostgREST insert can write a false record. That record changes
only the `edited_after_apply` and `deleted_day` flags, and only a user who
can already edit every shift can write it (see §7).

A new migration adds `idx_shifts_restaurant_start ON shifts
(restaurant_id, start_time)` with `CREATE INDEX CONCURRENTLY`, in its own
file. Today only `idx_shifts_restaurant_id` covers the read range.

### 3.3 Notifications

The `log_shift_changes` trigger writes a pending change log for each
published shift that the apply deletes or changes
(`20261128120200_log_shift_change_published.sql:43-53` for DELETE,
`:70-83` for UPDATE). `publish_week` then sends one message per employee
through the notification ledger (`mcpPublishTools.ts:240-296`, ledger
table in `20261128120050_schedule_notifications.sql`). This is the rule of
the other bulk write, `batch_update_shifts` (the `PENDING_NOTE` text at
`mcpShiftBatchTools.ts:67`).

A changed published shift stays published, so the employee sees the new
time at once. The message goes out only at publish. The notify note says
both facts.

A trade from `time_off: "trade"` is on a draft shift. The executor calls
the SQL trade function, so the trade notifier of the batch tool
(`mcpShiftBatchTools.ts:62`) does not run. Nobody gets a message at
apply. The open trade shows on the trade board at once. Employees see the
shift when the manager publishes the week.

This differs from the answer of 2026-11-28 ("send through
`notify-shift-changed` after the commit"). At that time the ledger and the
bulk rule did not exist. One call per change log would send an employee one
message per changed shift. The dry run and the confirm both show the
`notify[]` list and the note "publish_week sends them".

### 3.4 Surfaces

- **MCP** (`mcpWeekTemplateTools.ts`): `apply_week_template` gets
  `time_off` and the `fill_gaps` mode. Its preview returns
  `add`, `change`, `delete`, `skip`, `flags`, `notify`, `holiday_hours`,
  `last_apply`. Its confirm sends the dry-run operations and `expected` to
  the executor. `get_week_template` adds `by_employee` (days, local times,
  hours) and `total_hours`, and keeps `entries` for `update_week_template`.
- **App hooks**: two parts, because one mutation cannot show a summary
  between the plan and the write.
  - `useWeekTemplatePlan`: a `useQuery` with key `['week_template_plan',
    restaurantId, templateId, mondayISO, mode, timeOff]`, `staleTime: 0`,
    `enabled` only when the user picks a week.
  - `applyTemplatePlan`: a `useMutation` that sends the exact plan on
    screen (`operations` and `expected`). On success it invalidates
    `['shifts', restaurantId]`, `['employees', restaurantId]`,
    `['shift_trades', restaurantId]`, `['schedule_change_logs',
    restaurantId]` and `['week_template_plan', restaurantId]`, as
    `useSchedulePublish.tsx:508-511` does.
- **App dialogs**: `ApplyWeekTemplateDialog` and the template tab of
  `CopyWeekDialog` (`CopyWeekDialog.tsx:192`) both apply a saved template
  through the same hook. Both use one shared `WeekTemplatePlanReview`
  component. Copy Week gets the same review step. There is no second path.
- **Dialog states**:
  - `pick`: the week, the mode and the time-off fields.
  - `planning`: a skeleton with the shape of the summary.
  - `plan error`: an inline message and "Try again".
  - `review`: counts, flags, notify list, "Back" and "Apply N changes".
    An empty plan shows "This week already matches the template." and
    Apply is off.
  - `done`: the result and "View week".
  - A new week or mode discards the plan and runs the query again.
- **Errors**: `PT409` shows inline in `review`: "The schedule changed after
  this preview. Review the new preview, then apply again." The plan
  refetches, and the user confirms the new plan. `55P03` shows "Another
  change is in progress. Try again." `22023` and `42501` show plain inline
  text. No generic toast for these codes.
- **Review content**, in this order:
  1. Counts: one row for each type above 0: "Add N", "Change N",
     "Delete N", "Skip N".
  2. Flags: one line for each flag type above 0, with an `AlertTriangle`
     icon and text (no color-only signal). A disclosure under each line
     lists "Employee, Day, start–end", 10 rows at most, then "and N more".
     So no list needs virtualization. With no earlier apply: "First apply
     of this week".
  3. Notify: "N employees get a message when you publish: Name, Name, …
     and N more. They see the new times now."
  4. "Holiday hours are not checked."
  5. Skips: one line for each reason in plain words.
- **Labels** (`TemplateApplyFields.tsx:23-26`, shared by both dialogs):
  - Replace: "Make the week match the template. Locked shifts stay."
  - Fill gaps: "Add template shifts only where the employee has no
    shift."
  - Time off (new fieldset under Mode, same `<fieldset>`/`<legend>`
    pattern): "Skip days with approved time off" (default) and "Add the
    shift and post it for trade". With trade, the review says "N shifts
    are posted for trade."
- **Type**: `TemplateMergeMode` (`src/types/scheduling.ts:368`) becomes
  `'replace' | 'fill_gaps'`. The app sends `fill_gaps`.
- **Accessibility**: on each new state (`review`, `plan error`, `done`),
  focus moves to the state heading (`tabIndex={-1}`, ref in `useEffect`).
  The counts are in an `aria-live="polite"` region. `Esc` does not close
  the dialog while the apply runs. `Enter` confirms only in `review`.
- **Size**: `max-w-md max-h-[80vh]`, sticky header and footer. The review
  replaces the calendar, so Apply stays visible at 375 × 667.
- **Old functions**: `apply_schedule_plan_template` and
  `mcp_apply_week_template` stay for one release (open browser tabs, edge
  deploy order). Both get `COMMENT ON FUNCTION ... 'DEPRECATED'`, with no
  `CREATE OR REPLACE`. A follow-up revokes and deletes them.

## 4. TLA+ check

Spec: `specs/tla/week-template-apply/WeekTemplateApply.tla`. Actors: the
manager (DryRun, Check, Commit), shift inserts, updates, deletes,
publishes, cancels, template edits, time-off approvals, deactivations,
reactivations, and new punches or trades on a shift (`Protect`). Check
and Commit are separate actions, so a concurrent INSERT can commit
between them. `Protect` does not change the shift row, so the expected
state cannot see it. The model shows that the op check of step 4 is
necessary, and that the row lock makes it free of races.

| Invariant | Bad outcome it rejects |
|---|---|
| `NoStaleCommit` | A commit after the week, the time off, or the active set changed after the dry run |
| `DryRunEqualsResult` | A committed week that differs from the dry-run operations applied to the dry-run week |
| `FillGapsKeepsRows` | `fill_gaps` changes or deletes a row |
| `DeletesOnlyListed` | A deleted id that the dry run did not list |
| `LostEditsFlagged` | A hand-edited shift is deleted or changed with no flag, or a flag on a shift that is not lost |
| `NotifyListExact` | The employees with a pending notification differ from the dry-run list |
| `Idempotent` | A second apply with the same input has a non-empty plan |
| `KeepsProtected` | A commit deletes or changes a shift with a punch or an active trade |
| `ReplaceFillsSlots` | After `replace`, a wanted slot has no live shift with the wanted value (and no pinned shift holds it) |

The model also shows that the template version does not need to be in the
expected state: the executor never reads the template.

Result of `.claude/skills/run-tla/tlc.sh all specs/tla/week-template-apply`:

```text
OK    WeekTemplateApply: pass (expected pass; 741256 distinct states found)
OK    WeekTemplateApply_FillOverwrites: violation    -> FillGapsKeepsRows
OK    WeekTemplateApply_FlagsSkipChanges: violation  -> LostEditsFlagged
OK    WeekTemplateApply_NoPostCheck: violation       -> DryRunEqualsResult
OK    WeekTemplateApply_NoProtCheck: violation       -> KeepsProtected
OK    WeekTemplateApply_NoToken: violation           -> NoStaleCommit
OK    WeekTemplateApply_NoTokenLostEdit: violation   -> LostEditsFlagged
OK    WeekTemplateApply_NotifySkipChanges: violation -> NotifyListExact
OK    WeekTemplateApply_OldReplace: violation        -> Idempotent
OK    WeekTemplateApply_PairsCancelled: violation    -> ReplaceFillsSlots
---- 10/10 configs matched their EXPECT
```

Bounds: 2 slots, 2 values, 2 edits, 2 applies, 4 start weeks, every
template. Revision 2 also passed with 3 edits and 3 applies (19,583,082
distinct states, 7 minutes). That config is not in the repo, because the
skill limits a default config to 2 minutes.

**Model scope.** The model does not include these parts of the design:
the old functions in the deprecation window, the `time_off: "trade"` row
(it is the same row plus a draft trade), DST, and payload validation
(step 4 value checks). Unit tests and pgTAP cover them.

**Limit of the method.** TLC checks every behavior inside the bounds. It is
not a proof for every size. `DeletesOnlyListed` holds by construction (the
executor deletes listed ids only), so no counterfactual config exists for
it. A TLAPS proof for unbounded sizes is possible as a separate task.

## 5. Well-Architected review

| Pillar | Design choice |
|---|---|
| Reliability | One transaction. Lock timeout 5 s. Stale state gives `PT409` and nothing commits. The retry is a new dry run. `replace` is idempotent (TLA+). |
| Security | `SECURITY INVOKER`, so RLS applies. `edit:scheduling` in the executor and in the tool. The executor accepts only ids from `expected` that are in the week, live and not pinned. A change sets only five time and text columns, never `employee_id` or `restaurant_id`. An insert has fixed status, publish and lock values, and an active employee of the same restaurant. This closes the cross-tenant move that the shift UPDATE policy allows (`20260730150000_rewrite_collaborator_policies.sql:139-144` has USING only). No service-role key. |
| Cost optimization | One read and one RPC for each apply. No call per shift. No new edge function. |
| Operational excellence | One planner and one executor, in place of five copies. TLA+ configs run in CI (`.github/workflows/tla-model-check.yml:3`). pgTAP and unit tests. Stable error codes (`PT409`, `22023`, `42501`, `P0002`, `55P03`). Clear deprecation path for the two old functions. |
| Performance efficiency | One keyset read of the week (the #908 loader). Set-based SQL. A new `(restaurant_id, start_time)` index for the read range. The executor caps inserts at 500 (`editable_week_templates.sql:37`). The review lists show 10 rows per group, so no virtual list. |

## 6. Tests

- pgTAP `supabase/tests/apply_week_template_plan.test.sql`: `PT409` for a
  shift, time-off, deactivation or reactivation change; an op id not in
  `expected` gives `22023`; a locked, punched or traded id is refused; a
  duplicate id is refused; a change that sets a new start out of the week
  is refused; an insert for an employee of another restaurant is refused;
  more than 500 inserts is refused; equal rows stay; change keeps the id;
  cancelled rows stay; post-check `PT409` for an insert after the check;
  the apply record and its RLS (a direct insert with another `applied_by`
  is refused); `source = 'template'`; trade rows; tenant isolation; role
  denial.
- Unit `tests/unit/weekTemplatePlan.test.ts`: slot pairing, the equality
  tuple (`null` vs `''`, `null` vs 0), cancelled rows ignored, pinned rows,
  idempotency, `fill_gaps` keeps rows, each skip reason, each flag,
  `notify[]`, DST gap and repeat, `merge` alias, and the import list (no
  `mcp*.ts`, no `tools-registry.ts`, no Deno or URL import).
- Unit `tests/unit/mcpWeekTemplateTools.test.ts`: preview shape, confirm
  arguments, `PT409` to `STALE_PREVIEW`, `by_employee` hours.
- Unit `tests/unit/useWeekTemplatePlan.test.ts`: query key, invalidation
  list, `PT409` refetch.
- E2E `tests/e2e/week-templates.spec.ts`: wait for
  `rpc/apply_week_template_plan`; the dialog shows the summary before the
  confirm; the apply writes; a second apply shows "This week already
  matches the template."; one Copy Week case.

## 7. Decided trade-offs

- Revision 4 (user decision, 2026-12-17): the read range has a lower
  bound of 24 hours before the read start. A shift longer than 24 hours
  that starts before the bound is not in the read range. The apply does
  not see it and does not touch it. Such a shift is not a real
  restaurant shift.
- Revision 4 (user decision, 2026-12-17): `written` holds one entry for
  each live shift in the week that the apply inserts, changes or keeps
  equal: `{id, start_time, end_time, break_duration, position, notes}`.
  The `edited_after_apply` flag compares with these entries. The TLA+
  model already has these semantics: `edited` turns TRUE on a value
  change, and a publish does not change it.

- `replace` changes behavior in the app and the MCP: equal shifts keep
  their ids, and unequal shifts change in place. This is the idempotency
  fix.
- A concurrent INSERT into the read range that commits before the
  post-check makes the confirm fail. The user runs the dry run again.
- READ COMMITTED lets an INSERT commit after the post-check and before
  the apply commits. The executor holds the `mcp_create_draft_shift` lock
  of each insert employee, so that MCP path waits, and its duplicate check
  then sees the new rows. A direct app insert takes no lock and has no
  duplicate check. Its result is the same as an insert one moment after
  the apply. To close the window fully, every insert path must take a
  shared lock, or the executor must use SERIALIZABLE. We do not do that
  here. The TLA+ model treats the post-check and COMMIT as one step, so it
  does not show this window (CodeRabbit finding on PR #920).
- The executor trusts the operations only as far as RLS and the checks in
  step 4 allow. It does not check that they match the template, because
  the dry run that the user approved is the source of truth.
- The apply record has an INSERT policy, so a user with `edit:scheduling`
  can write a false record directly. The record only changes two flags.
  That user can already edit or delete each shift. A SECURITY DEFINER
  helper would close this, but it adds a second privilege path. We chose
  the simpler path.
- Approved time off is not locked between the post-check and COMMIT. An
  approval in that window commits after the apply, so the order is
  "apply, then approval". This is the same as an approval one second
  later, and it is safe.
- The old `apply_schedule_plan_template` (SECURITY DEFINER, no lock)
  stays unchanged for one release. Only open tabs from before the deploy
  call it. It writes no apply record, so the next dry run can show extra
  `edited_after_apply` flags. We accept this for one release.
- Cancelled shifts change behavior: #908 counts a cancelled shift as an
  overlap in merge mode. The new rule ignores it, so `fill_gaps` can add
  a shift on a day with a cancelled shift.

## 8. Out of scope

Holiday and opening-hour exceptions (separate session). The deletion of
the two deprecated functions (next release).
