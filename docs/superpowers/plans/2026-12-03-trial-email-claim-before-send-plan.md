# Plan: claim the trial email row before the send

Design: `docs/superpowers/specs/2026-12-03-trial-email-claim-before-send-design.md`

Warning: do not commit `package-lock.json` or `progress.md`.

1. Change `tests/unit/trialExpiryEmailsHandler.test.ts`: use an in-memory
   ledger for `claim`, `markSent` and `release`. Add the tests in the design
   "Tests" section. Run the file and see it fail.
2. Change `supabase/functions/_shared/trialExpiryEmailsHandler.ts` to claim,
   send, then mark or release. Run the file and see it pass.
3. Change `supabase/functions/trial-expiry-emails/index.ts` to build the new
   dependencies. Run `npm run typecheck`.
4. Change `specs/tla/trial-email-schedule/TrialEmailSchedule.tla`: add the
   claim step and a send failure. Change `TrialEmailSchedule_Overlap.cfg` to
   expect a pass. Add `TrialEmailSchedule_SendFirst.cfg` (old order, expect a
   violation). Run `.claude/skills/run-tla/tlc.sh all specs/tla/trial-email-schedule`.
5. Run `npm run typecheck`, `npm run lint`, `npm run test` and `npm run build`.
