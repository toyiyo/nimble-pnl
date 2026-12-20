# Shift trade gaps: manager cancel, reassign cleanup, pickup reasons

Date: 2026-12-20. Status: design. Branch: `claude/dazzling-pascal-t5w332`.
Text is STE-aligned (ASD-STE100), not certified.

## 1. Problem

A manager uses the Claude connector and the Scheduling page to run trades.
Three gaps exist:

1. **No manager cancel of an open trade.** The Open in Marketplace section
   shows active open trades as read-only. A manager can remove only an
   expired trade (`src/components/schedule/TradeApprovalQueue.tsx:571-576`,
   `OpenTradeCard` at `:1188-1251`). The employee cancel RPC accepts only
   the offerer (`supabase/migrations/20260713010000_harden_accept_shift_trade.sql:264-310`).
   The connector has `decline_shift_trade` for pending trades only
   (`supabase/functions/_shared/mcpShiftBatchTools.ts:575-620`, gate at
   `supabase/functions/_shared/mcpWebToolDefs.ts:606-608`).
2. **A reassign leaves the trade with the old holder.** `update_shift`
   writes `shifts.employee_id` directly
   (`supabase/functions/_shared/mcpScheduleWriteTools.ts:1089-1172`).
   The preview only warns: `the ${t.status} trade ${t.id} stays with the
   current holder` (`mcpScheduleWriteTools.ts:637-648`, and the batch tool
   at `mcpShiftBatchTools.ts:131-139`). In production, one restaurant has
   four open trades whose offerer no longer holds the shift (three from one
   employee, one from another). Each trade is a "stranded" trade.
3. **A failed pickup has no reason that a manager can see.** The employee
   sees a toast with the RPC error (`src/hooks/useShiftTrades.ts:439-477`).
   Nothing records the refusal. A manager cannot see why a pickup failed.

### 1.1 Facts that change the request

- **No position rule exists.** `accept_shift_trade`
  (`supabase/migrations/20260903034800_shift_protection_trade_functions.sql:193-300`)
  checks: the caller acts as self, the directed target, status `open`, the
  block-mode deadline (exempt for `edit:scheduling`), and an overlap. It has
  no position check and no overtime check. The "Mixer takes a Server shift"
  case is not a refusal today. In live data, that trade is a stranded trade:
  the shift moved to a third employee.
- **Mixers often work Server shifts** in the same restaurant. A position
  rule that is on by default would break normal pickups. So the new rules
  default to `off`.
- **A stranded trade is dangerous, not only noise.** `approve_shift_trade`
  (`20260903034800_shift_protection_trade_functions.sql:36-185`) does not
  check that the shift holder is the offerer. If a co-worker accepts a
  stranded trade and a manager approves it, the RPC moves the shift away
  from the new holder (`:167`, `UPDATE shifts`).
- **A stranded trade blocks the new holder.** The unique index
  `idx_unique_active_trade_per_shift`
  (`supabase/migrations/20260104120000_create_shift_trades.sql:51-53`)
  allows one active trade for each shift. The new holder cannot post a
  trade while the stranded trade exists.

## 2. Decisions from the user

| Question | Answer |
|---|---|
| Which reassign paths cancel the trade | Every path: a DB trigger on `shifts` |
| Pending trades too | Yes. Cancel `open` and `pending_approval`. Accept and approve also check the holder. A migration cancels the current stranded trades. |
| New refusal rules | Add `position match` and `weekly overtime` as Shift Protection rules with `off`/`warn`/`block`, default `off`. The app explains every refusal and warning. |
| Where a manager sees the reason | The Open in Marketplace trade card and the Claude connector |

## 3. Design

### D1. Schema

One migration, `20261220120000_shift_trade_gaps_schema.sql`:

- `shift_trades.cancel_reason TEXT NULL CHECK (cancel_reason IN ('manager',
  'shift_reassigned'))`. The existing marker `manager_note = 'auto_expired'`
  (`supabase/migrations/20260903035000_shift_protection_auto_expire.sql:17-35`)
  stays as it is. We do not backfill it.
- `staffing_settings.trade_position_mode` and
  `staffing_settings.trade_overtime_mode`: `TEXT NOT NULL DEFAULT 'off'
  CHECK (… IN ('off','warn','block'))`. This copies the existing mode
  columns (`supabase/migrations/20260903034500_shift_protection_settings.sql:16-37`).
- New table `shift_trade_pickup_refusals`:

  | Column | Type |
  |---|---|
  | `id` | `uuid` PK default `gen_random_uuid()` |
  | `restaurant_id` | `uuid NOT NULL` FK `restaurants` ON DELETE CASCADE |
  | `trade_id` | `uuid NOT NULL` FK `shift_trades` ON DELETE CASCADE |
  | `employee_id` | `uuid NOT NULL` FK `employees` ON DELETE CASCADE |
  | `reasons` | `jsonb NOT NULL` — array of `{rule, mode, message}` |
  | `created_at` | `timestamptz NOT NULL DEFAULT now()` |

  Index `(trade_id, created_at DESC)`. RLS on. One SELECT policy for
  `user_has_capability(restaurant_id, 'edit:scheduling')` (the same gate as
  the manager trade policies at
  `supabase/migrations/20260821120000_trade_approval_area_grant.sql:272-298`).
  One SELECT policy for the employee's own rows. No INSERT, UPDATE or
  DELETE policy: only SECURITY DEFINER functions write.

  The refusal row must survive the refusal. The accept RPC returns
  `{success:false}` and does not raise, so the INSERT commits.

### D2. One rule function for pickup findings

New SQL function `shift_trade_pickup_findings(p_trade_id uuid,
p_employee_id uuid) RETURNS jsonb` (STABLE, SECURITY DEFINER, internal: no
EXECUTE grant to `authenticated`). It returns an array of
`{rule, mode, message}`. Rules:

| Rule | Mode | Condition | Message |
|---|---|---|---|
| `shift_reassigned` | block (always) | `shifts.employee_id IS DISTINCT FROM offered_by_employee_id` | "This shift now belongs to another employee." |
| `overlap` | block (always) | today's overlap check (`20260903034800_…:275-290`) | "You already have a shift scheduled during this time." (today's text) |
| `trade_deadline` | setting | today's deadline check | today's text |
| `position_mismatch` | setting | `shifts.position IS NOT NULL` and the employee position is not equal, case and space ignored | "This shift is for {shift position}. Your position is {employee position}." |
| `weekly_overtime` | setting | not `is_exempt`, and week minutes + shift minutes > threshold | "This shift takes you to {h} h this week. The overtime limit is {t} h." |

Overtime details:

- The threshold is `overtime_rules.weekly_threshold_hours` for the
  restaurant (`supabase/migrations/20260221200000_create_overtime_rules.sql:5`).
  It is 40 when no row exists.
- Exempt employees skip the rule
  (`supabase/migrations/20260221200002_add_employee_exempt_status.sql:3`).
- The week starts on Monday in the restaurant time zone, the same as
  `WEEK_STARTS_ON = 1` (`supabase/functions/_shared/labor/dateConfig.ts:8`).
  A shift counts in the week of its start time.
- Week minutes count the employee's shifts in that week with status
  `scheduled` or `confirmed` (the overlap check uses the same statuses).
  Minutes are integers: `(end - start)` minus `break_duration`.
- The finding is `>`, not `>=`: exactly 40 h is not overtime.

`accept` uses all rules. `approve` uses `position_mismatch` and
`weekly_overtime` as warnings (see D5). A batch read RPC uses all rules for
the employee marketplace (see D10).

### D3. accept_shift_trade

Same signature. Changes:

1. Read the trade's `offered_shift_id` with no lock. Then `SELECT … FROM
   shifts WHERE id = … FOR SHARE`. Then lock the trade `FOR UPDATE`. This
   is the same lock order as a reassign (shift row, then trade row). See §4.
2. Keep the existing checks (self, directed target, status `open`).
3. Call `shift_trade_pickup_findings`. If a finding has mode `block`
   (except `trade_deadline` for a caller with `edit:scheduling`, as today):
   - INSERT one row into `shift_trade_pickup_refusals` with all findings.
   - Return `{success:false, error:<first block message>, code:'pickup_refused',
     reasons:<all findings>}`.
4. Else set `pending_approval` as today. Return `warnings` (the warn
   findings) in the success result.

The existing `shift_protection_trade_guard` trigger
(`supabase/migrations/20260903034900_shift_protection_triggers.sql:27-86`)
stays. It is a second gate for direct table writes.

### D4. Reassign trigger

New trigger function `cancel_trades_of_previous_holder()`:

```sql
CREATE TRIGGER shifts_cancel_trades_of_previous_holder
  AFTER UPDATE OF employee_id ON public.shifts
  FOR EACH ROW
  WHEN (OLD.employee_id IS DISTINCT FROM NEW.employee_id)
  EXECUTE FUNCTION public.cancel_trades_of_previous_holder();
```

The body (SECURITY DEFINER, `SET search_path = public`):

```sql
UPDATE shift_trades
   SET status = 'cancelled', cancel_reason = 'shift_reassigned',
       reviewed_at = now(), reviewed_by = auth.uid(), updated_at = now()
 WHERE offered_shift_id = NEW.id
   AND offered_by_employee_id = OLD.employee_id
   AND status IN ('open', 'pending_approval');
```

It covers every path that writes `shifts.employee_id`: the Scheduling page,
`update_shift`, `batch_update_shifts`, `mcp_swap_shifts`
(`supabase/migrations/20261208140000_mcp_swap_activity_lock.sql:45`), and
the week template apply. An approve does not trip it, because approve sets
`approved` before it moves the shift (D5).

The trigger does not send email. The notifier needs a user JWT
(`supabase/functions/send-shift-trade-notification/index.ts:297`). The
callers that know the change send the notice instead:

- The connector `update_shift` and `batch_update_shifts` confirm paths read
  the trades that the write cancelled (`cancel_reason = 'shift_reassigned'`,
  `reviewed_at` ≥ the write time) and send action `withdrawn` (D7) for each.
- The web Scheduling page shows a toast "The open trade on this shift is
  cancelled." after the save. It does not send email in this change.
- The accepter and the offerer also see the trade in "My shift trades"
  (D8).

`shift_trades.status` gets one more writer, so §4 checks it with TLA+.

### D5. approve_shift_trade

Same signature. Changes:

1. Capability check stays before any lock.
2. Read `offered_shift_id` with no lock. Lock the shift `FOR UPDATE`. Then
   lock the trade `FOR UPDATE`. Today it locks the trade first (`:36-185`).
3. Holder check: if `shifts.employee_id IS DISTINCT FROM
   offered_by_employee_id`, return `{success:false, error:'This shift now
   belongs to another employee.', code:'shift_reassigned'}`. `p_override`
   does not skip it.
4. Add `position_mismatch` and `weekly_overtime` findings (for the
   accepter) to the existing `policy_warning` list when the mode is `warn`
   or `block`. A manager can override them, the same as the other warnings.
5. Write order: first `UPDATE shift_trades SET status = 'approved'`, then
   `UPDATE shifts SET employee_id = accepter`. Today the order is the
   reverse (`:167` then the trade update).

### D6. Cleanup of the stranded trades

The schema migration ends with one UPDATE:

```sql
UPDATE shift_trades t
   SET status = 'cancelled', cancel_reason = 'shift_reassigned',
       reviewed_at = now(), updated_at = now()
  FROM shifts s
 WHERE s.id = t.offered_shift_id
   AND t.status IN ('open', 'pending_approval')
   AND s.employee_id IS DISTINCT FROM t.offered_by_employee_id;
```

It runs for all restaurants. The prod count is not known here (no prod read
in this session). Four rows are known from the connector. The migration
sends no email.

### D7. Manager cancel

New RPC `manager_cancel_shift_trade(p_trade_id uuid, p_manager_note text
DEFAULT NULL) RETURNS jsonb`, SECURITY DEFINER:

1. `auth.uid()` must not be null.
2. Read the trade `restaurant_id` with no lock. Check
   `user_has_capability(restaurant_id, 'edit:scheduling')` before any lock.
3. Lock the trade `FOR UPDATE`. Status must be `open`. Else return
   `{success:false, error:'Only an open trade can be cancelled.',
   code:'trade_not_open'}`.
4. Set `cancelled`, `cancel_reason = 'manager'`, `reviewed_by = auth.uid()`,
   `reviewed_at = now()`, `manager_note = left(trim(p_manager_note), 500)`.

The RPC locks the trade row only. It does not touch the shift.

New notifier action `withdrawn` in
`supabase/functions/send-shift-trade-notification/index.ts:24`. It maps to
type `shift_trade_cancelled`
(`supabase/functions/_shared/notificationActionTypes.ts:20-29`).
Recipients: the offerer, and the accepter if one exists. Text:
"A manager removed your shift trade for {shift} from the marketplace. The
shift is still yours." For a `shift_reassigned` cancel the text is:
"Your shift trade for {shift} is cancelled. The shift moved to another
employee." The function reads `cancel_reason` to pick the text.

### D8. Web: Scheduling page, Shift Trades tab

- `OpenTradeCard` for an active trade gets a "Cancel trade" button
  (`aria-label="Cancel trade for {offerer} on {date}"`).
- One list-level `AlertDialog` (single dialog pattern). It has an optional
  note field (label "Note to the employee", max 500). The primary button is
  destructive.
- New hook `useManagerCancelShiftTrade` in `src/hooks/useShiftTrades.ts`.
  On success: invalidate the trade queries, call the notifier with
  `withdrawn`, toast "Trade cancelled". On error: toast the RPC error.
- The card shows the last pickup refusal: "{employee} could not pick this
  up {relative time}: {first message}". A "+N more" text shows when more
  reasons exist. One query loads refusals for all open trades in the list
  (`.in('trade_id', ids)`, newest first, limit 5 for each trade in code).
- Dates on the card use the restaurant time zone helper.
- `ShiftProtectionSettingsDialog`
  (`src/components/scheduling/ShiftProtectionSettingsDialog.tsx:241-309`)
  gets two `ModePicker` rows: "Position match" and "Weekly overtime".
  `ShiftProtectionSettings` (`src/lib/shiftProtection.ts:10-34`) and
  `useStaffingSettings` select list (`src/hooks/useStaffingSettings.ts:35`)
  get the two fields. `ProtectionRule` (`src/lib/shiftProtection.ts:42-49`)
  gets `position_mismatch`, `weekly_overtime` and `shift_reassigned`.
- "My shift trades" (`src/hooks/useShiftTrades.ts:219-233`) shows a
  cancelled trade when `cancel_reason` is `manager` or `shift_reassigned`,
  with the label "Cancelled by a manager" or "Shift moved to another
  employee".

### D9. Claude connector

- New tool `cancel_shift_trade(restaurant_id, trade_id, manager_note?)`.
  Gate `EDIT_SCHEDULING`, group `shift_batch`. Add it to
  `WEB_WRITE_TOOL_NAMES` (`mcpWebToolDefs.ts:622-636`) and to the switch in
  `runShiftBatchTool` (`mcpShiftBatchTools.ts:624-646`).
- It copies the `decline_shift_trade` preview/confirm pattern
  (`mcpShiftBatchTools.ts:575-620`). The preview requires `open` (error code
  `TRADE_NOT_OPEN`). The confirm calls `manager_cancel_shift_trade`, then
  `notifyTrade(…, 'withdrawn')`. `checkTradeAnswer`
  (`mcpShiftBatchTools.ts:436-451`) maps "Only an open trade" to
  `STALE_PREVIEW`.
- `list_shift_trades` (`mcpShiftBatchTools.ts:379-417`) adds
  `cancel_reason` and `pickup_refusals` (the last 3 for each trade:
  employee name, time in the restaurant zone, reasons).
- The preview text in `tradeConflict` (`mcpScheduleWriteTools.ts:637-648`)
  and the batch `planPreview` (`mcpShiftBatchTools.ts:131-139`) changes to:
  "the {status} trade {id} is cancelled: the shift moves to another
  employee". The delete text stays.
- `approve_shift_trade` tool maps the new `shift_reassigned` code to a
  clear error.

### D10. Employee pickup screen

- New RPC `get_my_trade_pickup_findings(p_trade_ids uuid[]) RETURNS TABLE
  (trade_id uuid, findings jsonb)`. It finds the caller's employee row in
  each trade's restaurant and calls D2. Maximum 100 ids.
- `AvailableShiftsPage` (`src/pages/AvailableShiftsPage.tsx:414-460`)
  shows the findings on each trade card: a block finding shows "You can't
  pick this up: {message}" and disables the accept button; a warn finding
  shows as a note. The confirm dialog (`:645-660`) lists warn findings.
- `selectClaimableTrades` (`src/lib/claimableTrades.ts`) keeps its client
  rules. A trade with a block finding from the RPC is not claimable.
- The refusal toast (`useShiftTrades.ts:439-477`) lists every reason from
  `reasons`.

## 4. Concurrency (TLA+)

`shift_trades.status` has five states and many writers: accept, approve,
reject, employee cancel, manager cancel, auto-expire, and the new trigger.
The spec is `specs/tla/shift-trade-reassign/ShiftTradeReassign.tla`. It
models one shift and one trade, with four transactions: a reassign (with
the trigger), an accept, an approve, and a manager cancel. Row locks are
exclusive.

Result (`tlc.sh all specs/tla/shift-trade-reassign`, TLC 1.7.4):

| Config | Switch | Result |
|---|---|---|
| `ShiftTradeReassign.cfg` | planned design | pass, 154 states, no deadlock |
| `_NoTrigger` | no trigger (today) | `NoStrandedTrade` violated |
| `_NoTriggerNoHolderCheck` | no trigger, no holder check (today) | `ApproveMovesOffererShift` violated |
| `_ShiftWriteFirst` | approve moves the shift first (today) | `ApprovedIsNotCancelled` violated |
| `_TradeLockFirst` | accept/approve lock the trade first (today) | deadlock |

So the design needs all four parts: the trigger, the holder check, the
"status first" order in approve, and the "shift lock first" order in accept
and approve.

`mcp_swap_shifts` takes advisory locks on employees and then the shift
rows (`20261208140000_mcp_swap_activity_lock.sql:76-81`). Accept and
approve take no advisory lock, so no cycle comes from it.

`manager_cancel_shift_trade`, `reject_shift_trade`, `cancel_shift_trade`
and `expire_stale_shift_trades` lock the trade row only. They never wait
for a shift row while they hold a trade row. So they cannot be in a cycle.

## 5. Tests

- pgTAP `supabase/tests/shift_trade_gaps.sql`: trigger cancels open and
  pending trades of the old holder only; approve does not trip it; holder
  check in accept and approve; position and overtime rules in each mode;
  exempt employee; exactly 40 h; Monday week edge in the restaurant zone;
  refusal row written and readable by a manager, not by another employee;
  manager cancel: capability, status `open` only, note trimmed; cleanup
  UPDATE.
- Vitest: `shiftProtection` types, the new hook, the card refusal text,
  the connector tool preview and confirm, `checkTradeAnswer` mapping, the
  new preview text.
- E2E: manager cancels an open trade on the Shift Trades tab.

## 6. Out of scope

- A shift that moves to status `cancelled` while it has an open trade.
- The browser time zone in the existing expired-card text.
- Email from the web Scheduling page reassign.
