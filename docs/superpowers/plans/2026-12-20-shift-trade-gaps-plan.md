# Shift Trade Gaps Implementation Plan

> **For agentic workers:** Steps use checkbox (`- [ ]`) syntax. In this repository, Phases 4–9 run through the Workflow tool with `scriptPath` `<repo-root>/.claude/workflows/dev-build-and-ship.js`.

**Goal:** Let a manager cancel an open trade (web and connector). Cancel the trades of the old holder when a shift moves. Tell the employee and the manager why a pickup fails.

**Architecture:** A trigger on `shifts` cancels the trades of the previous holder. Accept, approve and create lock the shift row first and check the holder. One SQL rule function makes the pickup findings. Accept saves a refusal row. Two read RPCs feed the manager card, the connector and the employee pages.

**Tech Stack:** PostgreSQL (Supabase migrations, pgTAP), Deno edge functions, React 18 + TypeScript, React Query, Vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-20-shift-trade-gaps-design.md` (revision 2). Item numbers (D0–D10) refer to it. TLA+: `specs/tla/shift-trade-reassign/`.

## Global Constraints

- All text (comments, commit messages, UI copy) is STE-aligned English.
- Migrations in task order: `20261220120000` … `20261220120400`. Each file has its own version.
- D0 rules for every SQL object: `SECURITY DEFINER`, `SET search_path = public, pg_temp`, `REVOKE ALL … FROM PUBLIC, anon, authenticated`, then `GRANT EXECUTE … TO authenticated` only for a public RPC.
- RPC refusals return `{success:false, error, code}`. Codes: `pickup_refused`, `shift_reassigned`, `trade_not_open`, `invalid_note`. Callers map `code`, never the message text.
- Lock order everywhere: the shift row, then the trade row. Never update `shifts.employee_id` while you hold a trade row lock.
- `cancel_reason` comes before `manager_note = 'auto_expired'` in every label function.
- UI: semantic tokens only. Do not copy the raw `blue-*` classes in `TradeApprovalQueue.tsx:507-527`. Restaurant time zone for every date (`formatInstant` + `useRestaurantClock().tz`).
- React Query: `staleTime: 30000`, `refetchOnWindowFocus: true`. Use `invalidateShiftTradeQueries` (`src/hooks/useShiftTrades.ts:135-139`); add the new keys to it.
- Do not put employee names from production into code, tests or docs.
- Stage files by explicit path. Never `git add -A`. Never commit `.env.local` or the local `supabase/config.toml` change.
- Regenerate types after the SQL tasks (`/sync-types`): `src/integrations/supabase/types.ts`, `src/types/supabase.ts`.
- Local limit: edge-runtime is excluded from the local stack. E2E specs that call `/functions/v1/*` fail locally. CI runs them.

## Review Focus

1. **A shift moves while its trade is open or pending.** The trade is cancelled with `shift_reassigned`, on every writer (D4 table). Pinned in Task 4.
2. **A stranded trade cannot be accepted or approved,** even with `p_override`. Pinned in Task 3.
3. **No deadlock between a reassign and accept or approve.** Lock order shift → trade. Pinned in Task 3 and the TLA+ model.
4. **An employee cannot skip the accept rules with a direct table write.** The employee UPDATE policy is deleted. The INSERT guard checks the holder. Pinned in Task 3.
5. **A co-worker cannot send a false `withdrawn` notice.** Pinned in Task 7.
6. **The internal findings function is not callable by `authenticated`.** Pinned in Task 2.
7. **A reassign to the accepter says "The shift is now yours."** Pinned in Tasks 7 and 9.

---

### Task 1: Schema (D1)

**Files:**
- Create: `supabase/migrations/20261220120000_shift_trade_gaps_schema.sql`
- Test: `supabase/tests/76_shift_trade_gaps.test.sql` (schema part)

**Produces:** `shift_trades.cancel_reason` with both CHECKs; `staffing_settings.trade_position_mode`, `trade_overtime_mode`; table `shift_trade_pickup_refusals` (D1 columns, `UNIQUE (trade_id, employee_id)`, two indexes, RLS, two SELECT policies, write REVOKE); `get_shift_protection_settings` returns the two new keys (object and no-row fallback).

- [ ] **Step 1:** Write failing pgTAP: `has_column` for each new column; `throws_ok` for `cancel_reason = 'x'` (`23514`) and for `cancel_reason = 'manager'` with `status = 'open'` (`23514`); default `'off'` for both modes; RLS on the new table (manager sees a row, another employee does not, the own employee does); `throws_ok` an INSERT into the table as `authenticated` (`42501`); `get_shift_protection_settings` returns `trade_position_mode` with and without a settings row.
- [ ] **Step 2:** Run `npm run test:db`. Expected: FAIL.
- [ ] **Step 3:** Write the migration. Copy the mode column pattern from `20260903034500_shift_protection_settings.sql:15-37`. Recreate `get_shift_protection_settings` from `20260903034600_shift_protection_read_rpcs.sql` with the two keys.
- [ ] **Step 4:** Run `npm run db:reset && npm run test:db`. Expected: PASS.
- [ ] **Step 5:** Commit.

### Task 2: Findings function and read RPCs (D2a, D2b, D2c)

**Files:**
- Create: `supabase/migrations/20261220120100_shift_trade_pickup_findings.sql`
- Test: `supabase/tests/76_shift_trade_gaps.test.sql` (findings part)

**Produces:** `shift_trade_pickup_findings(uuid, uuid, boolean) → jsonb` (internal); `get_trade_pickup_refusals(uuid[], int) → TABLE(...)`; `get_my_trade_pickup_findings(uuid[]) → TABLE(trade_id uuid, findings jsonb)`.

- [ ] **Step 1:** Write failing pgTAP:
  - Each rule in each mode (`off` gives no finding; `warn` and `block` give the mode).
  - `shift_reassigned` and `overlap` are always `block`.
  - Position: `'Server'` vs `' server '` gives no finding; NULL shift position gives no finding.
  - Overtime: exactly 40 h gives no finding; 40 h + 1 min gives a finding; an exempt employee gives none; a NULL break counts as 0; a `completed` shift earlier in the week counts; a `cancelled` shift does not; a shift on Sunday 23:00 restaurant time is in the earlier week; a threshold of 37.5 from `overtime_rules` works.
  - `p_include_deadline = false` drops `trade_deadline`.
  - `has_function_privilege('authenticated', 'public.shift_trade_pickup_findings(uuid,uuid,boolean)', 'EXECUTE')` is false.
  - `get_my_trade_pickup_findings`: no row for a directed trade to another employee; no row for a non-open trade; more than 100 ids raises.
  - `get_trade_pickup_refusals`: returns at most `p_per_trade` rows for each trade, newest first; returns nothing for a non-manager.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Write the migration. Read the settings and the threshold once for each restaurant in the batch RPC. Use the time zone fallback at `20260903034900_shift_protection_triggers.sql:126-132`.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5:** Commit.

### Task 3: Accept, approve, create, guard, policy (D3, D5)

**Files:**
- Create: `supabase/migrations/20261220120200_shift_trade_holder_checks.sql`
- Modify (tests only if they use the deleted policy): `supabase/tests/16_shift_trades_security.sql` and any other test that does a direct employee UPDATE on `shift_trades`
- Test: `supabase/tests/76_shift_trade_gaps.test.sql` (accept/approve part)

**Produces:** new bodies for `accept_shift_trade`, `approve_shift_trade(UUID,UUID,TEXT,BOOLEAN)`, `create_shift_trade_for_employee`, `shift_protection_trade_guard`; deleted policy "Employees can update trades they're involved in". Signatures do not change.

- [ ] **Step 1:** Write failing pgTAP:
  - Accept of a stranded trade returns `code = 'pickup_refused'` with a `shift_reassigned` reason, and writes one refusal row. A second refused accept updates the same row (`attempts = 2`).
  - Accept with position `block` refuses; with `warn` succeeds and returns `warnings`.
  - A manager who accepts inside the deadline in `block` mode is not refused (today's exemption), but is refused for `position_mismatch` in `block`.
  - Approve of a stranded pending trade returns `code = 'shift_reassigned'`, also with `p_override = true`.
  - Approve adds `position_mismatch` and `weekly_overtime` to `policy_warning`.
  - After a good approve: trade `approved`, `cancel_reason` NULL, shift holder is the accepter.
  - As an employee, a direct `UPDATE shift_trades SET status = 'pending_approval'` changes 0 rows.
  - A direct INSERT of a trade from a non-holder raises.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Write the migration. Start from the current bodies (`20260903034800_shift_protection_trade_functions.sql:36-185, 193-300`; create from `20260821120000_trade_approval_area_grant.sql`; guard from `20260903034900_shift_protection_triggers.sql:27-86`). Follow D3 and D5 step by step: self check before any lock; shift lock, then trade lock; recheck `offered_shift_id`; trade `approved` before the shift update.
- [ ] **Step 4:** Fix the existing tests that used the deleted policy. Run all pgTAP. Expected: PASS.
- [ ] **Step 5:** Commit.

### Task 4: Reassign trigger and cleanup (D4, D6)

**Files:**
- Create: `supabase/migrations/20261220120300_shift_reassign_cancels_trades.sql` (trigger, then the D6 cleanup UPDATE)
- Test: `supabase/tests/76_shift_trade_gaps.test.sql` (trigger part)

- [ ] **Step 1:** Write failing pgTAP:
  - A direct `UPDATE shifts SET employee_id` cancels the old holder's `open` and `pending_approval` trades with `shift_reassigned`, `reviewed_at` set.
  - It does not touch a trade from another employee, or an `approved` trade.
  - A no-op update (same employee) cancels nothing.
  - `update_shift_series` and `mcp_batch_update_shifts` and `mcp_swap_shifts` cancel the trade.
  - With no JWT (`SET LOCAL role postgres`, `request.jwt.claims` unset), the trigger works and `reviewed_by` is NULL.
  - The cleanup: seed a stranded trade before the migration logic (call the cleanup statement in the test) and check it is cancelled; a good trade stays `open`.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Write the migration. `SET lock_timeout = '5s'` before `CREATE TRIGGER`.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5:** Commit.

### Task 5: Manager cancel RPC (D7)

**Files:**
- Create: `supabase/migrations/20261220120400_manager_cancel_shift_trade.sql`
- Test: `supabase/tests/76_shift_trade_gaps.test.sql` (cancel part)

- [ ] **Step 1:** Write failing pgTAP: a manager cancels an open trade (status, `cancel_reason = 'manager'`, `reviewed_by`, note); a staff user gets a refusal before any lock; a pending trade returns `trade_not_open`; `'  '` stores NULL; `'auto_expired'` returns `invalid_note`; a 600-character note is cut to 500.
- [ ] **Step 2–4:** Run (FAIL), write, run (PASS).
- [ ] **Step 5:** Commit.

### Task 6: Regenerate types

- [ ] Run `/sync-types`. Check `npm run typecheck`. Commit both type files.

### Task 7: Notifier `withdrawn` (D7, D4 accepter text)

**Files:**
- Modify: `supabase/functions/send-shift-trade-notification/index.ts` (action union `:24`, content, recipients `:134-137`, push `:593-603`, FCM body `:616`, a status check)
- Modify: `supabase/functions/_shared/notificationActionTypes.ts`
- Test: `tests/unit/notificationActionTypes.test.ts`, plus a unit test for the pure content builder (extract it if it is not pure)

- [ ] **Step 1:** Write failing tests: `withdrawn` maps to `shift_trade_cancelled`; content for `manager` (with and without a note); content for `shift_reassigned`; the accepter case ("The shift is now yours."); the offerer text for that case; a trade that is still `open` gives 409.
- [ ] **Step 2–4:** Run (FAIL), write, run (PASS).
- [ ] **Step 5:** Commit.

### Task 8: Connector (D9, D4 notices)

**Files:**
- Modify: `supabase/functions/_shared/mcpShiftBatchTools.ts` (new `cancelShiftTrade`, switch `:624-646`, `checkTradeAnswer` by code `:436-451`, `listShiftTrades` `:379-417`, `planPreview` text `:131-139`, batch notices with a limit of 5 and a 20 s deadline)
- Modify: `supabase/functions/_shared/mcpScheduleWriteTools.ts` (`tradeConflict` `:637-648`, `update_shift` confirm notices)
- Modify: `supabase/functions/_shared/mcpWebToolDefs.ts` (def, gate, `WEB_WRITE_TOOL_NAMES`)
- Check: `supabase/functions/ai-execute-tool` and `tools-registry.ts` (no change expected: `decline_shift_trade` is not there)
- Test: the existing connector test files for these modules in `tests/unit/`

- [ ] **Step 1:** Write failing tests: preview of an open trade returns rows with `rowStamp` and the trade view; preview of a pending trade returns `TRADE_NOT_OPEN`; confirm calls `manager_cancel_shift_trade` with the note and then `notifyTrade('withdrawn')`; `trade_not_open` maps to `STALE_PREVIEW`; `shift_reassigned` from approve maps to the D9 text; the new preview text for an employee change; the delete text does not change; `list_shift_trades` returns `cancel_reason` and `pickup_refusals`; the batch sends at most 5 notices at the same time.
- [ ] **Step 2–4:** Run (FAIL), write, run (PASS).
- [ ] **Step 5:** Commit.

### Task 9: Frontend libraries (D8, D10)

**Files:**
- Modify: `src/lib/shiftProtection.ts` (settings fields, defaults, `ProtectionRule`, `RpcPolicyResult.reasons`, `PickupRefusedError`, `throwIfPolicyBlocked`)
- Modify: `src/lib/tradeStatusProgress.ts`, `src/lib/shiftTradeHistory.ts`, `src/lib/claimableTrades.ts`
- Test: matching files in `tests/unit/`

- [ ] **Step 1:** Write failing tests: `throwIfPolicyBlocked` throws `PickupRefusedError` with `reasons` for `pickup_refused`; labels for both cancel reasons, for the accepter case, and a `manager_note = 'auto_expired'` with `cancel_reason = 'manager'` shows the manager label; `selectClaimableTrades` drops a trade with a block finding and keeps one with a warn finding.
- [ ] **Step 2–4:** Run (FAIL), write, run (PASS).
- [ ] **Step 5:** Commit.

### Task 10: Hooks (D8, D10)

**Files:**
- Modify: `src/hooks/useShiftTrades.ts` (`useManagerCancelShiftTrade`, `rpc` union, `ShiftTradeNotificationAction`, `invalidateShiftTradeQueries`, `useMyTradeActivity` select and filter, accept `onError` lists reasons and invalidates findings)
- Create: `src/hooks/useTradePickupFindings.ts`, `src/hooks/useTradePickupRefusals.ts`
- Modify: `src/hooks/useClaimableTrades.ts`, `src/hooks/useStaffingSettings.ts`
- Test: `tests/unit/` hook tests

- [ ] **Step 1:** Write failing tests: the cancel hook calls the RPC and the notifier and invalidates; the findings hook key is sorted and shared; `useClaimableTrades` is loading until findings load and fails closed on a findings error; the activity filter includes the two cancel reasons; the accept error toast lists every reason.
- [ ] **Step 2–4:** Run (FAIL), write, run (PASS).
- [ ] **Step 5:** Commit.

### Task 11: Manager UI (D8)

**Files:**
- Modify: `src/components/schedule/TradeApprovalQueue.tsx` (`OpenTradeCard` `:1199-1253`, `ConfirmTarget` `:68-71`, dialog `:616`, refusal line and collapsible, focus after cancel, restaurant time zone)
- Modify: `src/components/scheduling/ShiftProtectionSettingsDialog.tsx` (two `RuleRow`s in `:226-258`, draft seed `:142-151`)

- [ ] **Step 1:** Build to D8. Check the loading, error and empty states of the refusal line. Check 375 px width.
- [ ] **Step 2:** Run `npm run typecheck && npm run lint && npm run test`.
- [ ] **Step 3:** Commit.

### Task 12: Employee UI (D10)

**Files:**
- Modify: `src/pages/AvailableShiftsPage.tsx` (`TradeCard` `:100-226` and comparator `:211-226`, block note with `aria-describedby`, `tradeConfirm` to `findings[]`, dialog title, delete the page toasts `:419` and `:425`)
- Modify: `src/components/schedule/MyShiftTradesCard.tsx` (`ManagerNote` for `cancel_reason = 'manager'`, no empty `<p>`)

- [ ] **Step 1:** Build to D10.
- [ ] **Step 2:** Run `npm run typecheck && npm run lint && npm run test`.
- [ ] **Step 3:** Commit.

### Task 13: E2E

**Files:**
- Create: `tests/e2e/shift-trade-manager-cancel.spec.ts`

- [ ] **Step 1:** Seed a manager, two employees and an open trade with `e2e-supabase` helpers. Open the Shift Trades tab. Click "Cancel trade". Type a note. Confirm. Check the card is gone, the toast shows, and focus moves to the next target. Use `getByRole` selectors.
- [ ] **Step 2:** Run with `npx playwright test tests/e2e/shift-trade-manager-cancel.spec.ts --reporter=line --trace off`. The notifier call fails locally (no edge-runtime). The test must not depend on it.
- [ ] **Step 3:** Commit.

### Task 14: Full verification

- [ ] Run `npm run typecheck`, `npm run lint`, `npm run test`, `npm run test:db`, `npm run build`, and `.claude/skills/run-tla/tlc.sh all specs/tla`. All pass.
