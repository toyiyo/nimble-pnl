# Bank feed follow: plan

Design: `docs/superpowers/specs/2026-12-26-bank-feed-follow-design.md`.
Each task starts with a failing test and ends with one commit. Use invented data only.
Stage explicit paths. The tasks run in this order.

## Task 1: planner

- Files: `supabase/functions/_shared/bankTransactionRekey.ts`, `tests/unit/bankTransactionRekey.test.ts`.
- Test: pending to posted, pending to void, new amount, equal copy, `updated` alone, stale copy,
  `pending` after `posted`, re-keyed line with the old ID in `raw_data`, line with a review row, void
  line without an exclude, tombstone, imported line.
- Code: the wider projection, the `update_existing` decision, `postedDate()` from `status_transitions`.

## Task 2: SQL core

- Files: `supabase/migrations/20261228030000_bank_feed_follow.sql`, `supabase/tests/84_bank_feed.test.sql`.
- Test (all rows of design 3.2): facts, new amount with the same category, brand and text, change of
  sign, amount 0, void, user exclude, deleted line, `reconciled` status, stale copy, second run with
  no write, one bad line in a batch, service role only, 200 lines maximum, a different restaurant.
- Test: a waiting transfer joins after a new amount. The undo of an AI posting operates after it.
- Code: the two tables, `bank_feed_facts`, `bank_feed_blocker`, `bank_feed_apply_line`,
  `apply_bank_feed_updates`, the undo guard, the wider client guard.

## Task 3: blockers and review functions

- Test: one line for each reason of design 3.3. The line, the entry and the split stay equal.
- Test: accept with and without the blocker, accept of a split for both changes, accept of
  `returned`, "Keep as is" and its undo, a dismissed change after the blocker is gone, a review row
  that goes away when Stripe returns to the first amount, rights of staff and of a different tenant.
- Code: `get_`, `accept_` and `dismiss_bank_feed_change(s)`. Lock the bank lines in
  `set_reconciliation_lines_cleared`. Add one row to `supabase/tests/86_closed_month_posting.test.sql`.

## Task 4: owner repair and pending report

- File: `supabase/tests/84_bank_feed_repair.test.sql`.
- Tests:
  - an old line cannot change before the owner approves
  - the preview writes nothing
  - an old token, no confirm and a manager each fail
  - parts with only blocked lines, and a second run
  - the report for one restaurant and for the service role
- Code: `preview_bank_feed_repair`, `apply_bank_feed_repair`, `get_old_pending_bank_lines`.

## Task 5: race test

- Two real sessions send the same batch at the same time, then a batch against a split and against a
  clear mark. Use the pattern of the race scripts that exist. Expect one entry for each line.

## Task 6: edge function

- Files: `supabase/functions/stripe-sync-transactions/index.ts`, `tests/unit/stripeSyncBankFeed.test.ts`.
- Test: the batch size, the remaining IDs, a failed step that does not set `last_sync_at`, a new
  void line that is excluded, the `posted_at` source, the counts in the response.

## Task 7: hooks and screens

- Files: `src/hooks/useBankFeed.ts`, `src/components/banking/BankFeedChangesSection.tsx`,
  `BankFeedRepairDialog.tsx`, `BankReviewPanel.tsx`, `src/lib/bankLedgerQueries.ts`,
  `src/hooks/useSyncBankTransactions.tsx`, the two "Undo Exclude" menus, and the undo hooks.
- Test: `tests/unit/bankFeedScreens.test.tsx`, `tests/unit/bankReviewScreens.test.tsx`.

## Task 8: E2E

- File: `tests/e2e/bank-feed-changes.spec.ts`. Seed with the service role in the Node process.
- Flows: accept a split change, keep a line, owner repair, a manager who sees no repair.

## Task 9: types and docs

- Generate the Supabase types in one commit.
- Docs: `docs/INTEGRATIONS.md`, `docs/ARCHITECTURE.md`, `docs/accounting/CONTRACTS.md`,
  `docs/accounting/packages/04-bank-accounts.md`, and the help article
  `banking-connect-and-transactions.md`.

## Then

UI review, simplify, five reviewers, all suites (Vitest, pgTAP, TLC, E2E, typecheck, lint, build),
QA in the browser, push. Release order: the migration first, then the edge function.
