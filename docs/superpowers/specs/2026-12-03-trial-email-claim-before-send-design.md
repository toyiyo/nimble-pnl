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
4. Send success: `markSent` writes `resend_message_id` on the row with the
   claimed `id`. A failure here does not cause a duplicate, because the row
   is there. The handler logs a warning with the message id and reports
   `sent` with `record_error`.
5. Definite send rejection: Resend returns an error name that it gives before
   it accepts an email (`validation_error`, `invalid_from_address`,
   `rate_limit_exceeded`, and the other names in
   `isDefiniteResendRejection`). `release` deletes the row by `id` with
   `resend_message_id IS NULL`. A run later on the same day can then try
   again. If the delete fails, the row stays and the email is not sent. The
   handler reports `error` with `release_error` and `claim_kept`.
6. Unknown send result: a thrown error (timeout, network), any other Resend
   error name (`application_error`, `internal_server_error`), or no message
   id. The email can be out. The handler keeps the claim and reports `error`
   with `claim_kept`. No run sends the email again.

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
- **Unknown send result keeps the claim.** If Resend accepts the email but
  the HTTP call fails, a release would let a second run send again. So the
  handler releases only after a definite rejection. The cost: a 5xx that did
  not send the email loses that email. A Resend idempotency key can make the
  retry safe. It needs a newer Resend SDK, so it is out of scope.
- **Table comment drift.** The migration comment says "actually sent". A row
  now means "claimed or sent". The comment change needs a migration only for
  text, so this change does not make one. A row with a null
  `resend_message_id` is a claim with no confirmed send.
- **No new pgTAP test.** The claim uses the existing UNIQUE constraint, which
  `supabase/tests/17_trial_emails_sent_unique.sql` tests. ON CONFLICT DO
  NOTHING is Postgres behavior. The unit tests cover the handler order.
- **A throw does not stop the run.** The handler changes a throw from
  `claim`, `markSent` or `release` into an error result for that row. The
  rows after it still go out. A throw from `release` keeps the claim.
- **Release and overlap.** Run A gets a definite rejection. Run B sees A's
  claim and skips the row. Then A releases the claim. Nobody sends that
  email on that day. This is rare, and the TLA+ model accepts it (no
  duplicate, `AllSentIfNoExtension` needs no failure).
- **Stale claims.** A claim with a null `resend_message_id` after one day
  is an email that did not go out for certain. This query finds them:
  `SELECT * FROM trial_emails_sent WHERE resend_message_id IS NULL AND
  sent_at < now() - interval '1 day'`.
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
- Definite send rejection: status `error`, `release` gets the claim id. A
  second run sends.
- Unknown send result (5xx, no message id): status `error` with
  `claim_kept`, no release. A second run skips.
- Release failure: status `error` with `release_error`.
- `isDefiniteResendRejection`: known 4xx names give true. Other names give
  false.
- `markSent` failure: status `sent` with `record_error`. A second run sends
  nothing.
- A throw from `claim`: status `error`, and the next row still sends. A
  throw from `markSent`: status `sent` with `record_error`. A throw from
  `release`: status `error` with `release_error` and `claim_kept`.
