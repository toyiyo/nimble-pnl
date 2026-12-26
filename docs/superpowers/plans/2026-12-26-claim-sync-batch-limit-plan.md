# Plan: the sync claim functions obey p_limit

Spec: `docs/superpowers/specs/2026-12-26-claim-sync-batch-limit-design.md`.

- [x] **Task 1 (RED).** Add `supabase/tests/92_claim_sync_batch_limit.test.sql`.
  Run it on the current schema. The limit checks must fail.
- [x] **Task 2 (GREEN).** Add
  `supabase/migrations/20261226130000_claim_sync_batch_limit.sql`. Run the new
  test and `51_focus_sync_scheduler.sql`. Both must pass.
- [x] **Task 3.** Run all pgTAP tests, `npm run test`, `npm run typecheck`,
  `npm run lint` and `npm run build`.
