# Punch reminders, and the software factory that ships them

Date: 2026-12-24. Status: design, revision 2 (after the builder check). Branch: `feature/punch-reminders`.
Text is STE-aligned (ASD-STE100), not certified.

Each decision has a label. **[Owner]** = the owner said it. **[Proposal]** = a
call by the author that the owner can change.

## 1. Intent

**The product outcome.** Employees forget to clock out, and some clock in late.
The hours are then wrong until a person corrects them. A reminder at the
correct moment prevents the correction.

**The process outcome.** This feature is the test of a software factory. The
owner agrees on the outcome. Claude builds, merges, releases, measures and
demonstrates it, with no technical input from the owner. After the test, the
lessons become one skill. **[Owner]**

### Evidence (production, one restaurant, 60 days before 2026-12-24)

| Fact | Value |
|---|---|
| Clock-outs | 545 |
| Clock-outs entered more than 2 hours after the punch time | 34 |
| Of these 34: on a published shift / on a draft shift | 15 / 19 |
| Published shifts (published use starts about 2026-12-01) | 166 |
| Published shifts with no clock-in | 16 |
| Published shifts with a clock-in more than 15 minutes late | 19 |
| Employees on those shifts with a push subscription | 4 of 17 |
| Active employees with an email address | 19 of 19 |
| Punches that the employee made with their own login | 1,048 of 1,090 |
| Punches from the kiosk | 2 |
| Published shifts that start with an old open punch (under 16 hours) | 2 of 168 |

The 19 draft cases are all before the restaurant started to publish. Since
then, each late entry matches a published shift.

In 20 of the late clock-outs, a staff member clocked out late and someone
changed the time afterwards. So a late entry is the sign of a forgotten
clock-out.

## 2. Goals, non-goals, anti-goals

Goals:

1. Tell the employee when they did not clock in. **[Owner]**
2. Tell the managers about the same late clock-in. **[Owner]**
3. Tell the employee when their shift ended and they are still clocked in.
   **[Owner]**
4. Show with an SLO in Grafana that the reminders arrive. **[Owner]**
5. Make one skill that runs this full process again. **[Owner]**

Non-goals for this version **[Proposal]**:

- No automatic clock-out. The system never writes a punch.
- No SMS. It needs a provider, a cost decision and consent.
- No reminder without a published shift. The employee did not see a draft.
- No clock-out copy to the managers. The owner asked for the employee only.
- No repeat of a reminder. Measure the effect of one first.

Anti-goals:

- A message that blames a person who works late with permission.
- Two messages for the same event.
- A message to a person who has time off or who gave the shift away.

## 3. What each person gets

| Kind | To | When | Channels |
|---|---|---|---|
| `clock_in_employee` | Employee | 5 minutes after the start | Push and email |
| `clock_in_manager` | Managers | 15 minutes after the start | Push and email |
| `clock_out_employee` | Employee | 10 minutes after the end | Push and email |

The times are **[Proposal]**. In the data, 113 of the 156 shifts with a
clock-out had it within 5 minutes of the end. So 10 minutes does not disturb
most people.

Text (English, times in the restaurant time zone):

```text
To the employee, clock-in
  Did you clock in?
  Your shift started at 4:00 PM. We have no clock-in for you.
  Clock in when you are at work.
  [Clock in]                                   -> /employee/clock

To the employee, clock-in, with an old punch still open
  Your last shift is still open
  Clock out of it, then clock in for your 9:00 AM shift.
  Ask your manager to correct the last clock-out time.
  [Open the time clock]                        -> /employee/clock

To the managers, clock-in
  Maria has not clocked in
  The shift started at 4:00 PM, 15 minutes ago.
  [See time punches]                           -> /time-punches

To the employee, clock-out
  You are still clocked in
  Your shift ended at 10:00 PM. Clock out when you finish.
  If you already left, clock out now and ask your manager
  to correct the time.
  [Clock out]                                  -> /employee/clock
```

The last text matters. A clock-out from home records the time of the tap, not
the time that the work ended. The manager must correct it.

**Clock-in from home.** This restaurant has the location check on `warn`. A
person who is not at work gets a warning, but can still clock in. The reminder
does not change that rule. The text says "when you are at work".

**Quiet hours do not apply.** Shifts end at night, and the message is about the
present moment. The trade reminders stop from 22:00 to 08:00; these do not.

**Reach.** Only 4 of 17 employees get push today. Email reaches all of them,
but a person at work can miss it. So the clock page also shows the existing
`EnableNotificationsBanner`. Today only `src/pages/EmployeePortal.tsx:408`
shows it. **[Proposal]** The banner keeps its default text. It promises no
clock reminder, because the release mode is off.

**Links.** Each push and email link adds `select_restaurant=<restaurant_id>`.
The app then opens the restaurant of the shift.

**Settings.** Two new notification types appear in Settings → Notifications:
`late_clock_in` and `missed_clock_out`. A manager can turn off push or email for
each one. `late_clock_in` covers the employee and the manager message.

## 4. Business rules

"Clocked in" means that the last punch of the employee is not a `clock_out` and
the last `clock_in` is less than 16 hours old. The 16 hours match the open shift
limit in `supabase/functions/_shared/mcpAttendanceReports.ts`.

All kinds need these conditions:

- The shift is published, and its status is `scheduled` or `confirmed`.
- The employee is active and is the present holder of the shift.
- No approved time off covers the shift date in the restaurant time zone.

**Clock-in is due** when the person is not clocked in and has no `clock_in`
from 2 hours before the start. A person who clocked in and left early gets no
reminder. A `clock_in` of an earlier shift does not count when its `clock_out`
is not after this start. A `clock_in` in the last 15 minutes of a shift, or
later, is for the next shift.

**An old open punch does not count.** A person can forget to clock out at night
and start again in the morning. The open punch is old when its published shift
ended more than 60 minutes before this shift starts. The person is then not
clocked in for this shift. The reminder uses the text for an open punch.

**Clock-out is due** when the person is clocked in, the `clock_in` is before the
shift end, and no other published shift of that person starts less than 60
minutes after the end. Back-to-back shifts thus give one reminder, after the
last shift.

**Late work of the system.** A reminder that is more than 60 minutes past its
time is not sent. After an outage, old messages do not go out.

**One message.** Each (shift, employee, kind) gets one message at most. If a
manager moves the shift time after the message, no second message goes out.

**Offline punches.** `src/utils/offlineQueue.ts` can send a punch late. The
server cannot know about it, so a wrong reminder is possible. Only the kiosk
(`src/pages/KioskMode.tsx`) uses this queue. The text says
"We have no clock-in for you", which stays true.

**One restaurant.** The rules read only the shifts, punches and time off of the
restaurant of the shift.

**Known limits.** A manager can delete a shift and then make it again. The new
shift has a new id, so the employee can get a second message. An employee can
clock in during the last 15 minutes of a single shift. That shift then gets no
clock-out reminder.

**Why not `matchShifts`. That function pairs punches with shifts for a past
date range. This job needs the state at one moment. A shared test table checks
that the two agree on the cases that both cover.

## 5. Approaches

| | A. Copy the trade reminder pattern (chosen) | B. Trigger or timer in the app | C. Full SQL job |
|---|---|---|---|
| How | Cron calls an edge function each 5 minutes | The employee app sets a local timer | Cron and SQL send the messages |
| For | Proven in production; claim before send; has a TLA+ model | No server job | Fewer parts |
| Against | A reminder can be up to 5 minutes late | Fails when the app is closed, which is the usual case | Web push and email code exist only in edge functions |

The owner gave the technical decisions to Claude. Approach A reuses the most
code and has the smallest risk.

## 6. Technical design

### 6.1 Database (one additive migration)

- `punch_reminders`: the ledger. Columns: `id`, `restaurant_id`, `shift_id`,
  `employee_id`, `kind`, `mode` (`record` or `on`), `due_at`, `claimed_at`,
  `outcome` (`claimed`, `recorded`, `sent`, `no_channel`, `failed`, `held`),
  `finished_at`. `UNIQUE (shift_id, employee_id, kind)`. RLS on, no policy,
  `service_role` only.
- `feature_releases`: the release control, for all future features. Columns:
  `feature_key`, `restaurant_id` (null = all restaurants), `mode` (`off`,
  `record`, `on`), `updated_at`. A restaurant row wins over the null row. No row
  means `off`. RLS on, no policy, `service_role` only.
- `feature_release_mode(p_key, p_restaurant_id)`: returns the mode.
- `get_punch_reminder_candidates(p_now, p_limit, cursor)`: applies section 4. It
  ignores punches with `created_at > p_now`, so it can also run on past moments.
- `claim_punch_reminder(...)`: inserts the ledger row with
  `ON CONFLICT DO NOTHING`. In the same statement it checks section 4 and the
  release mode again. It sees all visible punches, also a punch with
  `created_at > p_now`, because the worker takes `p_now` before the claim. It
  returns the data that it checked, and the worker writes the message from it.
- `finish_punch_reminder(p_id, p_outcome)`.
- `punch_reminder_health(p_now)`: see 6.3.
- `dispatch_punch_reminders()` and a cron job, `*/5 * * * *`.
- The CHECK on `notification_channel_settings` gets the two new types.

Every function sets `search_path`, revokes from `PUBLIC`, `anon` and
`authenticated`, and grants to `service_role`. Reuse `safe_restaurant_tz` and
the manager roles from `20260925120000_shift_trade_reminders.sql`.

### 6.2 Worker

`supabase/functions/punch-reminders/index.ts` is a thin entry file, as in
`shift-trade-reminders`. `_shared/punchRemindersHandler.ts` has the logic with
injected dependencies. `_shared/punchReminderContent.ts` has the text.

Order for each candidate: time budget check → read push targets → claim → stop
here in `record` mode → channel check → send → finish. A crash after the claim
loses one reminder. A crash never sends two.

**Storm guard.** More than 20 candidates for one restaurant in one run get the
outcome `held` and no message. The health check then fails.

**Send failures.** A push can fail with no error: a refused send, a failed
subscription read or missing VAPID keys. The row then gets `failed`, unless the
email succeeds. A user with no device and a stale subscription are not
failures. Resend can reject an email address with HTTP 400 or 422. That is
`no_channel`. All other email errors are failures.

Logs contain counts and ids only. They never contain a name or an email address.

### 6.3 SLO

Grafana has no data source that can read this database. So Grafana checks a
public endpoint, `punch-reminders-health`, with Synthetic Monitoring. The
endpoint returns 200 or 503 and `{"ok": true|false}`. It returns no counts, ids
or names. It caches the result for 30 seconds.

It returns 503 when, in the last 60 minutes, one of these is true:

- A reminder is more than 10 minutes past its time with no ledger row.
- A ledger row has the outcome `failed` or `held`.
- A row stays at `claimed` for more than 5 minutes.

This check does not depend on the worker. It also fails when the cron job stops.

| SLO | Target | Window |
|---|---|---|
| The health check passes | 99% of checks | 28 days |

An event SLO ("99% of reminders") does not work here. The volume is about 14
reminders each week, so one miss breaks it for the full window.

One alert goes out when the check fails for 10 minutes. It uses the existing
Grafana contact point. The outcome measure is separate: the count of clock-outs
entered more than 2 hours late, each week. The start value is 15 in the 24 days
from 2026-12-01.

### 6.4 Tests

- TLA+ model `specs/tla/punch-reminders/`, from the trade reminder model. It has
  two workers, a clock-in, a clock-out, a trade, a crash and a mode change.
  Invariants: at most one send for each key; no send in `off` or `record`; no
  claim after the punch is visible. The claim is a separate step after the
  worker takes the time. Two counterfactual configs must fail: one sends before
  the claim, and one claims without the punches that arrive after that time.
- pgTAP: each rule in section 4, the time zones, a shift past midnight, RLS, and
  the default `off`.
- Vitest: the handler, the text and the notification type list.
- Playwright: the settings rows and the banner on the clock page.

## 7. Release

Claude does each step and goes on when the gate passes. If a gate fails, Claude
sets the mode to `off`, fixes the cause and starts the step again.

| Step | Mode | Gate to go on |
|---|---|---|
| 1. Replay | none | The rules run on the last 24 days, read-only. No wrong reminder |
| 2. Record | `record`, all restaurants | 24 hours or more, 5 records or more, health ≥ 99%, no wrong reminder |
| 3. Demo, at the same time as step 2 | `on`, demo restaurant only | Each of the 3 messages arrives once with the correct text |
| 4. First restaurant | `on`, the restaurant with the evidence | 24 hours or more, 5 records or more, health ≥ 99%, no wrong reminder |
| 5. All | `on`, null row | The health check is green. The release is done. The SLO and the daily check continue |

"Wrong" means that the person had already punched before the reminder, and the
server did not know it. Only a kiosk punch that arrived late from the offline
queue proves this. These punches do not prove it:

- A punch that a manager entered or changed later. It is a correction, so the
  reminder was right.
- A late punch by the employee. The reminder was right.

A manager can also enter a punch that the person could not make. That reminder
counts as "not known". Claude lists these cases in the demo. The volume is about
14 each week, so a percentage has no use here. One wrong reminder stops the
release until Claude finds the cause.

**Before a mode change to `on`.** Count the `record` rows for each restaurant
and for each run. The cron job runs each 5 minutes, so group `claimed_at` in
5-minute steps. Record mode does not show the
storm guard. A run with more than 20 rows for one restaurant gets `held` in mode
`on`.

```sql
SELECT restaurant_id,
       date_bin('5 minutes', claimed_at, TIMESTAMPTZ '2000-01-01') AS run,
       count(*)
FROM public.punch_reminders
WHERE mode = 'record'
GROUP BY restaurant_id, run
ORDER BY count(*) DESC;
```

A mode change is a small migration in a PR. The repository then shows each
change, and a cloud session can do it with no database write access. Claude also
rolls back with a migration. A manager can stop the messages immediately in
Settings.

## 8. The factory

The pilot runs the process by hand on top of `/dev`. Afterwards the process
becomes `.claude/skills/factory/SKILL.md`. It **calls** the present skills and
does not copy them. **[Proposal]**

| Stage | Source | New work |
|---|---|---|
| 1. Outcome contract: who, what, SLO, gates | Brainstorming | A one-page template |
| 2. Design, plan, build, review, QA, TLA+ | `/dev`, `run-tla`, `qa` | A business logic and UX check |
| 3. Merge | `/dev` stops at a green PR | Merge rules, see below |
| 4. Release control | none | `feature_releases` |
| 5. Proof in production | none | Health endpoint, SLO, alert |
| 6. Gates and release to all | none | A scheduled cloud session |
| 7. Demo and lessons | `/dev` retrospective | A demo page |

**Merge rules.** Claude merges only when all checks are green, all review
threads are closed, the migration only adds, and the new behavior is `off`.
Claude asks the owner about anything that deletes data, changes money, payroll
or access rules, or costs money.

GitHub cannot check these rules itself. So the factory adds one mandatory check,
`factory-gate`. It runs from the `main` version of its workflow, so a PR cannot
change it. It fails when a migration deletes or changes data, when a new
`feature_releases` row is not `off` or `record`, or when the PR touches the
payroll, access or money paths. A later PR that changes a mode to `on` must
contain the result of the gate in section 7. A PR that fails `factory-gate`
waits for the owner.

**Access.** The gates need read access to production data. In this session,
Claude has it. A cloud session needs the same read-only Supabase connection.
This is not verified. Check it before stage 6. If it is not available, add the
gate numbers to a private report endpoint.

**Continue without the owner.** A run must not need the word "continue".

- The run keeps its state on disk: the plan, the ledger and the commits.
- A fresh agent builds each task. The main session checks the results.
- After a compaction or a crash, the run reads the ledger and starts the next
  open task.
- The run stops only for an owner decision that this document lists, or for a
  permission that the system refuses.
- A test proves this rule before the factory is done. The test stops a run in
  the middle of a task. The run must then finish with no message from the owner.

### What the owner must do once

1. Approve the merge rules for `main`. Today `main` needs 1 review and no green
   check. The proposal is: checks become mandatory, and a PR that obeys the merge
   rules does not need a human review. `factory-gate` replaces the review. Claude asks
   before the first merge.
2. Approve a test employee and test shifts on the demo restaurant (`restaurants.demo` in the release file). The test employee uses the
   email and the phone of the owner, so the owner receives the 3 messages. That
   is the demo. Claude asks before step 3.

## 9. Left to the builder

- File and column details that section 6 does not fix.
- The exact email layout. Use the trade reminder email as the base.
- Whether the health endpoint needs a rate limit in addition to the cache.
- **Check first:** the Synthetic Monitoring check. The Grafana account has the
  permission to create an SLO and a check. But Grafana refused the read of the
  check list through the data source proxy. Nothing is created yet. Try the other
  API routes. If all of them refuse, the owner creates this one check by hand.
