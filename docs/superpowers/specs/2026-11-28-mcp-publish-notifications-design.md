# Design: MCP publish and notification tools

Date: 2026-11-28
Status: Approved 2026-11-28 (UI change: yes; quiet changes: option a)
Text standard: STE-aligned (docs/STE100_STYLE.md)

## Problem

The manager uses the EasyShiftHQ MCP connector to run the schedule. The
manager cannot ask "who got a notification, when, and about what". The
connector has no publish tool. The database does not record who got a
notification.

## Tools to add

| Tool | Kind | Role |
|---|---|---|
| `publish_week(restaurant_id, week_start, notify?, preview?, confirmed?)` | write | owner, manager |
| `get_week_change_log(restaurant_id, week_start)` | read | owner, manager |
| `get_pending_notifications(restaurant_id, week_start?)` | read | owner, manager |

The week is `week_start` to `week_start + 6` days, in restaurant local time.

## Current behavior (cited)

### Publish

- The UI calls the `publish_schedule` RPC, then invokes the edge function
  `notify-schedule-published` (`src/hooks/useSchedulePublish.tsx:269`,
  `:286`). `notify: false` skips the invoke (quiet publish).
- `publish_schedule` flips each draft shift of the week to
  `is_published = true, locked = true`, and inserts one
  `schedule_publications` row
  (`supabase/migrations/20260729120000_publish_schedule_tz_bucketing.sql:93-127`).
  It inserts the row also when it flips zero shifts.
- `notify-schedule-published` reads every published shift of the week
  (`supabase/functions/notify-schedule-published/index.ts:131`). It sends to
  **every** employee with a shift in the week (`:144`), also on a republish
  with no change (`:182`). It records only the boolean
  `schedule_publications.notification_sent` (`:344`). It does not record the
  recipients.

### Edits after publish

- The trigger `log_shift_changes` runs `AFTER UPDATE OR DELETE ON shifts`
  (`supabase/migrations/20251123000000_schedule_publishing.sql:166-167`). It
  writes one `schedule_change_logs` row when `OLD.is_published = true`
  (`:96-163`). The row has `change_type`, `employee_id`, `changed_by`,
  `changed_at`, `before_data`, `after_data`.
- The trigger does not log INSERT. It does not log the publish flip
  (`OLD.is_published = false`).
- `changed_by` is `NOT NULL` (`:29`).
- The UI invokes `notify-shift-changed` with one `changeLogId`, when the
  manager keeps "Notify" checked (`src/hooks/usePublishedShiftGuard.tsx:193`).
- `notify-shift-changed` latches `schedule_change_logs.notified_at`
  (`supabase/functions/notify-shift-changed/index.ts:111`). It derives the
  recipients from the row (`:140`). It clears the latch when nobody gets the
  message (`:287`, `:300`). It does not record the recipients.

### MCP

- The MCP server forwards each tool call, with the user JWT, to
  `ai-execute-tool` (`supabase/functions/mcp/index.ts:75`).
- `ai-execute-tool` dispatches with one `switch (tool_name)`
  (`supabase/functions/ai-execute-tool/index.ts:3879`).
- `WRITE_TOOLS` marks a tool as destructive for MCP
  (`supabase/functions/_shared/tools-registry.ts:944`,
  `supabase/functions/_shared/mcpHandler.ts:33`).
- The preview/confirm pattern: `preview: true` returns the plan,
  `confirmed: true` does the write
  (`supabase/functions/ai-execute-tool/index.ts:3432-3512`).

### Gap

1. No record of recipients. "Who got a notification" has no data.
2. A republish with no change notifies every scheduled employee.
3. Two visible changes have no change-log row. A publish flip has none.
   An open-shift claim INSERTs a shift with `is_published = true`
   (`supabase/migrations/20260721140000_open_shift_claim_authz_guard.sql:316-322`,
   `:442-449`), and the trigger has no INSERT branch.
4. The `updated` branch logs every UPDATE of a published shift and does not
   compare columns (`supabase/migrations/20251123000000_schedule_publishing.sql:117-155`).
   The Sling sync upserts with `updated_at = NOW()` on each match
   (`supabase/migrations/20260223100100_sling_sync_rpc.sql:65-73`).

## Design

### 1. Data (one new migration)

**Table `schedule_notifications`**: one row for each message to one
employee.

| Column | Note |
|---|---|
| `id uuid pk` | Also the provider idempotency key and the push `tag`. |
| `restaurant_id uuid not null` | FK `restaurants` ON DELETE CASCADE, RLS. |
| `employee_id uuid null` | FK `employees` ON DELETE SET NULL, the same rule as `schedule_change_logs.employee_id` (`20251123000000_schedule_publishing.sql:27`). |
| `source text` | `publish` or `shift_change`. |
| `publication_id uuid null` | FK `schedule_publications` ON DELETE SET NULL. |
| `status text` | `claimed`, `sent`, `skipped` (the changes cancel out), `failed`. |
| `uncertain boolean` | `true` for a failure with no provider answer (a timeout). |
| `channels text[]` | The channels that went out. |
| `claimed_at`, `sent_at`, `attempts`, `last_error` | |

`status = 'sent'` when one channel or more went out. `channels` names
them. A failed channel next to a sent one gets no retry.

**Table `schedule_notification_changes`**: the changes in each message.

| Column | Note |
|---|---|
| `notification_id uuid` | FK ON DELETE CASCADE. Index. |
| `change_log_id uuid` | FK `schedule_change_logs` ON DELETE CASCADE. |
| `employee_id uuid` | The recipient. |
| `restaurant_id uuid` | FK ON DELETE CASCADE, RLS. |
| `UNIQUE (change_log_id, employee_id)` | One message per change and employee. |

The change set of a row is fixed at the first claim. A later claim never
adds a pair to an existing row. New pairs go to a new row with a new id. The
other email inputs are not fixed: a retry reads the employee name, the
restaurant name, and the time zone again. When one of them changes between
an uncertain send and its retry, the retry sends a different body under the
same Idempotency-Key. Resend does not send a second email under a used key;
it answers an error. `emailResultToChannel` reads a 409 as uncertain and
another 4xx as a clean failure. The row is already uncertain from the first
send, and a clean failure does not clear that flag. So in both cases the row
goes to `in_doubt` after 60 minutes, not to `gave_up`. The first send can
have arrived, and `get_pending_notifications` shows the row. Storing the
request body on the row, so that a retry sends the same bytes, is a deferred
change (CodeRabbit 4728326931).

**Grants and RLS.** `REVOKE ALL ... FROM PUBLIC, anon, authenticated` on
both tables, then `GRANT SELECT TO authenticated`. The SELECT policy is
`user_has_capability(restaurant_id, 'view:scheduling')`. No write policy.
The template is `supabase/migrations/20260802120000_schedule_retractions.sql:81-83`.

**New columns on `schedule_change_logs`:**

- `shift_date_before date`, `shift_date_after date`: the restaurant local
  date of `before_data.start_time` and `after_data.start_time`. A
  `BEFORE INSERT` trigger on `schedule_change_logs` fills them. So every
  writer gets them: `log_shift_change`, `unpublish_schedule`
  (`20260802120000_schedule_retractions.sql:201-211`), the template cascade
  (`20260805160000_template_cascade_undo_restores_template.sql:260-267`),
  and the cascade undo (`20260804130000_template_hours_cascade.sql:442-444`).
  A date, not a week, so the tools work for any week start day. A shift that
  moves across a week boundary belongs to both weeks.
- `tracked boolean not null default true`. The migration sets `false` on
  every existing row. Only tracked rows can be pending. Old rows show in the
  change log with `notified_at` only. So the first publish after deploy does
  not email old changes.
- Time zone rule: the same as `publish_schedule`, `UTC` when the zone is
  null, empty, or invalid
  (`20260729120000_publish_schedule_tz_bucketing.sql:76-91`). That function
  decides which shifts a week owns.
- Index `(restaurant_id, shift_date_after)` and
  `(restaurant_id, shift_date_before)`.

**Trigger `log_shift_change`** (re-declared in full; only
`20251123000000_schedule_publishing.sql:96-169` defines it):

- Add `SET search_path = public, pg_temp`.
- Change the trigger to `AFTER INSERT OR UPDATE OR DELETE`.
- New `published` branch for INSERT with `NEW.is_published = true`
  (open-shift claims), and for UPDATE with `OLD.is_published = false AND
  NEW.is_published = true` (the publish flip).
- `updated` branch: log only when a column that the employee sees changes.
  The columns are `start_time`, `end_time`, `employee_id`, `position`,
  `break_duration`, `notes`, and a move to or from `status = 'cancelled'`.
  Other status moves (for example a clock-in) are not schedule changes. A
  no-op Sling re-sync then writes no row.
- Keep `deleted` and `unpublished` as they are.

**`changed_by` becomes nullable.** Null means a service-role write. Today
the Sling sync is SECURITY DEFINER and called with the service role
(`supabase/functions/sling-bulk-sync/index.ts:214`), so `auth.uid()` is null
there. A Sling update of a published shift fails the `NOT NULL` check
today. With the column-compare rule, a real Sling change gets a row with
`changed_by = null`. The tool shows it as "System (Sling sync)".
`src/types/scheduling.ts:239` and `src/integrations/supabase/types.ts:6881`
change to `string | null`. The filter `.eq('changed_by', user.id)` in
`src/hooks/usePublishedShiftGuard.tsx:176` stays correct.

**Recipients of a change** (`schedule_change_recipients`):

- the before employee, on the before date, for a `deleted` row and for a
  reassignment, when the employee could see the shift;
- the after employee, on the after date, for a `published` or `updated`
  row, while the shift still exists and is published. A pair for a shift
  that was later deleted as a draft, or unpublished, is void.
- only the latest `published` or `updated` row of a shift. An older row is
  void once a newer row exists: the newer row carries the current state of
  the shift, so the employee gets one message with the current state.
- the before employee also when that employee got no notification for the
  shift. A published shift shows in the employee app, so the employee can
  have seen it, and "Removed" is the safe message. (The hardening review
  asked to skip this case. It is kept on purpose; see "Hardening review
  changes".)
- not a change that the old shift notifier already sent in the deploy gap
  (`notified_at`; `schedule_change_handled_before_ledger`; see "Deploy and
  rollback").
- active employees only. An open shift has no recipient.

**Pending pair.** A tracked row with `change_type IN ('published',
'updated', 'deleted')`, a recipient, and no link row with `status` `sent`
or `skipped`.
The rule uses the change type, not the publish state of the week, so a
per-shift `unpublished` row never becomes pending after a republish.

Exception to the brief's invariant "pending if and only if no sent
notification": a void pair has no sent notification and is not pending.
The newer row of the same shift is pending (or sent) in its place.

**SQL functions** (all take `restaurant_id`):

| Function | Security | Purpose |
|---|---|---|
| `get_schedule_pending_notifications(restaurant, from_date?, to_date?)` | definer, explicit check | Pending pairs. State `pending`, `sending`, `retrying`, `failed`, `gave_up`, or `in_doubt`. |
| `get_schedule_week_change_log(restaurant, from_date, to_date)` | definer, explicit check | Change rows of the range, the actor's profile name (only for a member of the restaurant; no email), the notifications, and the employees still pending. |
| `claim_schedule_notifications(restaurant, from_date, to_date, source, publication_id, change_log_id?)` | definer, service role | Checks that the publication belongs to the restaurant. Locks with `pg_advisory_xact_lock(hashtext('schedule_notifications'), hashtext(restaurant_id::text))`. Takes back eligible rows. Makes new rows for free pairs. Returns rows and their changes. |
| `mark_schedule_notification(id, status, channels, error, uncertain)` | definer, service role | Writes `sent`, `skipped`, `failed`, or `deferred` (stored as `failed`; the attempt is given back). |

The two read functions start with
`IF NOT user_has_capability(p_restaurant_id, 'view:scheduling') THEN RAISE`.
SECURITY INVOKER with RLS gives a wrong answer: the existing
`schedule_change_logs` policy admits any member
(`20251123000000_schedule_publishing.sql:74-82`), but the new tables do not,
so a staff caller sees every change as pending. All four functions get
`REVOKE EXECUTE ... FROM PUBLIC, anon`. The two writers also revoke
`authenticated`.

**Reclaim rules.**

- A `failed` row that the provider rejected: nothing arrived. The next
  claim takes it back, with the same id and the same change set, up to 5
  attempts. A budget stop (`deferred`) does not use an attempt.
- Step 0 of the claim: a rejected row that now holds a void pair is
  deleted, and step 2 rebuilds it from the pairs that are still eligible,
  under a new id and key. Nothing arrived, so a new key is safe. The row is
  deleted only when every eligible pair of it is in the claim's scope. Each
  rebuilt pair keeps its attempt count, and a new pair starts at 1, so the
  5-attempt limit holds per pair. The deleted row does not show in
  `get_week_change_log`; the rebuilt row does.
- An uncertain row keeps its frozen change set, also when a pair is void:
  a changed body under the same key gives a 409, and a new key can deliver
  a copy.
- A `failed` row with `uncertain = true`, or a `claimed` row with
  `claimed_at` older than 10 minutes: the next claim takes it back only
  while the row is less than 60 minutes old.
- Older uncertain or claimed rows: never sent again automatically. The
  pending tool shows them as `in_doubt`. The manager decides.
- Why these numbers. The session network blocks `supabase.com` and
  `resend.com`, so the plan cannot quote the docs. The window is set so that
  it is safe with a large margin on the limits we expect. The edge function
  wall-clock limit is some minutes, so a 10-minute claim has no live owner.
  Resend keeps an `Idempotency-Key` for many hours, so a resend inside
  60 minutes cannot deliver a copy. The constants are in one SQL function,
  so a later change is one line.
- No cron. A later publish, a later shift-change notify, or a retry runs
  the claim. This is the only retry: see "Second hardening review".

The plan checks both platform numbers against the live docs before the
code.

### 2. Notifiers (same code path for UI and MCP)

**`notify-schedule-published`** (changed):

1. Auth and the owner/manager check stay as they are
   (`supabase/functions/notify-schedule-published/index.ts:66`).
2. Call `claim_schedule_notifications(source = 'publish')` for the week.
3. Zero rows claimed: answer `nothingToSend: true`, with `unresolved` =
   the employees of the week whose changes still have no sent notification
   (gave_up or in_doubt; a pair that another run sends now is not counted).
   The status is 200 when `unresolved` is 0, and 409 when it is above 0 or
   unknown (null). A tab from before this change reads every 2xx as
   "Employees have been notified", and reads a 409 with no `failed` count
   as "tell your team", which is the right action.
   Today the function answers 502 when nobody was reached (`:382-395`).
   An employee that no channel can reach (no email address and no app
   device, or the channels off) is `skipped` with the error "no channel",
   not `failed`: a retry cannot reach them. When every claimed row is
   skipped, the answer is also `nothingToSend: true`, with a `noChannel`
   count, so the UI does not say "notified".
4. For each claimed row, send to that employee only. The email lists the
   employee's changes, one line per shift. Send email with
   `Idempotency-Key: <row id>`. Send push with `tag: <row id>`.
5. Call `mark_schedule_notification` with the result.
6. Keep `schedule_publications.notification_sent` as it is.

**`notify-shift-changed`** (changed): the per-employee claim becomes the
only latch. The `notified_at` claim moves after the send, as a record only.
Today a latch set after a partial send blocks a retry of the missed
recipient (`supabase/functions/notify-shift-changed/index.ts:117-121`,
`:277-298`). Zero rows claimed answers 200 with `alreadyNotified: true`
when every employee of the change is done (`sent` or `skipped`). Else it
answers 409 `nothingToSend` with `unresolved` (employees), the same shape
as the publish notifier. A live claim of another run is not counted.

**`sendEmailResult`** (`supabase/functions/_shared/emailQueue.ts:94`) gets an
optional `idempotencyKey` argument for the Resend HTTP header.

**Quiet paths.** An edit with "Notify" off, and a `notify: false` publish,
leave the pairs pending. The next publish with notify on sends them, and the
preview lists them first. See "Decision for the user" below.

### 3. MCP tools (new file `supabase/functions/_shared/mcpPublishTools.ts`)

- `runPublishWeek(args, restaurantId, supabase, deps)`:
  - `preview: true`: read the draft shifts of the week and
    `get_schedule_pending_notifications`. Return each employee who gets a
    message, with the shifts in the message (local times, `tz`). Return the
    count of shifts that the publish will lock.
  - `confirmed: true`: call `publish_schedule` with the user client (same
    RPC as the UI). Then start `notify-schedule-published` with the user
    JWT (same function as the UI), unless `notify: false`.
  - The confirm counts the drafts (no full preview), so it answers fast.
  - The MCP forward timeout is 25 s (`supabase/functions/mcp/index.ts:26`).
    A large send can run 90 s. So the tool waits at most 15 s for the notify
    result, and less when the 18 s answer deadline is near. If the result is
    not back, the tool returns `notifications: "sending"`. The callee is a
    separate function call, so it keeps on. When `EdgeRuntime.waitUntil`
    exists, the tool also passes the pending promise to it. The
    result tells the model to call `get_pending_notifications` later. A
    second `confirmed` call is safe: the publish flips nothing, and the
    claim finds nothing free.
- `runGetWeekChangeLog`: call `get_schedule_week_change_log`. Each entry:
  change type, shift summary before and after, actor name (or "System"),
  `changed_at` local, and the notifications (employee, status, `sent_at`
  local, channels). The top level has `tz`.
- `runGetPendingNotifications`: call `get_schedule_pending_notifications`.
  With no `week_start`, the range is today to today + 56 days.

Registration: `tools-registry.ts` gets the three definitions, the
manager/owner list, and `publish_week` in `WRITE_TOOLS`. `ai-execute-tool`
gets one `case` group that calls the new file, and a `publishToolDeps`
helper that builds the deps (the notify `fetch` with the caller's JWT, the
answer deadline, and `waitUntil`).

Time zone of the three tools: the restaurant zone, or UTC when it is null,
empty, or invalid (`scheduleTimeZone`). This is the rule of
`publish_schedule` and `schedule_restaurant_tz`. The other AI tools fall
back to America/Chicago; these tools must not, so the preview covers the
same hours as the publish and the claim. The change log records
changes from the UI and from the MCP, because both write `shifts` and the
trigger now runs on INSERT, UPDATE, and DELETE.

**UI follow-on.** `ChangeLogDialog` (`src/components/ChangeLogDialog.tsx:36-64`)
gets the new `published` rows. Add `'published'` to `ChangeType`
(`src/types/scheduling.ts:231`) with the label "Published".

### 4. Tests

- Unit (`tests/unit/mcpPublishTools.test.ts`): preview grouping, confirm
  path calls the RPC then the function, `notify: false`, the 15 s wait,
  local-time formatting, error paths.
- pgTAP (`supabase/tests/schedule_notifications.test.sql`): the `published`
  branch on INSERT and on the flip, the column-compare rule (a no-op update
  writes no row), the date columns from every writer, `tracked = false` on
  old rows, RLS isolation between two restaurants, the capability check,
  claim uniqueness, a second claim with no change returns zero rows, the
  reclaim windows, the pending states, grants.
- E2E: extend the publish spec. A republish with no change shows "No
  notifications were sent." in the toast.

## TLA+ check

Spec: `specs/tla/publish-notifications/PublishNotifications.tla`.

Actors: the manager (publish, add a draft, edit a visible shift, second
publish with no change), two notifier runs that can overlap, fail, crash,
and retry, and a provider that drops a repeated idempotency key.

Invariants:

| Invariant | Meaning |
|---|---|
| `NoEmptyNotification` | A second publish with no changes sends no notification. |
| `LogExactlyOnce` | Each change after publish appears exactly once in the change log. |
| `NoDuplicateDelivery` | No employee gets two notifications for the same change. |
| `PendingIffNotSent`, `SentRecordIsTrue`, `UndeliveredIsPending` | A change is pending if and only if it has no `sent` notification. A `sent` record is true. A change that did not arrive is always pending. |

Result (`.claude/skills/run-tla/tlc.sh all`):

```text
OK    PublishNotifications: pass (expected pass; 211581 distinct states found)
OK    PublishNotifications_ClientLog: violation (expected violation)      -> LogExactlyOnce
OK    PublishNotifications_NoIdemKey: violation (expected violation)      -> NoDuplicateDelivery
OK    PublishNotifications_NoUniqueClaim: violation (expected violation)  -> NoDuplicateDelivery
OK    PublishNotifications_NotifyAll: violation (expected violation)      -> NoEmptyNotification
OK    PublishNotifications_RecordFirst: violation (expected violation)    -> SentRecordIsTrue
---- 15/15 configs matched their EXPECT
```

`PublishNotifications_NotifyAll` models the current
`notify-schedule-published`. TLC shows that the current UI breaks the
first invariant.

## Decided trade-offs

- **In doubt state.** A crash after the provider accepts and before the
  record step leaves the row `claimed`. The pending tool shows it in three
  states over time, so a recent crash is not a final outcome:
  - `sending` while the 10-minute lease is live (the run can still mark it);
  - `retrying` after the lease, inside 60 minutes: the next claim sends it
    again with the same key, and Resend drops the copy;
  - `in_doubt` when both are true: the row is older than 60 minutes and no
    claim lease is live. A claim taken at minute 59 renews the lease, so the
    row reads `sending` until that lease ends, even past minute 60. After
    that, nothing sends it again, and the manager must ask the employee.
- **Push has no provider key.** Web push uses `tag = <row id>`. The browser
  replaces a visible notification with the same tag, so the employee sees one
  while the first push is shown. After the employee dismisses it, a resend of
  the same row shows a second push. A resend occurs when a run sends the push
  and then crashes, or fails to mark the row: the row stays `claimed`, and a
  claim after the lease sends it again. The design adds no other push
  deduplication.
- **Role checks differ.** `publish_schedule` admits any member
  (`20260729120000_publish_schedule_tz_bucketing.sql:68`).
  `notify-schedule-published` admits owner and manager only (`:66`).
  `notify-shift-changed` uses `edit:scheduling`
  (`supabase/functions/notify-shift-changed/index.ts:87-90`). This design
  does not align them. The MCP tools admit owner and manager only.
- **Double rows from the template cascade.** The cascade writes its own
  `updated` row, and the trigger writes one more for the same UPDATE. This
  exists today. The claim takes both rows into one message, and the email
  builder groups lines by shift id, so the employee sees one line. The
  change log shows the two rows as one change (the tagged cascade row,
  with the notifications of both).
- **Preview drift.** The confirm does not lock the preview. The tool has no
  state, so it cannot compare with the earlier preview call. It returns the
  real recipients.
- **Retractions.** `unpublished` rows show in the change log. Their
  notification state comes from `schedule_retractions.notified_at`. They are
  not in the pending tool, because the week is no longer published.

## Phase 7 review changes (2026-11-28)

- The recipient function runs a separate statement for an id list and for a
  date range, so each gets an index plan. The change log calls it once per
  week, not once per row. Partial indexes `WHERE shift_date_* IS NOT NULL`
  keep rows without dates out; `tracked` is a filter on the heap row.
- The backfill rewrites no table: `tracked` is added with `DEFAULT false`,
  then the default becomes `true`. Dates are filled only for the last
  90 days, with one join to `restaurants`.
- The date trigger always derives the dates. A client value is ignored.
- A load failure after the claim gives the rows back (`deferred`).
- Email pacing counts from the start of the last email, and a Resend 429 is
  retried (`sendPaced`). The push step checks the budget first. Change ids
  load in chunks of 100.
- The email thread header comes from the row's first shift date (Monday of
  that week), so a retry keeps the same thread header. The body can still
  differ on a retry: see "Ledger" for the email inputs that a retry reads
  again.
- TLA+: a `SendTimeout` step (delivered, recorded as an uncertain failure)
  is in the model. All invariants still hold.
- Phase 7d re-review:
  - `uncertain` stays true for the life of a row. A take-back of a stale
    claim sets it, and a later deferral or clean failure keeps it.
  - A Resend 5xx counts as uncertain, the same as no answer.
  - A row that failed 5 times shows as `gave_up`. A claimed row that a
    notifier holds shows as `sending` first.
  - The confirm reads `shift_count` from the publication after the RPC,
    not a count taken before it.
  - The answer deadline counts from the request start.
  - The change log joins employees of this restaurant only.

## Deploy and rollback

`deploy-supabase.yml` runs `supabase db push`, then deploys the edge
functions. Vercel deploys the frontend at the same time, in no fixed order.

Order and the gap:

1. The migrations go first. `20261128120100` sets `lock_timeout = '5s'` and
   holds the ACCESS EXCLUSIVE lock on `schedule_change_logs` for the column
   changes only. `20261128120110` runs the 90-day backfill (row locks).
   `20261128120120` and `20261128120130` build the two date indexes
   `CONCURRENTLY`, one per file, outside a transaction. `20261128120200`
   swaps the trigger on `shifts`, also with `lock_timeout = '5s'`. A lock
   timeout fails the job; run it again (every statement is idempotent).
   A concurrent build that stops (a cancel or an error) can leave an
   invalid index, and `IF NOT EXISTS` then skips it on the next run. Before
   a retry of `20261128120120` or `20261128120130`, check the index:
   `SELECT indexrelid::regclass, indisvalid FROM pg_index WHERE indexrelid IN
   (to_regclass('public.idx_schedule_change_logs_restaurant_date_after'),
   to_regclass('public.idx_schedule_change_logs_restaurant_date_before'));`.
   `to_regclass` gives null for an index that does not exist, so the query
   does not fail when the first build stops before the second starts. A
   missing index gives no row and needs no drop. Drop an invalid one outside
   a transaction (`DROP INDEX CONCURRENTLY IF EXISTS ...`), then run the
   migration again. Leave a valid index in place.
2. Between the migrations and the functions (a few minutes), new rows are
   `tracked`, but the old notifiers send without ledger rows. The old shift
   notifier stamps `notified_at`, and `schedule_change_handled_before_ledger`
   reads it, so the new notifiers do not send those changes again. The old
   publish notifier sets `notification_sent` after one send, so that stamp
   does not prove that a given employee got a message. It is not read: the
   next publish sends those gap changes again (a duplicate in a window of a
   few minutes, not a missed notification).
3. The new frontend works with the old functions: an absent `unresolved`
   reads as 0. An old tab works with the new functions: the 409 answers
   show its "tell your team" error, not a false success. A 200 nothingToSend
   (nobody has a change) shows the old "notified" text; nothing was missed.

Rollback (forward only):

1. Revert the frontend and the edge functions first.
2. Then add a new migration. Do not set `changed_by` back to NOT NULL:
   service-role writes store null after the deploy. Bring back the old
   `log_shift_change` (from `20251123000000_schedule_publishing.sql`) and an
   `AFTER UPDATE OR DELETE` trigger. Keep the new tables and columns: the
   old code does not read them.
3. The client INSERT policy on `schedule_change_logs` stays deleted. No
   client code inserts change logs.

## Hardening review changes (2026-11-29)

- An employee with no channel to try is `skipped` ("no channel"), not a
  retryable failure. Push reports `unavailable` when the user has no
  device. A run where every row is skipped answers `nothingToSend`.
- A budget stop before a channel was tried defers the row (the attempt is
  given back). An email that the budget stops before it leaves is a
  deferral, not an uncertain failure.
- The claim keeps the attempt count per rebuilt pair (step 0).
- The client INSERT policy on `schedule_change_logs` is deleted. A forged
  row could send a "Removed" message for a shift that does not exist.
- A start_time that is not a valid timestamp gives a null date, not an
  error, in the trigger and the backfill (`schedule_try_timestamptz`).
- The unresolved count is of employees in both notifiers, without pairs
  that another run sends now.
- The tool description does not say "from the app or from Claude": the log
  does not record the source.
- Kept on purpose: the "Removed" message for an employee who got no
  notification for the shift. The review asked to skip it. A published
  shift shows in the employee app, so the employee can have seen it, and
  "Removed" is the safe message. pgTAP section 13 depends on it.
- Kept on purpose: an uncertain row with no attempt limit inside the
  60-minute window. Each retry uses the same key, so the provider does not
  deliver a second copy.
- TLA+: `PendingIffNotSent` checks the ledger query against `received`
  (the ground truth), with `InDoubt` as the one gap. The new cfg
  `PublishNotifications_PendingIff.cfg` breaks it (mark sent at claim time).

Second hardening review (2026-11-29):

- Mark fence: the claim returns `attempt`, and `mark_schedule_notification`
  takes it as `p_attempt`. A late mark of an older run (after a take-back at
  the end of the lease) does not match the newer claim.
- Row caps: `get_schedule_pending_notifications` and
  `get_schedule_week_change_log` take `p_limit`. The MCP tools ask for 301
  rows and show 300, so the database does not send rows that the tool
  drops. The notifier count asks for 1000 rows (the API max_rows). A full
  page gives an unknown count (null), never a false zero (third review).
- A Resend 409 is uncertain, not a clean failure: with an Idempotency-Key,
  it can mean that the first request of the key is still in progress.
- `week_start` must be a Monday. The UI week is Monday to Sunday
  (`weekStartsOn: 1`), and no restaurant setting changes it.
- Retry owner: nothing retries on a schedule. A later publish, a later
  shift-change notify, or `publish_week` runs the claim. A rejected send has
  5 attempts in all; a send with no answer is retried only within 60
  minutes, then it is `in_doubt`. `get_pending_notifications` shows both,
  and the manager tells those employees directly.
- The publish tools: `mcpPublishDeps.ts` holds the deps and the dispatch,
  so `ai-execute-tool` gets one `case` group. When `EdgeRuntime.waitUntil`
  is missing, the tool logs a warning: nothing keeps the notify call alive
  after the answer.
- TLA+: an attempt counter with `MaxAttempts` (gave_up), employees that no
  channel can reach (`NoChannel`, final `skipped`), the invariant
  `UnreachableIsFinal`, and the lock and the index as two flags.
  `PublishNotifications_NoLock.cfg` and `_NoIndex.cfg` pass (either guard
  alone stops a double send); `_NoUniqueClaim.cfg` (both off) and
  `_NoChannelFails.cfg` fail as expected.
- Toast text: an empty claim with nothing open shows "No notifications were
  sent. Nobody has a change since the last notification." The longer text is
  the intended one.

Third review (CodeRabbit on `687a207`, 2026-11-29):

- Push: `sendWebPushToUser` returns `lookupFailed`, `uncertain`, and
  `deferred`, and takes `deadlineMs`. `pushResultToChannel` maps them: a
  failed device read is `failed` (the next claim retries it), a device send
  with no status code is `uncertain`, and a deadline before the first device
  send is `deferred`. The other callers read `sent` only, so they do not
  change.
- Mark result: `markNotification` returns false when the ledger did not
  record the result. The outcome keeps the provider answer, the answer adds
  `unconfirmed`, and the run goes on with the next row.
- Recipients: the deploy-gap publication stamp is not read. The old publish
  notifier did not reach an employee who lost a shift, and it set the stamp
  after one send, so a failed send could hide behind it. Only `notified_at`
  (the old shift notifier, per change) hides a gap change. The cost is a
  possible duplicate for a change of the few-minute gap.
- Recipients: a row that cancels a published shift (or undoes a cancel)
  stays eligible after a later edit while the shift keeps that status. The
  publish claim then holds both rows, and delivery nets them ("Removed").
  When the shift is restored, the row is void again.
- Change log: only a trigger row joins a tagged cascade row (same shift,
  `changed_at`, change type, `before_data`, and `after_data`), one to one: the k-th
  untagged match joins the k-th tagged row. Two untagged rows are never
  merged, so repeat edits in one transaction stay apart, also when a
  snapshot repeats (notes A -> B -> C -> B, or hours A -> B -> A -> B
  around a cascade). A merged entry shows the latest `notified_at` of its rows, because
  the shift notifier can stamp the trigger row and not the tagged row. Two
  rows with identical snapshots and `changed_at` cannot be told apart; they
  carry the same text and recipients, and a stamp on either one shows on
  exactly one entry.
- `notify-shift-changed` reports `unconfirmed` too.
- The date indexes are built `CONCURRENTLY`, one per migration file
  (`20261128120120`, `20261128120130`), so a build does not block shift
  edits.
- `notify-shift-changed`: an empty claim with a live claim of another run
  answers 409 `inProgress`; the UI reads it as unknown, not as a success. A
  send also reports `unresolved`: the other employees of the change that the
  run did not try. The `notified_at` stamp filters by `restaurant_id`.
- `notify-schedule-published`: a failed publication read answers 500, not
  400.
- MCP: the quiet preview does not read the pending pairs; the preview reads
  `status` (a cancelled draft gives no line) and reports a full pending page
  in `data_limits`; `week_start` must be in 1970 or later; each pointer to
  `get_pending_notifications` names the week; a mixed send names the
  no-channel employees; `shifts_published` is null when its read runs past
  `answerBy`.
- Not changed: `changed_at` stays the transaction time. A write time
  (`clock_timestamp()`) breaks the grouping of a cascade row with its
  trigger row, which the claim and the change log need. The race needs two
  writes of one shift where the later-starting transaction commits first.
- The same limit covers several status changes of one shift in one
  transaction (a cancel, a restore, and a second cancel). The rows share
  `changed_at`, so the strict `>` tests cannot see which one is last, and
  each of them can stay pending. One claim takes them together and folds
  them into one message per employee. No code path writes them in one
  transaction: each UI save is its own transaction, and the cascade RPC
  writes each shift once.
- The legacy stamp in `schedule_change_handled_before_ledger` can match more
  than one row in one case only: a tagged cascade row and two untagged rows
  with the same snapshots and `changed_at`. That needs manual edits inside
  the cascade transaction and a stamp from the old shift notifier, which
  writes stamps only in the deploy gap. All of those rows carry the text
  that the stamp marks as sent, so no employee misses a change.
- Fourth review (CodeRabbit follow-ups on `1bb55a2`): `changed_fields`
  compares the full notes and adds a `note` when they differ after the
  200-character excerpt. An empty publish run with a notification record
  that did not save answers `unconfirmed` with recovery guidance. The index
  recovery query uses `to_regclass`, so a missing index gives no row.
- Fifth review (CodeRabbit on the merge `32affe8`). Fixed: the preview folds
  the changes of each ledger row on its own (a retry keeps its first change
  set, so it is a separate message); the preview says that the send checks
  the channels; a partial run with an unsaved record adds the ledger
  guidance; `changed_fields` compares times as instants and shows the exact
  instants when two times show as the same local minute (DST); `noChannel`
  counts a no-channel row also when the employee has a sent row; the shift
  write tools add a `note` to a `partial` result; the change log aggregates
  the stamps once; the null arguments of the claim, mark and recipient RPCs
  are typed. Deferred, with the reason:
  - Pages for a large week (finding 4744737868). A week has at most 300
    log entries (`data_limits` says so). A page cursor is a contract change
    for both read tools.
  - A claim that a newer edit supersedes before its first send (finding
    4744737887). The window is the load time of one run, and the newer edit
    must be sent first by another run. A check before the first send needs
    the same write order that `changed_at` does not give.
  - A quiet cancel, then a reassignment of the still-cancelled shift before
    any notification (finding 4744737918). The old employee's only pair is
    then the reassignment row, whose before snapshot is cancelled, so the
    removal is skipped. The fix changes both recipient branches.
  - The preview of an uncertain retry whose frozen change set holds a pair
    that is now void (finding 4744737831, follow-up). The pending reader
    leaves the void pair out, but the claim sends the frozen set again under
    the same key. The preview then shows less than the retry sends. A full
    preview needs a read of the frozen sets by notification id.

## Decisions (approved by the user, 2026-11-28)

1. The UI shares `notify-schedule-published`. After this change, a UI
   republish notifies only the employees with a pending change.
2. Quiet changes stay pending. The next publish with notify on sends them.
   The preview lists them first.

## Out of scope

- A UI page for the change log.
- Changes to `notify-schedule-unpublished`.
- Shift write tools (other session).
