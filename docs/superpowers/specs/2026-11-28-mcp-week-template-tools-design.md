# Week template apply: follow-up to PR #908 (design, revision 2)

Date: 2026-12-14. Branch: `claude/zen-ramanujan-yv5jhi`.
Revision 1 (2026-11-28) planned the tools from zero. PR #908 shipped them on
2026-12-08. This revision closes only the gaps that #908 left.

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
| G6 | No time-off option. | `planApply` skips inactive employees only. |
| G7 | The mode name is `merge`, not `fill_gaps`. | `readMode` (`:516`). |
| G8 | `get_week_template` gives a flat list with no hours per employee or per day. | `getWeekTemplate` (`:380`). |
| G9 | No TLA+ spec for the week apply. | `specs/tla/` has no such spec. |

## 3. Design: one planner, one executor

The simplest design that closes all gaps has two parts.

1. **Planner** (`supabase/functions/_shared/weekTemplatePlan.ts`, new, pure,
   no Deno imports). It loads the week and returns the dry run. The app
   imports it with the same pattern as `src/lib/restaurantClock.ts:3`. The
   MCP imports it directly. It replaces the time math of
   `src/lib/schedulePlanTemplates.ts` and `mcpWeekTemplateTools.ts`, and
   `planApply`.
2. **Executor** (`apply_week_template_plan`, new SQL, `SECURITY INVOKER`).
   It has **no plan logic**. It checks that the state did not change, then
   runs the dry-run operations exactly as listed.

The confirm cannot compute a different plan from the dry run, because no
second plan exists. This is the main simplification over revision 1 and
over #908.

### 3.1 Planner rules

- Slot = (employee, local day). Instants come from the restaurant `tz`
  through the shared `parseWallClock` (Postgres-equal DST rules).
- `replace`, per slot: an equal shift (start, end, break, position, notes)
  stays (no operation). An unequal unlocked shift is **changed in place**
  (same id). Extra unlocked shifts are deleted. A locked shift is never
  touched. An entry that meets a locked shift is skipped (`locked`). An
  empty slot gets an insert.
- `fill_gaps`: insert only when the employee has no overlapping shift
  (#908 merge rule). No change, no delete. `merge` stays as an alias.
- Skips: `employee_inactive`, `locked`, `overlaps_existing_shift`,
  `time_off` (with `time_off: "skip"`), `dst_no_length`.
- `time_off: "trade"`: the insert goes in with `post_for_trade: true`.
- Flags, on the shifts that the apply deletes or changes:
  - `edited_after_apply`: `created_at` or `updated_at` is later than the
    last apply of this week.
  - `time_off_cover`: the shift is on a day where a template employee has
    approved time off.
  - `deleted_day`, on an insert: the last apply wrote this slot, and the
    slot is empty now.
  - With no earlier apply, `last_apply` is `null` and the first and third
    flags cannot fire.
- `holiday_hours: "not_tracked"`. A separate session adds the exceptions.
- `notify[]`: the employees whose **published** shift the apply deletes or
  changes. Inserts are drafts and notify nobody.
- `expected`: the (id, updated_at) set of the read range, the
  (id, updated_at) set of approved time off in the week, and the active
  employee ids of the plan.

### 3.2 Executor steps (`apply_week_template_plan`)

1. Check `edit:scheduling`. `SET lock_timeout = '5s'`.
2. Take the restaurant lock and the employee activity locks (the #908 keys
   and order). Lock the read range `FOR UPDATE`.
3. Compare the state with `expected` (shifts, time off, active employees).
   A difference raises `PT409`.
4. Check the operations: each delete or change id is in `expected`,
   starts in the week, and is not locked. Each insert starts in the week,
   and its employee is in the restaurant and active. Else `22023`.
5. DELETE by id, UPDATE by id, INSERT (`source = 'week_template'`).
   Call `create_shift_trade_for_employee` for each `post_for_trade` row.
6. Post-check: the id set of the read range must be
   (expected − deleted) ∪ inserted. Approved time off must still match.
   Else `PT409`. The transaction rolls back.
7. Insert a `schedule_template_applications` row (new table: restaurant,
   template, `week_start`, mode, `applied_at = now()`, `applied_by`,
   `slots text[]`). RLS: SELECT with `view:scheduling`. No write policy.

### 3.3 Notifications

The `log_shift_changes` trigger writes a pending change log for each
published shift that the apply deletes or changes. `publish_week` then
sends one message per employee through the notification ledger. This is
the rule of the other bulk write, `batch_update_shifts`
(`supabase/functions/_shared/mcpShiftBatchTools.ts:67`).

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
- **App**: `useSchedulePlanTemplates.applyTemplate` calls the planner, and
  `ApplyWeekTemplateDialog` shows the counts and flags. Then it calls the
  executor. The mode label "Merge" becomes "Fill gaps".
- **Old functions**: `apply_schedule_plan_template` and
  `mcp_apply_week_template` stay for one release (open browser tabs, edge
  deploy order). Both get a `DEPRECATED` comment. A follow-up deletes them.

## 4. TLA+ check

Spec: `specs/tla/week-template-apply/WeekTemplateApply.tla`. Actors: the
manager (DryRun, Check, Commit), shift inserts, updates, deletes,
publishes, template edits, time-off approvals, and deactivations. Check and
Commit are separate actions, so a concurrent INSERT can commit between
them.

| Invariant | Bad outcome it rejects |
|---|---|
| `NoStaleCommit` | A commit after the week, the time off, or the active set changed after the dry run |
| `DryRunEqualsResult` | A committed week that differs from the dry-run operations applied to the dry-run week |
| `FillGapsKeepsRows` | `fill_gaps` changes or deletes a row |
| `DeletesOnlyListed` | A deleted id that the dry run did not list |
| `LostEditsFlagged` | A hand-edited shift is deleted or changed with no flag, or a flag on a shift that is not lost |
| `NotifyListExact` | The employees with a pending notification differ from the dry-run list |
| `Idempotent` | A second apply with the same input has a non-empty plan |

The model also shows that the template version does not need to be in the
expected state: the executor never reads the template.

Result of `.claude/skills/run-tla/tlc.sh all specs/tla/week-template-apply`:

```text
OK    WeekTemplateApply: pass (expected pass; 497717 distinct states found)
OK    WeekTemplateApply_FillOverwrites: violation (expected violation)     -> FillGapsKeepsRows
OK    WeekTemplateApply_FlagsSkipChanges: violation (expected violation)   -> LostEditsFlagged
OK    WeekTemplateApply_NoPostCheck: violation (expected violation)        -> DryRunEqualsResult
OK    WeekTemplateApply_NoToken: violation (expected violation)            -> NoStaleCommit
OK    WeekTemplateApply_NoTokenLostEdit: violation (expected violation)    -> LostEditsFlagged
OK    WeekTemplateApply_NotifySkipChanges: violation (expected violation)  -> NotifyListExact
OK    WeekTemplateApply_OldReplace: violation (expected violation)         -> Idempotent
---- 8/8 configs matched their EXPECT
```

Bounds: 2 slots, 2 values, 2 edits, 2 applies, 4 start weeks, every
template. A run with 3 edits and 3 applies also passes (19,583,082 distinct
states, 7 minutes). That config is not in the repo, because the skill limits
a default config to 2 minutes.

**Limit of the method.** TLC checks every behavior inside the bounds. It is
not a proof for every size. `DeletesOnlyListed` holds by construction (the
executor deletes listed ids only), so no counterfactual config exists for
it. A TLAPS proof for unbounded sizes is possible as a separate task.

## 5. Well-Architected review

| Pillar | Design choice |
|---|---|
| Reliability | One transaction. Lock timeout 5 s. Stale state gives `PT409` and nothing commits. The retry is a new dry run. `replace` is idempotent (TLA+). |
| Security | `SECURITY INVOKER`, so RLS applies. `edit:scheduling` in the executor and in the tool. The executor accepts only ids from `expected` and inserts in the week for active employees of the restaurant. A caller can do no more than the shift RLS already allows. No service-role key. |
| Cost optimization | One read and one RPC for each apply. No call per shift. No new edge function. |
| Operational excellence | One planner and one executor, in place of five copies. TLA+ configs run in CI. pgTAP and unit tests. Stable error codes (`PT409`, `22023`, `42501`, `P0002`). Clear deprecation path for the two old functions. |
| Performance efficiency | One keyset read of the week (the #908 loader). Set-based SQL. Plan size is bounded by the 500-entry template limit. |

## 6. Tests

- pgTAP `supabase/tests/apply_week_template_plan.test.sql`: `PT409` for a
  shift, time-off, or active-set change; an op id not in `expected` gives
  `22023`; a locked id is refused; equal rows stay; change keeps the id;
  post-check `PT409` for an insert after the check; the apply record; trade
  rows; tenant isolation; role denial.
- Unit `tests/unit/weekTemplatePlan.test.ts`: slot pairing, idempotency,
  `fill_gaps` keeps rows, each skip reason, each flag, `notify[]`, DST gap
  and repeat, `merge` alias.
- Unit `tests/unit/mcpWeekTemplateTools.test.ts`: preview shape, confirm
  arguments, `by_employee` hours.
- E2E `tests/e2e/week-templates.spec.ts`: the dialog shows the summary, the
  apply writes, a second apply changes nothing.

## 7. Decided trade-offs

- `replace` changes behavior in the app and the MCP: equal shifts keep
  their ids, and unequal shifts change in place. This is the idempotency
  fix.
- A concurrent INSERT into the read range makes the confirm fail. The user
  runs the dry run again. This is rare and safe.
- The executor trusts the operations only as far as RLS and the checks in
  step 4 allow. It does not check that they match the template, because
  the dry run that the user approved is the source of truth.

## 8. Out of scope

Holiday and opening-hour exceptions (separate session). The deletion of
the two deprecated functions (next release).
