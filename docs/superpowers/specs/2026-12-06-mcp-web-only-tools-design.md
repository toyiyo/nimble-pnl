# MCP tools for web-only features: design

Date: 2026-12-06. Branch: `claude/easyshiftq-mcp-tools-vawokz`. STE-aligned.

## 1. Goal

The connector can read and change most schedule data. Some tasks are still
possible only in the web app: week templates, employee edits, punch fixes,
shift swaps, batch edits, trade approval, and two attendance reports. This
design adds MCP tools for these tasks. PR 1 (the labor and tip fixes) is the
base of this PR, so this PR also adds three tip tools (D14).

## 2. Facts about the existing code

| # | Fact | Source |
|---|------|--------|
| F1 | A week template is a row of `schedule_plan_templates`. The `shifts` JSONB holds `day_offset` (0 = Monday), `start_time`, `end_time`, `break_duration`, `position`, `employee_id`, `employee_name`, `notes`. | `src/types/scheduling.ts:324-333`, `supabase/migrations/20260328100000_schedule_plan_templates.sql:4-12` |
| F2 | `update_schedule_plan_template` replaces the whole array in one UPDATE with a compare-and-set on `updated_at`. It needs `edit:scheduling`. | `supabase/migrations/20261006120000_editable_week_templates.sql:186-244` |
| F3 | `apply_schedule_plan_template` deletes the unlocked shifts of the week (replace) and inserts the shifts in one call. It skips inactive employees. In merge mode it skips a shift that overlaps a shift of the same employee. | `20261006120000_editable_week_templates.sql:250-327` |
| F4 | The web UI builds the instants with `buildShiftsFromTemplate` and the week bounds with `templateWeekBounds`, both in the restaurant zone. | `src/lib/schedulePlanTemplates.ts:111-170`, `src/hooks/useSchedulePlanTemplates.ts:127-156` |
| F5 | The apply dialog refuses a past week. | `src/components/scheduling/WeekTemplates/ApplyWeekTemplateDialog.tsx:59-61`, `src/lib/schedulePlanTemplates.ts:178-183` |
| F6 | `employees` writes need the role owner, manager, or operations_manager (RLS). | `supabase/migrations/20260702170000_add_operations_manager_role.sql:217-222` |
| F7 | `authenticated` has no SELECT on the pay columns of `employees`. `employees_secure` masks them without `view:pay_rates`. | `supabase/migrations/20260806110000_employee_column_gating.sql:56-136` |
| F8 | A compensation change in the web UI also upserts an `employee_compensation_history` row on `(employee_id, effective_date)`. Only `hourly`, `salary`, and `contractor` get a row. | `src/components/EmployeeDialog.tsx:400-450`, `supabase/migrations/20251216093000_add_employee_compensation_history.sql:7-17` |
| F9 | History INSERT and UPDATE need owner or manager. History SELECT needs `view:pay_rates`. | `20251216093000_add_employee_compensation_history.sql:45-54`, `supabase/migrations/20260305120000_allow_compensation_history_upsert.sql`, `20260806110000_employee_column_gating.sql:149-167` |
| F10 | The web UI writes the history row after the employee update, in a second request. The two writes are not atomic. | `src/components/EmployeeDialog.tsx:780-803` |
| F11 | `deactivate_employee` and `reactivate_employee` check `manage:employees`. Deactivate cancels future scheduled shifts. | `supabase/migrations/20261026120500_secure_employee_activation_rpcs.sql:27-164` |
| F12 | `employees` has no max weekly hours column. The cap comes from `computeHourBudget` (40 h adult, minor rules). | `supabase/functions/_shared/schedule-prompt-builder.ts:184-215`, `src/integrations/supabase/types.ts:2853-2890` |
| F13 | `time_punches` UPDATE and DELETE need owner or manager (RLS). INSERT needs `edit:time_punches` or kiosk. | `supabase/migrations/20251115165031_3275bc7c-bc33-4b20-b42c-fd1a9c022d07.sql:76-98`, `supabase/migrations/20260730150000_rewrite_collaborator_policies.sql:526-538` |
| F14 | The web UI changes a punch with a direct UPDATE or DELETE. No audit row exists. | `src/hooks/useTimePunches.tsx:310-380` |
| F15 | `appendOpenShiftClockOuts` finds an open shift: the last punch is not `clock_out`, and the last `clock_in` is at most 16 h old. | `supabase/functions/_shared/labor/openShiftPunches.ts:39-83` |
| F16 | `approve_shift_trade` moves the shift to the accepter and sets the trade to `approved` in one function. It returns `policy_warning` until `p_override` is true. | `supabase/migrations/20260903034800_shift_protection_trade_functions.sql:36-185` |
| F17 | `reject_shift_trade` sets `rejected`. Both functions need `edit:scheduling`. | `supabase/migrations/20260821120000_trade_approval_area_grant.sql:98-148` |
| F18 | After approve or reject, the web UI calls `send-shift-trade-notification`. | `src/hooks/useShiftTrades.ts:87-126` |
| F19 | The shift preview uses `findShiftWarnings`, `warningsToConflicts`, `hourLimitConflict`, `diffConflicts`, and the time-off and availability RPCs. | `supabase/functions/_shared/mcpScheduleWriteTools.ts:370-437`, `supabase/functions/_shared/mcpScheduleWritePreview.ts:378-449` |
| F20 | `simulateScheduleChange` applies 1 to 20 changes in memory and gives conflicts and labor. | `mcpScheduleWriteTools.ts:762-930` |
| F21 | The shift template tools have a preview token with a 15 minute life, an args hash, the user id, and row fingerprints (`id`, `updated_at`). SQL raises `PT409` on a stale row. | `supabase/functions/_shared/mcpShiftTemplateTools.ts:355-474`, `:846-867` |
| F22 | `get_labor_costs` returns every employee in `employee_breakdown`, also an inactive one with 0 hours. | `supabase/functions/ai-execute-tool/index.ts:2143-2154` |
| F23 | The dispatcher gates by capability or by role before the switch. The in-app chat drops MCP-only tools. | `ai-execute-tool/index.ts:3849-3890`, `supabase/functions/ai-chat-stream/index.ts:536` |
| F24 | `toBusinessDay` and `businessDayRangeToInstants` give the restaurant day and its instants, with a DST fallback. | `supabase/functions/_shared/labor/restaurantClock.ts:165-260` |

## 3. Decisions

**D1. One pure module per tool group.** Each group is a file in
`supabase/functions/_shared/`. The dispatcher only routes. Vitest tests each
handler with a fake Supabase client.

**D2. One write flow for all new write tools.** A new `mcpWriteFlow.ts` reuses
the token helpers of F21 (`canonicalArgsHash`, `encodePreviewToken`,
`decodePreviewToken`). `preview: true` gives the change and a `preview_token`.
`confirmed: true` with the same token and args writes. A row that changed
after the preview gives `STALE_PREVIEW`. The check runs in SQL when the write
is an RPC of this PR. It runs in TypeScript before an existing RPC call.

**D3. Gates.** A scheduling or tip tool has the capability gate of the web UI
and RLS. An employee, time punch, or attendance tool has the owner or manager
role gate. That gate is the RLS of the employee history write (F9) and of the
time punch UPDATE and DELETE (F13). It is narrower than the web pages: the
`operations_manager` role holds `manage:employees` and `edit:time_punches` and
opens these pages, but the connector refuses it. This is intentional for this
release, because these tools change pay and payroll hours. A wider gate needs
new RLS and is a follow-up.

| Tool | Gate |
|------|------|
| `list_week_templates`, `get_week_template`, `list_shift_trades` | `view:scheduling` |
| `update_week_template`, `apply_week_template`, `swap_shifts`, `batch_update_shifts`, `approve_shift_trade`, `decline_shift_trade` | `edit:scheduling` |
| `list_employees`, `update_employee`, `set_employee_status` | owner or manager |
| `create_time_punch`, `update_time_punch`, `delete_time_punch` | owner or manager |
| `get_attendance_exceptions`, `get_coverage_gaps` | owner or manager |

A pay field needs `view:pay_rates` to read and to change. The SQL functions
check the gate again.

**D4. Week templates use the existing RPCs.** `update_week_template` builds the
new array in TypeScript and calls `update_schedule_plan_template` (F2). That
call is one UPDATE, so it is atomic. An entry has the index that
`get_week_template` shows. The token binds `updated_at`, so the indexes stay
valid. `apply_week_template` ports `buildShiftsFromTemplate` and
`templateWeekBounds` (F4) to the edge code and calls the new
`mcp_apply_week_template` (SECURITY INVOKER). It has the insert and skip rules
of `apply_schedule_plan_template` (F3), and it adds three checks. It takes a
transaction advisory lock for the restaurant and week. Under the lock, it
compares the template `updated_at` and the (id, `updated_at`) pairs of the
shifts near the week with the preview. A difference gives PT409. Replace mode
deletes only the preview shift ids. Thus a shift that the preview did not show
is not deleted, and a second confirm of the same preview gives
`STALE_PREVIEW`. The preview shows the shifts to create, the shifts that
replace mode deletes, the skipped entries, and the conflicts (F19). The token
holds a hash of the week's shifts. A changed week gives `STALE_PREVIEW`. A
template with more than 100 entries (`TEMPLATE_MAX_ENTRIES`) gives
`INVALID_ARGUMENTS`, also after an `update_week_template` edit.

**D5. Employee update is one RPC.** New `mcp_update_employee` (SECURITY
INVOKER) updates `employees` with a compare-and-set on `updated_at` and
upserts the history row in the same transaction. This fixes F10 for the
connector. RLS (F6, F9) applies. The function also refuses a pay change
without `view:pay_rates`. `effective_date` defaults to today in the restaurant
zone. A `daily_rate` change is refused: its history has no row type (F8).

**D6. Max weekly hours is not in this PR.** No column exists (F12). A new
column needs a UI and a scheduler change. This is a product decision.

**D7. Status uses the existing RPCs (F11).** TypeScript checks `updated_at`
first. The preview lists the future shifts that deactivate cancels.
`deactivate_employee` cancels each future shift that exists when it runs. So a
deactivation with shift removal calls `mcp_deactivate_employee` (SECURITY
INVOKER). That function locks the future shifts and compares their
`(id, updated_at)` pairs with the preview. A new, removed or changed shift
gives PT409. It calls `deactivate_employee` with no shift removal. Then it
cancels only the preview ids. A shift that arrives after the check stays
scheduled.

**D8. Punch writes are audited in one transaction.** A new table
`time_punch_audit_log` holds who, when, before, after, and reason. Three
SECURITY DEFINER functions (`mcp_create_time_punch`, `mcp_update_time_punch`,
`mcp_delete_time_punch`) check `user_has_role(owner, manager)` (F13), the
employee's restaurant, and `updated_at`. Each writes the punch and the audit
row. The audit table has a SELECT policy for owner and manager and no write
policy. A create uses an id from the preview, so a replay does not add a
second punch.

**D9. `get_time_punches` gets `include_open` and `include_punches`.** With
`include_open: true`, the result adds a separate `open_shifts` list. Each row
has `open: true` (F15). An open shift counts when its clock-in is inside the
period and at most 16 h old: the rule of `appendOpenShiftClockOuts`. A punch
after now did not occur yet, so the open list and the completed list use the
same cutoff. A segment before a break of an open shift is in `hours_so_far`,
so it is not also a row of `shifts`. With
`include_punches: true`, the result adds `punches`: each raw punch with its id,
so the punch write tools can reach a break punch or a double clock-in.

**D10. Swap and batch are one RPC each.** `mcp_swap_shifts` locks both shifts,
checks both `updated_at` values, and swaps the employees. The preview applies
both changes to one shift set before the overlap check, so the two shifts do
not show a false overlap with each other. `mcp_batch_update_shifts` takes up to
50 changes and runs them in one transaction. The preview reuses
`simulateScheduleChange` (F20) with a limit of 50. Each shift id can occur one
time in a batch. Both tools leave notifications pending. `publish_week`
sends them.

**D11. Trades use the existing RPCs (F16, F17).** The approve preview shows
the shift, the two employees, and the conflicts of the accepter. The confirm
checks `updated_at` of the trade and the shift, calls `approve_shift_trade`,
and then calls the notifier (F18). A `policy_warning` gives `POLICY_WARNING`.
A new preview with `override: true` approves anyway.

**D12. Reports use the restaurant day.** Both reports key a punch and a shift
by `toBusinessDay` (F24). Attendance flags: `late_in` (more than 10 min),
`early_in` (more than 10 min), `late_out` (more than 30 min), `early_out`
(more than 10 min), `no_show`, `unscheduled_punch`, `long_day` (more than
10 h), and `overtime_week` (more than 40 h in the Monday week). Coverage gaps
group employees by `area`. An open shift counts until now.

**D13. `get_labor_costs`.** The breakdown leaves out an employee who is not
active and has 0 hours and 0 cost, unless `include_inactive: true`.

**D14. Tip tools use the split math of the Tips page.** `allocate_tips`,
`set_tip_pool_participants`, and `reopen_tip_split` need `edit:tips`. The
supported pool configurations:

| Pool setting | Supported | Behavior |
|---|---|---|
| `pooling_model = full_pool`, method `hours` | yes | `calculateTipSplitWithGuarantees` with `calculateTipSplitByHours` from `_shared/labor/tipSplitMath.ts`, the same module as the Tips page. Role percentage guarantees apply. |
| `pooling_model = full_pool`, method `manual` | yes | The given amounts. No guarantee applies, as with a manual edit on the Tips page. |
| `pooling_model = full_pool`, method `role` | no | The call must send `share_method` hours or manual. |
| `pooling_model = percentage_contribution` | no | `TIP_POOL_UNSUPPORTED`. That split also writes `tip_server_earnings` and `tip_pool_allocations`. |

A unit test compares the shares of the tool with the shares of the web math
for the same input. On a draft split, the tool keeps the typed hours and the
stored exclusions, as the Tips page does when it opens a draft.

## 4. Risks

- The TypeScript `updated_at` check before an existing RPC (D7, D11) has a
  short race window. `apply_week_template` (D4) has no race window: its RPC
  checks the state under a lock. The RPCs lock their own rows, so the result is
  still a consistent state. In D7, the window does not let the call cancel a
  shift that the preview did not show.
- `apply_week_template` makes two RPC calls per new shift for conflicts. The
  connector accepts at most 100 entries (`TEMPLATE_MAX_ENTRIES`), and the pool
  limit of 6 keeps the load bounded. A larger template stays usable in the
  Week Templates tab.
