# Receipt import: also add as expense — plan

Design: `docs/superpowers/specs/2026-12-11-receipt-to-expense-design.md`
Branch: `claude/dreamy-mccarthy-4bevwv`
Text style: STE-aligned.

Do the tasks in order. Each task is TDD: write the test (RED), write the
code (GREEN), clean up, commit with explicit paths.

## Task 1: Database link, trigger and RPC

Files:
- `supabase/migrations/20261211120000_receipt_imports_pending_outflow_link.sql`
- `supabase/migrations/20261211120100_receipt_imports_pending_outflow_index.sql`
  (`-- supabase: no-transaction`, `CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS`)
- `supabase/tests/create_expense_from_receipt.test.sql`

Steps:
1. Write the pgTAP file with every case in the design "Tests" section.
   Seed with the patterns of other `supabase/tests/*.sql` files (users,
   `user_restaurants`, `request.jwt.claims`, `SET LOCAL ROLE authenticated`).
2. Run it. It fails (function and column do not exist).
3. Write migration A: column + FK `ON DELETE SET NULL`, same-restaurant
   trigger, RPC, grants. Write migration B: partial unique index.
4. `db reset`, run pgTAP. All pass.

## Task 2: Generated types

File: `src/integrations/supabase/types.ts`.
Add `pending_outflow_id` to `receipt_imports` Row/Insert/Update and the FK
relationship. Add `create_expense_from_receipt` to `Functions`. Use
`supabase gen types` against local DB when it runs; else edit by hand to
match the migration.

## Task 3: Pure helpers

Files: `src/lib/receiptExpense.ts`, `tests/unit/receiptExpense.test.ts`.
Functions: `pickDefaultExpenseCategoryId`, `initialReceiptExpenseDraft`,
`validateReceiptExpense`, `hasActiveExpense`, `expenseErrorMessage`,
`parseExpenseAmount`. Tests for every case in the design.

## Task 4: Mutation hook

Files: `src/hooks/usePendingOutflows.tsx` (export
`invalidatePendingOutflowMatchQueries`),
`src/hooks/useCreateExpenseFromReceipt.ts`,
`tests/unit/useCreateExpenseFromReceipt.test.ts`.
Test RPC name and arguments, invalidation on success, error pass-through.

## Task 5: Receipt type and select

File: `src/hooks/useReceiptImport.tsx`.
Add `pending_outflow_id` and the `pending_outflow` embed to `ReceiptImport`
and `RECEIPT_IMPORT_COLUMNS`. Update unit tests that pin the column string,
if any.

## Task 6: Section component

Files: `src/components/receipt/ReceiptExpenseSection.tsx`,
`tests/unit/ReceiptExpenseSection.test.tsx`.
Presentational, all state through props. Modes `hidden`, `linked`,
`before-import`, `after-import`. Tests: each mode, label binding, error
`aria-invalid` / `aria-describedby`, disabled while pending.

## Task 7: Status bar label

File: `src/components/receipt/ReceiptStatusBar.tsx`.
Optional `importLabel` prop. Default text stays the same.

## Task 8: Wire the review screen

File: `src/components/ReceiptMappingReview.tsx`.
Draft state, reset on `receiptId` change, default category one time,
`hasCapability('edit:pending_outflows')` + `isResolved`, validation
before import, import then mutation, success toast then
`onImportComplete()`, failure path with `getReceiptDetails` +
`setReceiptDetails` only, recovery "Save expense". Add a unit test for
the import + expense sequence if the existing review tests allow it.

## Task 9: E2E

File: `tests/e2e/receipt-to-expense.spec.ts`.
Owner signs up, seeds a receipt with line items through the service-role
client in the Node process, opens the receipt, turns on the checkbox,
imports, sees the toast, reopens the receipt and sees "Added to
expenses", then checks the Expenses page.

## Environment notes (cloud sandbox for this run)

This run works in the repo root on branch `claude/dreamy-mccarthy-4bevwv`.
There is no separate worktree. Do not create one.

- Local Supabase runs already (`http://127.0.0.1:54321`). `.env.local`
  points at it. Do not run `npm run db:start` or `npm run db:reset`: they
  call the latest CLI, which rejects `supabase/config.toml`.
- Reset the DB with
  `/tmp/claude-0/s/634426426313/scratchpad/sb-reset.sh`. It uses CLI
  `supabase@2.75.0`, Docker Hub images, and turns Realtime off for the reset
  only (no IPv6 here). It restores `supabase/config.toml` after.
- Run pgTAP with `npm run test:db` after a reset. Baseline: 4621 pass.
- Generate types with
  `npx -y supabase@2.75.0 gen types typescript --local`, then keep the
  header of `src/integrations/supabase/types.ts` the same as before.
- Edge functions do not run locally (no access to deno.land). This feature
  uses no edge function.
- If `docker info` fails, start the daemon:
  `rm -f /var/run/docker.pid; setsid nohup dockerd >/dev/null 2>&1 </dev/null & disown`.
- Never stage `supabase/config.toml`, `.env.local`, `package-lock.json`, or
  `progress.md`.
