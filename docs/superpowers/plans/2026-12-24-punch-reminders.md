# Punch Reminders Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Remind an employee to clock in and to clock out, and tell the managers when a person does not clock in.

**Architecture:** pg_cron calls an edge function each 5 minutes. The worker reads due reminders from one SQL rule function, claims a ledger row, then sends push and email. A release table keeps the feature `off` until a later PR changes the mode.

**Tech Stack:** Postgres (pg_cron, pg_net, pgTAP), Supabase edge functions (Deno), Vitest, React 18, Playwright, TLA+.

**Spec:** `docs/superpowers/specs/2026-12-24-punch-reminders-design.md`

**Scope:** This plan is PR 1. A second plan covers the `factory` skill, the `factory-gate` check, the Grafana SLO, the replay, the demo and the release steps (spec 7 and 8).

## Global Constraints

- Kinds and times: `clock_in_employee` = start + 5 min; `clock_in_manager` = start + 15 min; `clock_out_employee` = end + 10 min. The cron schedule is `*/5 * * * *`.
- A reminder more than 60 minutes past its time is not sent.
- "Clocked in" = the last punch is not `clock_out` and the last `clock_in` is less than 16 hours old.
- One message at most for each (shift, employee, kind).
- Feature key: `punch_reminders`. No `feature_releases` row means `off`. This PR adds no row.
- The release mode fails closed. An error in the mode check sends nothing.
- Each SQL function sets `search_path = public, pg_temp`, revokes from `PUBLIC, anon, authenticated`, and grants to `service_role`.
- Logs contain counts and ids only. No name and no email address.
- The migration is additive. It drops no table, column or row.
- Text comes from spec section 3, word for word. Semantic color tokens only.
- Copy the shape of the `shift-trade-reminders` files. Import shared helpers. Do not copy a helper body.

## Review Focus

1. Two published shifts with the same times for one person: one clock-in message and one clock-out message, not two and not zero (Task 2).
2. A manager who is also the late employee: they get the employee message only (Task 3).
3. A restaurant with a null or invalid time zone: the reminder still goes out, with a valid time in the text (Tasks 2 and 4).
4. An employee with no login and no email: outcome `no_channel`, and health stays good (Task 5).
5. Push fails and email succeeds: outcome `sent`, not `failed` (Task 5).

## File Structure

| File | Responsibility |
|---|---|
| `specs/tla/punch-reminders/PunchReminders.tla`, `.cfg`, `PunchReminders_SendBeforeClaim.cfg` | Model of claim, send and mode |
| `supabase/migrations/20261224120000_punch_reminders.sql` | Tables, rule function, RPCs, cron |
| `supabase/tests/79_punch_reminder_rules.test.sql` | Section 4 rules and the shared case table |
| `supabase/tests/80_punch_reminder_claim.test.sql` | Schema, RLS, mode, claim, recipients, health, dispatcher |
| `supabase/functions/_shared/punchReminderContent.ts` | Text for push and email |
| `supabase/functions/_shared/punchRemindersHandler.ts` | Worker logic, dependencies injected |
| `supabase/functions/_shared/punchRemindersHealth.ts` | Health response and 30 s cache |
| `supabase/functions/punch-reminders/index.ts`, `punch-reminders-health/index.ts` | Thin entry files |
| `src/lib/notificationTypes.ts`, `_shared/resolveChannels.ts`, `_shared/notificationActionTypes.ts` | Two new types |
| `src/pages/EmployeeClock.tsx` | Banner on the clock page |

---

### Task 1: TLA+ model

**Files:** Create the three files in `specs/tla/punch-reminders/`.

**Interfaces:** Produces the order that Task 5 must follow: Read → Claim (checks mode and punch) → Send → Finish.

- [ ] **Step 1: Write the counterfactual config.** `PunchReminders_SendBeforeClaim.cfg` starts with `\* EXPECT: violation.` and sets `ClaimFirst = FALSE`. `PunchReminders.cfg` sets `ClaimFirst = TRUE`. Both use `Workers = {w1, w2}`.
- [ ] **Step 2: Write the model.** Variables: `mode`, `clockedIn`, `holder`, `ledger`, `pc`, `sends`, `badClaim`, `badSend`. Actions: `Read(w)`, `Claim(w)`, `Send(w)`, `Finish(w)`, `Crash(w)`, `ClockIn`, `ClockOut`, `Trade`, `ChangeMode`. Invariants: `TypeOK`, `AtMostOneSendPerKey` (`sends <= 1` for each key), `NoSendUnlessOnAtClaim`, `NoClaimAfterVisiblePunch`. A mode change after the claim does not stop that one send.
- [ ] **Step 3: Run both configs.** Run: `.claude/skills/run-tla/tlc.sh all specs/tla/punch-reminders`. Expected: the main config passes; `PunchReminders_SendBeforeClaim.cfg` gives the expected violation.
- [ ] **Step 4: Commit** `test(tla): model the punch reminder claim`.

### Task 2: Tables and the rule function

**Files:** Create the migration and `supabase/tests/79_punch_reminder_rules.test.sql`.

**Interfaces — Produces:**
- `punch_reminders`, `feature_releases` (columns in spec 6.1). Two partial unique indexes on `feature_releases`: one for `(feature_key, restaurant_id)`, one for `(feature_key)` where `restaurant_id IS NULL`.
- `feature_release_mode(p_key text, p_restaurant_id uuid) RETURNS text`
- `punch_reminder_due(p_now timestamptz, p_shift_id uuid DEFAULT NULL) RETURNS TABLE (shift_id uuid, restaurant_id uuid, restaurant_name text, employee_id uuid, employee_name text, employee_user_id uuid, employee_email text, kind text, due_at timestamptz, start_time timestamptz, end_time timestamptz, timezone text, has_old_open_punch boolean)`

This function is the only place that holds the section 4 rules. It reads no ledger and no mode. The candidates, claim, health and replay all call it.

- [ ] **Step 1: Write the failing tests.** Use a fixed `p_now`, the namespace `79000000-…` and the time zone `America/Chicago`. Each line is one test:
  - start + 4 min: no row; start + 5: `clock_in_employee` only; start + 15: also `clock_in_manager`; start + 66: no `clock_in_employee`.
  - `clock_in` at start − 119 min: none. `clock_in` then `clock_out` before now: none.
  - Draft shift, `cancelled` shift, inactive employee, approved time off: none. `pending` time off: a row.
  - Time off on the UTC date but not on the local date (shift at 8 PM local): a row.
  - End + 9: none; end + 10: `clock_out_employee`; last punch `break_start`: a row; `clock_in` 16 h old: none; `clock_in` after the shift end: none.
  - Shift past midnight, end 1 AM: a row at 1:10 AM.
  - Next shift starts 59 min after the end: none for the first shift, one for the last. Starts 60 min after: a row for the first.
  - Open punch, its shift ended 61 min before this start: `clock_in_employee` with `has_old_open_punch = true`. Ended 60 min before: none.
  - A punch with `created_at > p_now`: ignored.
  - Review Focus 1: two shifts with equal times give one row for each kind.
  - Review Focus 3: null and `'Not/AZone'` time zones give a row with a valid `timezone`.
- [ ] **Step 2: Add the shared case table.** Put JSON between `$cases$` markers: `[{name, shift:{start,end}, punches:[{type,at}], now, no_show, missing_clock_out}]`. Cases: on time; no punch; no clock-out; clock-in 30 min late; back-to-back. The pgTAP file loops over it. Task 5 reads the same block from this file, so the cases exist once.
- [ ] **Step 3: Run.** `npm run test:db`. Expected: FAIL, function `punch_reminder_due` does not exist.
- [ ] **Step 4: Implement.** `LANGUAGE sql STABLE SECURITY INVOKER`. Limit the scan with `start_time > p_now - interval '26 hours'` so that `idx_shifts_start_time` applies. For equal times, the row with the higher `(end_time, id)` wins. A clock-in reminder also needs `p_now < end_time`.
- [ ] **Step 5: Run.** Expected: PASS.
- [ ] **Step 6: Commit** `feat(db): add the punch reminder rules`.

### Task 3: Claim, recipients, health and cron

**Files:** Modify the migration; create `supabase/tests/80_punch_reminder_claim.test.sql`.

**Interfaces — Produces:**
- `get_punch_reminder_candidates(p_now timestamptz, p_limit int, p_after_due_at timestamptz DEFAULT NULL, p_after_shift_id uuid DEFAULT NULL, p_after_kind text DEFAULT NULL)`: the columns of `punch_reminder_due` plus `mode text`; rows with mode ≠ `off` and no ledger row; order `(due_at, shift_id, kind)`.
- `claim_punch_reminder(p_now timestamptz, p_shift_id uuid, p_employee_id uuid, p_kind text) RETURNS TABLE (id uuid, mode text)`: no row = not claimed. The outcome starts as `claimed` in mode `on` and `recorded` in mode `record`.
- `finish_punch_reminder(p_id uuid, p_outcome text) RETURNS boolean`
- `get_punch_reminder_managers(p_restaurant_id uuid, p_employee_id uuid) RETURNS TABLE (user_id uuid, email text)`, `SECURITY DEFINER`.
- `punch_reminder_health(p_now timestamptz) RETURNS boolean`
- `dispatch_punch_reminders() RETURNS bigint` and the cron job `punch-reminders`.

- [ ] **Step 1: Write the failing tests.**
  - RLS is on for both tables; `authenticated` reads 0 rows or gets a permission error; `authenticated` and `anon` cannot execute any of the new functions.
  - No release row: mode `off` and 0 candidates. Null row `record`: `record`. A restaurant row `off` wins over a null row `on`.
  - First claim returns a row; second claim returns none; claim after a new `clock_in` returns none; claim after a trade returns none for the old holder; claim in `off` returns none.
  - After a claim, a moved shift time gives no second candidate for that key.
  - Review Focus 2: the managers list does not contain the late employee. A deleted user is not in it.
  - Health is false for: a due row 11 min late with no ledger row; `failed`; `held`; `claimed` for 6 min. Health is true for: no rows; `no_channel`; a due row 9 min late; a `failed` row 61 min old; mode `off`.
  - The CHECK accepts `late_clock_in` and `missed_clock_out`, and rejects `nonsense`.
  - The cron job exists with `*/5 * * * *`. With no key, the dispatcher returns NULL.
- [ ] **Step 2: Run** `npm run test:db`. Expected: FAIL.
- [ ] **Step 3: Implement.** The claim is one `INSERT … SELECT … FROM punch_reminder_due(p_now, p_shift_id) … ON CONFLICT DO NOTHING RETURNING`. Copy the dispatcher shape from `20260925120000_shift_trade_reminders.sql:419-472`.
- [ ] **Step 4: Run.** Expected: PASS. Then add the new objects to both generated type files.
- [ ] **Step 5: Commit** `feat(db): add the punch reminder ledger and release control`.

### Task 4: Types and text

**Files:** Modify the three type files in the file table; create `punchReminderContent.ts`. Test: `tests/unit/punchReminderContent.test.ts`, `notificationTypes.test.ts`, `notificationActionTypes.test.ts`.

**Interfaces — Produces:**
- `type PunchReminderKind = 'clock_in_employee' | 'clock_in_manager' | 'clock_out_employee'`
- `PUNCH_REMINDER_TYPE: Record<PunchReminderKind, NotificationType>`: `late_clock_in`, `late_clock_in`, `missed_clock_out`.
- `buildPunchReminder(input: PunchReminderInput, appUrl: string): { push: ReminderPush; email: ReminderEmail }`, where `PunchReminderInput = { kind, shiftId, employeeName, restaurantName, startTime, endTime, timezone, hasOldOpenPunch, minutesLate }`.

- [ ] **Step 1: Write the failing tests.** Check the exact title, body and URL path of the 4 texts in spec section 3. For 21:00Z and `America/Chicago` in December the text has `3:00 PM`. Review Focus 3: time zone `'Not/AZone'` does not throw. The name `<b>Ana</b>` is escaped in the HTML. The email button text matches the spec. The type list has 21 rows, in a new group `Time clock`.
- [ ] **Step 2: Run** `npx vitest run tests/unit/punchReminderContent.test.ts tests/unit/notificationTypes.test.ts tests/unit/notificationActionTypes.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** Labels: `Late clock-in` and `Missed clock-out`. Use `minutesLate` in the manager text: "The shift started at 4:00 PM, 15 minutes ago."
- [ ] **Step 4: Run.** Expected: PASS. **Step 5: Commit** `feat(notifications): add the punch reminder types and text`.

### Task 5: Worker and health endpoint

**Files:** Create the handler, the health module and both entry files; modify `supabase/config.toml`. Test: `tests/unit/punchRemindersHandler.test.ts`, `punchRemindersHealth.test.ts`, `punchReminderMatchShifts.test.ts`.

**Interfaces:**
- Consumes: the RPCs of Task 3 and `buildPunchReminder` of Task 4.
- Produces: `runPunchReminders(deps: PunchReminderDeps): Promise<PunchReminderResult>`; `createHealthResponder(check: () => Promise<boolean>, now: () => number): () => Promise<Response>`. The result has `candidates, claimed, recorded, sent, noChannel, failed, held, deferred, error?`.

- [ ] **Step 1: Write the failing handler tests.**
  - Call order is claim → send → finish. A claim with no row sends nothing.
  - Mode `record`: no channel check, no send, no finish.
  - 21 candidates for one restaurant: all `held`, 0 sends; a second restaurant with 1 candidate still sends.
  - Review Focus 4: no login and no email gives `no_channel`. Both channels off in the settings gives `no_channel`.
  - Review Focus 5: push throws and email succeeds gives `sent`. Both fail gives `failed`.
  - One candidate throws: the next candidate still sends. No time budget: `deferred`, no claim.
  - No log line contains the employee name or an `@`.
- [ ] **Step 2: Write the failing health tests.** `true` → 200 and `{"ok":true}`; `false` → 503 and `{"ok":false}`; an error → 503; two calls in 29 s → 1 check; a call at 31 s → 2 checks.
- [ ] **Step 3: Write the case test.** Read the `$cases$` block from `79_punch_reminder_rules.test.sql`. For each case, `matchShifts` gives the same `no_show` and `missing_clock_out` answers.
- [ ] **Step 4: Run** `npx vitest run tests/unit/punchReminder*`. Expected: FAIL.
- [ ] **Step 5: Implement.** Read all candidate pages first, then count for each restaurant. Reuse the push and email dependency shapes of `shiftTradeRemindersHandler.ts`. In `config.toml`, both functions have `verify_jwt = false`; the worker checks `isServiceRoleBearer`, and the health function accepts `GET` and `HEAD` only.
- [ ] **Step 6: Run.** Expected: PASS. Then run `deno check` on both entry files.
- [ ] **Step 7: Commit** `feat(functions): send the punch reminders`.

### Task 6: Screens

**Files:** Modify `src/pages/EmployeeClock.tsx` and `src/components/EnableNotificationsBanner.tsx`. Test: `tests/unit/EmployeeClock.banner.test.tsx`, `tests/e2e/punch-reminder-settings.spec.ts`.

**Interfaces:** The banner gets one optional prop, `description?: string`. The default text does not change. Clock page text: "Get a reminder when you forget to clock in or out."

- [ ] **Step 1: Write the failing tests.** Unit: the banner is after the header card on the clock page and has the new text; the employee portal text is unchanged. E2E: an owner opens Settings → Notifications, sees `Late clock-in` and `Missed clock-out`, turns the email of one off, reloads, and the switch is still off.
- [ ] **Step 2: Run** the unit test. Expected: FAIL. **Step 3: Implement. Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(clock): offer notifications on the clock page`.

### Task 7: Review and PR

- [ ] **Step 1:** Run `npm run typecheck && npm run lint && npm run test && npm run build && npm run test:db`. Expected: all pass.
- [ ] **Step 2:** Run the `/dev` reviews and simplify. Fix the findings.
- [ ] **Step 3:** Push `feature/punch-reminders` and open the PR. The body says that the feature is `off` for all restaurants.
- [ ] **Step 4:** Get the checks green. Ask the owner before the merge.
