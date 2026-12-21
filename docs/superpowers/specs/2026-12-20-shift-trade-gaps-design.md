# Shift trade gaps: manager cancel, reassign cleanup, pickup reasons

Date: 2026-12-20. Status: design, revision 2. Branch: `claude/dazzling-pascal-t5w332`.
Text is STE-aligned (ASD-STE100), not certified.

## 1. Problem

A manager uses the Claude connector and the Scheduling page to run trades.
Three gaps exist:

1. **No manager cancel of an open trade.** The Open in Marketplace section
   shows active open trades as read-only. A manager can remove only an
   expired trade (`src/components/schedule/TradeApprovalQueue.tsx:571-576`,
   `OpenTradeCard` at `:1199-1253`). The employee cancel RPC accepts only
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

### D0. Common rules for every new SQL object

- Every function: `SECURITY DEFINER`, `SET search_path = public, pg_temp`
  (the repo pattern, `20260903034900_shift_protection_triggers.sql:31`).
- Supabase grants EXECUTE on each new public function to `anon` and
  `authenticated` by default
  (`20260729120000_publish_schedule_tz_bucketing.sql:201-205`). So each
  function starts with `REVOKE ALL ON FUNCTION … FROM PUBLIC, anon,
  authenticated`. Then a public RPC gets `GRANT EXECUTE … TO
  authenticated`. An internal function gets no grant (the repo does this at
  `20260903035000_shift_protection_auto_expire.sql:44`).
- RPCs return a stable `code` on each refusal. Callers map the `code`, not
  the message text.
- A migration that adds a trigger on `shifts` sets `SET lock_timeout =
  '5s'` first (`20261128120200_log_shift_change_published.sql:90-92`).
- Migration versions: `20261220120000` and up. The latest version on main
  is `20261219120500`.

### D1. Schema

Migration `20261220120000_shift_trade_gaps_schema.sql`:

- `shift_trades.cancel_reason TEXT NULL CHECK (cancel_reason IN ('manager',
  'shift_reassigned'))`, plus `CHECK (cancel_reason IS NULL OR status =
  'cancelled')`. The existing marker `manager_note = 'auto_expired'`
  (`supabase/migrations/20260903035000_shift_protection_auto_expire.sql:17-35`)
  stays as it is. We do not backfill it.
- `staffing_settings.trade_position_mode` and
  `staffing_settings.trade_overtime_mode`: `TEXT NOT NULL DEFAULT 'off'
  CHECK (… IN ('off','warn','block'))`. This copies the existing mode
  columns (`supabase/migrations/20260903034500_shift_protection_settings.sql:15-37`).
- `get_shift_protection_settings` returns the two new keys in its object
  and in its no-row fallback
  (`supabase/migrations/20260903034600_shift_protection_read_rpcs.sql:43-51, 60-68`).
  Employees read the settings through it.
- New table `shift_trade_pickup_refusals`. It keeps one row for each
  trade and employee: a new refusal replaces the old one. So the table
  cannot grow from a repeated tap.

  | Column | Type |
  |---|---|
  | `id` | `uuid` PK default `gen_random_uuid()` |
  | `restaurant_id` | `uuid NOT NULL` FK `restaurants` ON DELETE CASCADE |
  | `trade_id` | `uuid NOT NULL` FK `shift_trades` ON DELETE CASCADE |
  | `employee_id` | `uuid NOT NULL` FK `employees` ON DELETE CASCADE |
  | `reasons` | `jsonb NOT NULL` — array of `{rule, mode, message}` |
  | `attempts` | `int NOT NULL DEFAULT 1` |
  | `created_at` | `timestamptz NOT NULL DEFAULT now()` |
  | `updated_at` | `timestamptz NOT NULL DEFAULT now()` |

  `UNIQUE (trade_id, employee_id)`. Index `(trade_id, updated_at DESC)`
  and index `(employee_id)` (the RLS policy and the FK cascade use it).
  RLS on. One SELECT policy for `user_has_capability(restaurant_id,
  'edit:scheduling')` (the gate of the manager trade policies at
  `supabase/migrations/20260821120000_trade_approval_area_grant.sql:272-298`).
  One SELECT policy for the employee's own rows. `REVOKE INSERT, UPDATE,
  DELETE … FROM anon, authenticated` (the pattern at
  `20260804120000_review_funnel_service_role_grants.sql:15-24`). Only
  SECURITY DEFINER functions write.

  The refusal row must survive the refusal. The accept RPC returns
  `{success:false}` and does not raise, so the upsert commits.

### D2. Pickup findings

**D2a. Rule function.** New SQL function
`shift_trade_pickup_findings(p_trade_id uuid, p_employee_id uuid,
p_include_deadline boolean DEFAULT true) RETURNS jsonb`. It is internal (no
EXECUTE grant, D0). It returns an array of `{rule, mode, message}`. Rules:

| Rule | Mode | Condition | Message |
|---|---|---|---|
| `shift_reassigned` | block (always) | `shifts.employee_id IS DISTINCT FROM offered_by_employee_id` | "This shift now belongs to another employee." |
| `overlap` | block (always) | today's overlap check (`20260903034800_…:275-290`) | "You already have a shift scheduled during this time" (today's text) |
| `trade_deadline` | setting | today's deadline check (`:262-273`); skipped when `p_include_deadline` is false | today's text |
| `position_mismatch` | setting | `shifts.position IS NOT NULL` and the employee position is not equal, case and outer spaces ignored | "This shift is for {shift position}. Your position is {employee position}." |
| `weekly_overtime` | setting | not `is_exempt`, and week minutes + shift minutes > threshold minutes | "This shift takes you to {h} h this week. The overtime limit is {t} h." |

The function does not apply the `edit:scheduling` exemption. The caller
does (D3).

Overtime details:

- Threshold minutes = `overtime_rules.weekly_threshold_hours * 60` for the
  restaurant. The column is NUMERIC
  (`supabase/migrations/20260221200000_create_overtime_rules.sql:5`). It is
  40 h when no row exists.
- Exempt employees skip the rule
  (`supabase/migrations/20260221200002_add_employee_exempt_status.sql:3`).
- The restaurant zone uses the fallback at
  `20260903034900_shift_protection_triggers.sql:126-132`. The week start is
  `date_trunc('week', start_time AT TIME ZONE tz) AT TIME ZONE tz`. That is
  Monday, the same as `WEEK_STARTS_ON = 1`
  (`supabase/functions/_shared/labor/dateConfig.ts:8`). A shift counts in
  the week of its start time.
- Week minutes count the employee's shifts in that week with `status <>
  'cancelled'`. Other scheduling hour counts use the same rule
  (`supabase/functions/_shared/shiftConflictFlags.ts:99`). So completed
  shifts earlier in the week count.
- Shift minutes = `GREATEST(0, (end − start) in minutes −
  COALESCE(break_duration, 0))`. `break_duration` is INTEGER minutes and
  can be NULL (`20251114100000_create_scheduling_tables.sql:24`).
- The finding is `>`, not `>=`: exactly 40 h is not overtime.

**D2b. Manager read RPC.** `get_trade_pickup_refusals(p_trade_ids uuid[],
p_per_trade int DEFAULT 5) RETURNS TABLE (trade_id, employee_id,
employee_name, reasons, attempts, updated_at)`. It checks
`edit:scheduling` for each row's restaurant. It returns the newest
`p_per_trade` rows for each trade (`row_number() OVER (PARTITION BY
trade_id ORDER BY updated_at DESC)`). Maximum 200 ids. Granted to
`authenticated`.

**D2c. Employee read RPC.** `get_my_trade_pickup_findings(p_trade_ids
uuid[]) RETURNS TABLE (trade_id uuid, findings jsonb)`. Granted to
`authenticated`. Maximum 100 ids.

- It returns a row only for a trade that the caller can see: status
  `open`, and `target_employee_id IS NULL` or the target is the caller's
  employee row. So a directed trade does not leak its position.
- It finds the caller's employee row in each trade's restaurant.
- It calls D2a with `p_include_deadline = false`. The client keeps the
  deadline rule, live with `nowTick` (D10).
- It reads the settings and the overtime threshold once for each
  restaurant, not once for each trade.

### D3. Accept

`accept_shift_trade`, same signature. Changes:

1. Read the trade with no lock. Do the "act as yourself" check on that
   read, before any lock. So a caller cannot lock a row of another tenant.
2. `SELECT … FROM shifts WHERE id = <offered_shift_id> FOR SHARE`. Then
   lock the trade `FOR UPDATE`. This is the lock order of a reassign: the
   shift row, then the trade row (§4). After the trade lock, check that
   `offered_shift_id` did not change.
3. Keep the existing checks (directed target, status `open`).
4. Call D2a. Drop a `trade_deadline` block when the caller has
   `edit:scheduling`, as today (`:262-265`). If a block finding is left:
   - Upsert the refusal row (D1) with all findings, `attempts + 1`,
     `updated_at = now()`.
   - Return `{success:false, error:<first block message>,
     code:'pickup_refused', reasons:<all findings>}`.
5. Else set `pending_approval` as today. Return the warn findings as
   `warnings` in the success result.

**Direct table writes.** Today the employee UPDATE policy lets an employee
move an open trade to `pending_approval` with any accepter
(`supabase/migrations/20260104120000_create_shift_trades.sql:95-120`). That
path skips every rule above, and it lets an employee set `cancel_reason`.
The app does not use it: accept and cancel go through SECURITY DEFINER RPCs
(`src/hooks/useShiftTrades.ts:449-459`, `:582-600`;
`20260713010000_harden_accept_shift_trade.sql:264-272`). So the migration
deletes the policy "Employees can update trades they're involved in". The
manager UPDATE policy stays.

**Create.** A trade create reads the holder with no lock today
(`create_shift_trade_for_employee`, `20260821120000_…:189-201`). The
employee INSERT policy has no holder check
(`20260105000000_fix_shift_trades_rls.sql:8-23`). The FK check takes KEY
SHARE, which does not wait for a reassign. So a create can insert a trade
from a holder who lost the shift a moment before (TLA+ `_CreateNoLock`).
Fix:

- `create_shift_trade_for_employee` takes `SELECT … FROM shifts WHERE id
  = … FOR SHARE` before its holder check.
- `shift_protection_trade_guard` on INSERT
  (`20260903034900_shift_protection_triggers.sql:27-86`) takes the same
  `FOR SHARE` lock and raises when `shifts.employee_id IS DISTINCT FROM
  NEW.offered_by_employee_id`. This covers the direct INSERT path.

### D4. Reassign trigger

New trigger function `cancel_trades_of_previous_holder()`:

```sql
CREATE TRIGGER shifts_cancel_trades_of_previous_holder
  AFTER UPDATE OF employee_id ON public.shifts
  FOR EACH ROW
  WHEN (OLD.employee_id IS DISTINCT FROM NEW.employee_id)
  EXECUTE FUNCTION public.cancel_trades_of_previous_holder();
```

The body:

```sql
UPDATE shift_trades
   SET status = 'cancelled', cancel_reason = 'shift_reassigned',
       reviewed_at = now(), reviewed_by = auth.uid(), updated_at = now()
 WHERE offered_shift_id = NEW.id
   AND offered_by_employee_id = OLD.employee_id
   AND status IN ('open', 'pending_approval');
```

`auth.uid()` is NULL on the cron and Sling paths. `reviewed_by` is a
nullable FK (`20260104120000_create_shift_trades.sql:37`), so that is
safe. The lookup uses `idx_shift_trades_offered_shift` (`:57`). The
`WHEN` clause skips a no-op update, for example a Sling upsert with the
same employee.

The writers of `shifts.employee_id` that the trigger covers:

| Writer | Evidence |
|---|---|
| Scheduling page edit | `src/hooks/useValidatedShiftMutations.ts:573, 597` |
| Bulk edit | `src/hooks/useBulkShiftActions.ts:82-86` |
| Shift series edit | `update_shift_series`, `20260815110000_allow_update_locked_shift_series.sql:53, 82` |
| Connector `update_shift` | `mcpScheduleWriteTools.ts:1089-1172` |
| Connector `batch_update_shifts` | `20261207120200_mcp_shift_batch_rpcs.sql:164-174` |
| Connector `swap_shifts` | `20261208140000_mcp_swap_activity_lock.sql:45, 84-87` |
| Sling sync upsert (no JWT) | `20260223100100_sling_sync_rpc.sql:66-68` |
| Approve | D5: the trade is `approved` first, so the trigger skips it |

The week template apply does not write `employee_id`
(`20261217120200_apply_week_template_plan.sql:333-338`). It also refuses a
shift with an active trade (`:259-260`).

The other trigger on `shifts`, `log_shift_changes`
(`20261128120200_log_shift_change_published.sql:95-98`), does not touch
`shift_trades`.

**Notices.** The trigger sends no email. The notifier needs a user JWT
(`supabase/functions/send-shift-trade-notification/index.ts:297`).

- The connector `update_shift` and `batch_update_shifts` confirm paths
  use the trade ids that the preview found (`mcpScheduleWriteTools.ts:637-648`,
  `mcpShiftBatchTools.ts:131-139`). After the write, they read those trades
  and send `withdrawn` for each one now cancelled with
  `shift_reassigned`. This needs no clock compare.
- The batch path sends at most 5 notices at the same time, with one
  overall deadline of 20 s. Today `notifyTrade` runs one at a time with an
  8 s timeout (`mcpShiftBatchTools.ts:62`), and a batch holds up to 50
  shifts (`mcpWebToolLimits.ts:14`).
- The web Scheduling page sends no notice in this change. The manager sees
  the cancel in Trade History (D8).
- The accepter and the offerer see the trade in "My shift trades" (D10).

**Reassign to the accepter.** A manager often moves the shift straight to
the employee who accepted the trade. The trigger then cancels the pending
trade. That is correct (the trade is done another way). But the text must
not say "moved to another employee" to the new holder. Rule, used by the
notifier and by "My shift trades": when the shift holder now equals
`accepted_by_employee_id`, the accepter sees "The shift is now yours." and
the offerer sees "A manager gave this shift to {accepter}."

### D5. Approve

`approve_shift_trade`, same signature. Changes:

1. The capability check stays before any lock.
2. Read `offered_shift_id` with no lock. Lock the shift `FOR UPDATE`. Then
   lock the trade `FOR UPDATE`, and check that `offered_shift_id` did not
   change. Today approve locks the trade first
   (`20260903034800_shift_protection_trade_functions.sql:67-70`) and then
   updates the shift (`:167-171`). It is the only writer that updates
   `shifts.employee_id` while it holds a trade lock.
3. Holder check: if `shifts.employee_id IS DISTINCT FROM
   offered_by_employee_id`, return `{success:false, error:'This shift now
   belongs to another employee.', code:'shift_reassigned'}`. `p_override`
   does not skip it.
4. Add `position_mismatch` and `weekly_overtime` findings for the accepter
   (D2a, warn or block mode) to the existing `policy_warning` list. A
   manager can override them, the same as the other warnings.
5. Write order: first `UPDATE shift_trades SET status = 'approved'`, then
   `UPDATE shifts SET employee_id = accepter`.

### D6. Cleanup of the stranded trades

The trigger migration (after the `CREATE TRIGGER`) ends with one UPDATE:

```sql
UPDATE shift_trades t
   SET status = 'cancelled', cancel_reason = 'shift_reassigned',
       reviewed_at = now(), updated_at = now()
  FROM shifts s
 WHERE s.id = t.offered_shift_id
   AND t.status IN ('open', 'pending_approval')
   AND s.employee_id IS DISTINCT FROM t.offered_by_employee_id;
```

It runs for all restaurants. It is idempotent. The prod count is not known
here (no prod read in this session). Four rows are known from the
connector. The migration sends no email.

### D7. Manager cancel

New RPC `manager_cancel_shift_trade(p_trade_id uuid, p_manager_note text
DEFAULT NULL) RETURNS jsonb`, granted to `authenticated` (D0):

1. `auth.uid()` must not be null.
2. Read the trade `restaurant_id` with no lock. Check
   `user_has_capability(restaurant_id, 'edit:scheduling')` before any lock.
3. The note is `NULLIF(btrim(p_manager_note), '')`, maximum 500 characters.
   The value `auto_expired` is refused (code `invalid_note`), because it is
   the auto-expire marker.
4. Lock the trade `FOR UPDATE`. The status must be `open`. Else return
   `{success:false, error:'Only an open trade can be cancelled.',
   code:'trade_not_open'}`.
5. Set `cancelled`, `cancel_reason = 'manager'`, `reviewed_by =
   auth.uid()`, `reviewed_at = now()`, `manager_note = <note>`.

The RPC locks the trade row only. It does not touch the shift.

**Notifier action `withdrawn`** in
`supabase/functions/send-shift-trade-notification/index.ts:24`:

- It maps to type `shift_trade_cancelled`
  (`supabase/functions/_shared/notificationActionTypes.ts:20-29`). Add it to
  the key type and to `tests/unit/notificationActionTypes.test.ts`.
- The function refuses it with 409 unless the trade has `status =
  'cancelled'` and `cancel_reason IN ('manager','shift_reassigned')`.
  Without this check, any co-worker who can read an open marketplace trade
  (`20260713000000_restrict_directed_shift_trade_visibility.sql:24-45`) can
  send a false "manager removed your trade" message. A manager can read
  the cancelled trade (`20260821120000_…:276-278`).
- Recipients: the offerer, and the accepter if one exists.
- Text for `manager`: "A manager removed your shift trade for {shift} from
  the marketplace. The shift is still yours." It adds the manager note when
  one exists.
- Text for `shift_reassigned`: "Your shift trade for {shift} is cancelled.
  The shift moved to another employee." The accepter rule in D4 replaces
  this text when the accepter got the shift.
- Add a push branch at `index.ts:593-603`. The FCM body at `:616`
  ("Someone wants to trade a shift with you") is wrong for this action, so
  it uses the email title.

### D8. Web: manager views

**Shift Trades tab (`TradeApprovalQueue.tsx`).**

- `OpenTradeCard` (`:1199-1253`) for an active trade gets a "Cancel trade"
  button. Style: `h-9 px-4 rounded-lg text-[13px]`, destructive text. The
  `aria-label` starts with the visible text: "Cancel trade for {offerer} on
  {date}".
- The confirm uses the existing list-level dialog. Extend the
  `ConfirmTarget` union (`:68-71`) with `{ type: 'cancel'; trade }` and
  reuse the `Dialog` at `:616`. It gets an optional note: `<Label
  htmlFor>` "Note to the employee" and `<Textarea maxLength={500}>` with a
  live count (`aria-live="polite"`).
- The action button calls `e.preventDefault()`, the same as
  `AvailableShiftsPage.tsx:648-651`. The dialog closes only in
  `onSuccess`, so the note stays after an error. Both buttons are disabled
  while `isPending`.
- After a cancel, the card unmounts. Focus moves to the next card's Cancel
  button, or to the Open in Marketplace `CollapsibleTrigger` when no card
  is left. Use `onCloseAutoFocus={(e) => e.preventDefault()}` and focus the
  target in `requestAnimationFrame`, the same as the bulk remove
  (`:276-281`).
- New hook `useManagerCancelShiftTrade` in `src/hooks/useShiftTrades.ts`.
  Add `'manager_cancel_shift_trade'` to the `rpc` union (`:107`) and
  `'withdrawn'` to `ShiftTradeNotificationAction` (`:79-84`). On success:
  `invalidateShiftTradeQueries`, call the notifier with `withdrawn`, toast
  "Trade cancelled". On error: toast the RPC error.
- Every date in `OpenTradeCard` uses `formatInstant(…, tz)` with `tz` from
  `useRestaurantClock()` (`src/hooks/useRestaurantClock.ts:41`). Today it
  uses browser-zone `format()` (`:1225-1228, :1248`). The `aria-label` uses
  the same string.
- The card shows the last pickup refusal: "{employee} could not pick this
  up {relative time}: {first message}". The relative time uses
  `formatRelativeTime` (`src/lib/reviews/relativeTime.ts:9`) with the
  existing `nowTick` (`:177-182`). A `<time dateTime>` holds the absolute
  restaurant-zone time.
- When more reasons or earlier refusals exist, a `Collapsible` trigger
  ("{n} more", `aria-expanded`, `aria-controls`) lists them all.
- Data: one RPC call for the list, `get_trade_pickup_refusals(p_trade_ids
  uuid[], p_per_trade int DEFAULT 5)` (D2b). Query key
  `['shift_trade_refusals', restaurantId, sortedIds]`, `staleTime: 30000`.
  While it loads, the card shows no refusal line (no layout shift). On
  error, the section shows "Could not load pickup refusals." and a Retry
  button.
- New elements use semantic tokens only. Do not copy the raw `blue-*`
  classes at `:507-527`. At 375 px the card uses `flex-col sm:flex-row` and
  the meta row uses `flex-wrap`.

**Shift Protection settings.**

- `ShiftProtectionSettingsDialog` gets two `RuleRow`s in the Shift Trades
  section (`src/components/scheduling/ShiftProtectionSettingsDialog.tsx:226-258`):
  "Position match" ("Applies when the shift position is not the employee
  position.") and "Weekly overtime" ("Applies when the shift takes the
  employee past the weekly overtime limit.").
- Add both fields to the draft seed (`:142-151`),
  `ShiftProtectionSettings` and `SHIFT_PROTECTION_DEFAULTS`
  (`src/lib/shiftProtection.ts:10-34`), and the `useStaffingSettings`
  select list (`src/hooks/useStaffingSettings.ts:35`).
- `ProtectionRule` (`src/lib/shiftProtection.ts:42-49`) gets
  `position_mismatch`, `weekly_overtime` and `shift_reassigned`.

**Trade History.** `getTradeHistoryOutcome`
(`src/lib/shiftTradeHistory.ts:54-71`) checks `cancel_reason` before
`manager_note`. It shows "Cancelled by {reviewer}" for `manager` and "Shift
moved to another employee" for `shift_reassigned`, with the time from
`reviewed_at`. A reassign cancel never stays in Open in Marketplace, so
this is the manager's web view of it.

**Scheduling page reassign toast.** Not in this change. The web save path
does not return the cancelled trades. The manager sees the cancel in Trade
History, and the connector preview says it (D9).

### D9. Claude connector

- New tool `cancel_shift_trade(restaurant_id, trade_id, manager_note?)`.
  Gate `EDIT_SCHEDULING`, group `shift_batch`. Add it to
  `WEB_WRITE_TOOL_NAMES` (`mcpWebToolDefs.ts:622-636`) and to the switch in
  `runShiftBatchTool` (`mcpShiftBatchTools.ts:624-646`).
- It copies the `decline_shift_trade` preview/confirm pattern
  (`mcpShiftBatchTools.ts:575-620`). The preview requires `open` (error code
  `TRADE_NOT_OPEN`). The confirm calls `manager_cancel_shift_trade`, then
  `notifyTrade(…, 'withdrawn')`. `checkTradeAnswer`
  (`mcpShiftBatchTools.ts:436-451`) maps the RPC `code`, not the message:
  `trade_not_open` maps to `STALE_PREVIEW`.
- `list_shift_trades` (`mcpShiftBatchTools.ts:379-417`) adds
  `cancel_reason` and `pickup_refusals`. It calls
  `get_trade_pickup_refusals` (D2b) with `p_per_trade = 3`: employee name,
  time in the restaurant zone, attempts, reasons.
- The preview text in `tradeConflict` (`mcpScheduleWriteTools.ts:637-648`)
  and the batch `planPreview` (`mcpShiftBatchTools.ts:131-139`) changes to:
  "the {status} trade {id} is cancelled: the shift moves to another
  employee". The delete text stays.
- The `approve_shift_trade` tool maps the new `shift_reassigned` code to
  the error "This shift now belongs to another employee. The trade is
  cancelled." (by `code`, not by message).
- The confirm of `update_shift` and `batch_update_shifts` sends the
  `withdrawn` notices of D4.

### D10. Employee views

**Findings hook.** New hook `useTradePickupFindings(restaurantId,
employeeId, tradeIds)` calls `get_my_trade_pickup_findings` (D2c).

- Query key `['trade_pickup_findings', restaurantId, employeeId,
  sortedIds]`, `staleTime: 30000`, `refetchOnWindowFocus: true`. The page,
  the Home card and the nav badge share one request.
- The client sends at most the 100 soonest trades.
- Add the key to `invalidateShiftTradeQueries` (`useShiftTrades.ts:135-139`).

**Pickup screen (`AvailableShiftsPage`).** It builds its list from
`useAvailableShifts` → `useMarketplaceTrades`
(`src/hooks/useAvailableShifts.ts:79`), not from `selectClaimableTrades`.

- The memoized `TradeCard` (`AvailableShiftsPage.tsx:100-226`) gets a
  `findings` prop. The array comes from React Query data (stable
  reference). Add `prev.findings === next.findings` to the comparator
  (`:211-226`). The card gets no new hooks.
- A block finding shows "You can't pick this up: {message}" in a
  `bg-destructive/10 border-destructive/20 text-destructive` note with an
  `id`. The accept button is disabled and has `aria-describedby` on that
  `id`. A block finding takes priority over the "Claim anyway" area branch
  (`:178-189`).
- A warn finding shows in the CLAUDE.md amber panel.
- The deadline rule stays on the client (`tradeDeadlineFinding`, live with
  `nowTick`). The RPC does not return `trade_deadline` (D2c).
- `tradeConfirm` (`:412`) changes to `findings: PolicyFinding[]`. The
  dialog (`:633-665`) opens for any warn finding. Its title changes from
  "Accept this late trade?" to "Accept this trade?". `ShiftProtectionWarning`
  already accepts `messages[]`.

**Refusal toast.** Today `throwIfPolicyBlocked`
(`src/lib/shiftProtection.ts:175-185`) drops `code` and the details.

- Add `reasons?: PolicyFinding[]` to `RpcPolicyResult` (`:163-168`).
- Add `class PickupRefusedError extends Error { reasons }`. Throw it from
  `throwIfPolicyBlocked` when `code === 'pickup_refused'`.
- The hook `onError` (`useShiftTrades.ts:469-475`) lists every reason. On
  `PickupRefusedError` it invalidates the findings key, so the card then
  shows the block reason.
- Delete the page toasts at `AvailableShiftsPage.tsx:419` and `:425`.
  Today a success and a refusal each show two toasts.

**Home card and nav badge (`useClaimableTrades`).**

- `useClaimableTrades` (`src/hooks/useClaimableTrades.ts`) calls
  `useTradePickupFindings`. Its `isLoading` includes the findings load. On
  a findings error with no cached data, it fails closed, the same as
  `protectionFailed` (`:45`).
- `ClaimableOptions` (`src/lib/claimableTrades.ts:28-34`) gets `findings`.
  `selectClaimableTrades` drops a trade with a block finding.

**My shift trades (`MyShiftTradesCard`, on `EmployeeSchedule.tsx:415`).**

- Add `cancel_reason` to the `ShiftTrade` type and to the select list in
  `useMyTradeActivity` (`useShiftTrades.ts:256-271`).
- Extend the `.or()` filter (`:231-233`) with
  `and(status.eq.cancelled,cancel_reason.in.(manager,shift_reassigned))`.
- `getTradeStatusProgress` (`src/lib/tradeStatusProgress.ts:84-109`) and
  `getClaimantTradeStatusLine` (`:116-127`) get branches for the two
  reasons: "Cancelled by a manager" and "Shift moved to another employee".
  Today the claimant line is `''` for `cancelled`, and
  `MyShiftTradesCard.tsx:248-250` renders an empty `<p>`.
- Both functions check `cancel_reason` before `manager_note =
  'auto_expired'` (`tradeStatusProgress.ts:87`).
- `ManagerNote` renders for `cancel_reason = 'manager'` too
  (`MyShiftTradesCard.tsx:223, 251`). Today it renders only for `rejected`.

## 4. Concurrency (TLA+)

`shift_trades.status` has five states and many writers: create, accept,
approve, reject, employee cancel, manager cancel, auto-expire, and the new
trigger. The spec is `specs/tla/shift-trade-reassign/ShiftTradeReassign.tla`.
It models one shift and one trade, with five transactions: a create, a
reassign (with the trigger), an accept, an approve, and a manager cancel.
Row locks are exclusive in the model.

Result (`tlc.sh all specs/tla/shift-trade-reassign`, TLC 1.7.4):

| Config | Switch | Result |
|---|---|---|
| `ShiftTradeReassign.cfg` | planned design | pass, 390 states, no deadlock |
| `_NoTrigger` | no trigger (today) | `NoStrandedTrade` violated |
| `_NoTriggerNoHolderCheck` | no trigger, no holder check (today) | `ApproveMovesOffererShift` violated |
| `_ShiftWriteFirst` | approve moves the shift first (today) | `ApprovedIsNotCancelled` violated |
| `_TradeLockFirst` | accept and approve lock the trade first (today) | deadlock |
| `_CreateNoLock` | the create reads the holder with no lock (today) | `NoStrandedTrade` violated |

So the design needs all five parts: the trigger, the holder check, the
"status first" order in approve, the "shift lock first" order in accept and
approve, and the shift lock in the create.

Lock order of the other writers:

- Every other writer of `shifts.employee_id` locks the shift first:
  `mcp_swap_shifts` (`20261208140000_mcp_swap_activity_lock.sql:84-87`),
  `mcp_batch_update_shifts` (`20261207120200_mcp_shift_batch_rpcs.sql:135-138`).
  Only today's approve updates the shift while it holds a trade lock, and
  D5 changes that.
- `mcp_swap_shifts` takes advisory locks on employees before the shift
  rows (`20261208140000_…:76-81`). Accept and approve take no advisory
  lock (`20260903034800_shift_protection_trade_functions.sql:36-185,
  194-302`). So no cycle comes from it.
- `manager_cancel_shift_trade` (D7), `reject_shift_trade`
  (`20260821120000_trade_approval_area_grant.sql:123-127`),
  `cancel_shift_trade` (`20260713010000_harden_accept_shift_trade.sql:277-280`)
  and `expire_stale_shift_trades` (`20260903035000_…:26-35`; its `UPDATE …
  FROM shifts` does not lock the shift rows) lock the trade row only. They
  never wait for a shift row while they hold a trade row.

## 5. Tests

- pgTAP `supabase/tests/76_shift_trade_gaps.test.sql`:
  - The trigger cancels open and pending trades of the old holder only.
  - The trigger fires for `update_shift_series` and for a Sling `ON
    CONFLICT DO UPDATE` with no JWT. It does not fire for a no-op update.
  - Approve does not trip the trigger. Approve refuses a stranded trade,
    even with `p_override`.
  - Accept refuses a stranded trade. The position and overtime rules work
    in each mode. Exempt employee. Exactly 40 h. A NULL break. The Monday
    week edge in the restaurant zone.
  - The refusal row is upserted (one row, `attempts` grows). A manager can
    read it. Another employee cannot.
  - An employee cannot UPDATE `shift_trades` directly (the policy is
    deleted). The INSERT guard refuses a trade from a non-holder.
  - `has_function_privilege('authenticated', 'shift_trade_pickup_findings(uuid,uuid,boolean)',
    'EXECUTE')` is false.
  - `get_my_trade_pickup_findings` returns no row for a directed trade to
    another employee.
  - Manager cancel: capability, status `open` only, empty note stored as
    NULL, `auto_expired` refused.
  - The cleanup UPDATE.
  - Update existing tests that use the deleted employee UPDATE policy
    (for example `16_shift_trades_security.sql`).
- Vitest: `shiftProtection` (types, `PickupRefusedError`), the new hooks,
  `tradeStatusProgress` and `shiftTradeHistory` labels (both reasons, the
  accepter case), `selectClaimableTrades` with findings, the
  `notificationActionTypes` map, the connector tool preview and confirm,
  `checkTradeAnswer` by code, the new preview text, the batch notice limit.
- E2E: a manager cancels an open trade on the Shift Trades tab. Focus
  moves to the next target.

## 6. Out of scope

- A shift that moves to status `cancelled` while it has an open trade.
- Email and a toast from the web Scheduling page reassign.
- Manager notifications about a refusal.

## 7. Design review log (revision 2)

Two reviewers read revision 1 (commit `11a548cd`). All findings are folded
in. The main changes:

- Supabase review: REVOKE on the internal findings function (D0, D2a).
  Correct list of `employee_id` writers (D4). Delete the employee UPDATE
  policy, which skipped every accept rule (D3). Lock the shift in the
  create (D3, new TLA+ action). Text for a reassign to the accepter (D4).
  The notifier refuses a false `withdrawn` (D7). Notices use the preview
  trade ids and a limit of 5 at the same time (D4). One refusal row for
  each trade and employee (D1). Overtime definitions (D2a).
- Frontend review: the refusal reasons reach the toast through
  `PickupRefusedError`, and the duplicate toasts go (D10). Cancel reasons
  show in "My shift trades" and Trade History (D8, D10). The memoized
  `TradeCard` comparator gets `findings` (D10). The findings feed both the
  pickup page and `useClaimableTrades` (D10). One RPC call loads the
  refusals for the list (D2b, D8). Dialog focus, pending state and time
  zone rules (D8). The settings read RPC returns the new modes (D1).
