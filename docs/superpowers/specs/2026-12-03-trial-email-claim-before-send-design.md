# Design: claim the trial email row before the send

## Problem

`runTrialExpiryEmails` sends the email through Resend first
(`supabase/functions/_shared/trialExpiryEmailsHandler.ts:117`). Then it inserts
the row into `trial_emails_sent` (`trialExpiryEmailsHandler.ts:137`). The
unique key `(restaurant_id, user_id, email_type)`
(`supabase/migrations/20260507120000_create_trial_emails_sent.sql:19`) stops a
second row. It does not stop a second email.

Two failures send one email two times:

1. Overlap. Two runs on one day (the pg_cron run and a manual call, or a
   retry) both call `users_in_trial_email_window()` before either run inserts
   the row. Both runs send.
2. Record failure. The send succeeds and the insert fails. The row is not
   there, so the next run on the same day sends again.

The TLA+ config `specs/tla/trial-email-schedule/TrialEmailSchedule_Overlap.cfg`
shows failure 1 as a `NoDuplicate` violation.

## Decision

Claim the row first. Send only when this run owns the claim.

1. `claim`: `INSERT ... ON CONFLICT (restaurant_id, user_id, email_type) DO
   NOTHING RETURNING id`. In `supabase-js` this is
   `.upsert(row, { onConflict: 'restaurant_id,user_id,email_type', ignoreDuplicates: true }).select('id')`.
   No row back means that a different run owns the claim. The handler skips
   the email with status `skipped`.
2. A claim error (not a conflict) means that the database failed. The handler
   does not send. The status is `error`.
3. `send`: Resend sends the email.
4. Send success: `markSent` writes `resend_message_id` on the claimed row. A
   failure here does not cause a duplicate, because the row is there. The
   handler reports `sent` with `record_error`.
5. Send failure: `release` deletes the claimed row with
   `resend_message_id IS NULL`. A run later on the same day can then try
   again. This keeps the retry behavior that the code has now. If the delete
   fails, the row stays and the email is not sent. The handler reports `error`
   with `release_error`.

## Decided trade-offs

- **Delete the claim, not a status column.** A status column needs a
  migration, a change to the RPC filter, and a change to every reader. The
  delete keeps the table meaning: "a run owns or sent this email". No
  migration is necessary.
- **At most once, not at least once.** If the function stops between the
  claim and the send (CPU limit, crash), the row stays and the email does not
  go out. A missed lifecycle email is a smaller problem than a duplicate. The
  claim keeps `sent_at`, so an operator can find rows with a null
  `resend_message_id`.
- **Unknown send result.** If Resend accepts the email but the HTTP call
  fails, the handler releases the claim. A second run on the same day can
  send again. A Resend idempotency key fixes this case. It is out of scope.
- **Time of `sent_at`.** The column now holds the claim time. The send
  follows within seconds.

## Changes

- `supabase/functions/_shared/trialExpiryEmailsHandler.ts`: replace the
  `record` dependency with `claim`, `markSent` and `release`. Add the
  `skipped` status.
- `supabase/functions/trial-expiry-emails/index.ts`: build the three
  dependencies on `trial_emails_sent`. Log the skipped count.
- `tests/unit/trialExpiryEmailsHandler.test.ts`: tests for overlap, send
  failure, claim failure, `markSent` failure and release failure.
- `specs/tla/trial-email-schedule/TrialEmailSchedule.tla`: model claim, send
  and release. A send can fail. `TrialEmailSchedule_Overlap.cfg` now passes.
  The old order stays as a counterfactual config that must fail.

## Tests

- Overlap: a shared in-memory ledger, two runs on the same candidates. Resend
  sends one email.
- Claim conflict: status `skipped`, no send, no telemetry.
- Claim error: status `error`, no send.
- Send failure: status `error`, `release` gets the key. A second run sends.
- Release failure: status `error` with `release_error`.
- `markSent` failure: status `sent` with `record_error`. A second run sends
  nothing.
