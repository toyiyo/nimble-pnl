# Package 6: reconcile to the ledger and close the month

Goal: each bank and card account is proved against its statement every month,
and a closed month stays closed.

- Migration: `supabase/migrations/20261226060000_ledger_reconcile_close.sql`
- Tests: `supabase/tests/86_*.test.sql`
- Model: `specs/tla/ledger-reconcile-close/`

## 1. What exists today

| Fact | Source |
|---|---|
| The finish writes `is_reconciled` on bank rows from the browser. It does not read the ledger. | `src/hooks/useReconcileTransactions.tsx:33` |
| The finish then writes a typed balance as a bank balance snapshot. | `src/hooks/useReconcileTransactions.tsx:43` |
| Interest and charges only change the target number. Nothing posts. | `src/components/banking/EnhancedReconciliationDialog.tsx:154` |
| A difference of 0.01 can finish. | `src/components/banking/EnhancedReconciliationDialog.tsx:191` |
| The "set boundary" dialog calls `set_reconciliation_boundary`. No migration creates that function. | `src/hooks/useBankReconciliation.tsx:40` |
| An owner or a manager can write `fiscal_periods` from the browser. | `supabase/migrations/20251019172809_45007ba4-6037-4521-b9e9-ca59cb31e1ac.sql:52` |
| No code in `src/` or `supabase/functions/` writes `fiscal_periods`, so no screen can close a month. | `grep -rn fiscal_periods src supabase/functions` finds only the generated types |
| The kernel refuses a date in a closed period, and the close must take the exclusive lock. | `supabase/migrations/20261225100000_ledger_kernel.sql:162`, `:181` |

## 2. Success criteria

| # | Criterion | Test |
|---|---|---|
| R1 | A reconciliation is for one ledger account. A bank with no link, or with an account of a different type, is refused (`LG062`). | `86_reconcile` |
| R2 | The start balance is the end balance of the last completed reconciliation of that account. The first one starts at 0.00. | `86_reconcile` |
| R3 | The difference comes from the ledger. A missing line and an extra line each cause a difference. | `86_reconcile` |
| R4 | A finish with a difference of 0.01 is refused (`LG064`), and nothing posts. | `86_reconcile` |
| R5 | The typed interest and fee post through the kernel with `reference_type` `reconciliation` and keys `interest` and `fee`. A card posts interest as a cost. | `86_reconcile` |
| R6 | The report keeps the cleared lines, the uncleared lines, the balances, the user and the date. A later change of the ledger does not change the report. | `86_reconcile` |
| R7 | Only an owner can undo, with a reason. The undo reverses the interest and the fee and releases the lines. Only the latest one can be undone, and not when a closed month depends on it. | `86_reconcile` |
| R8 | A change of a reconciled line writes a history row and shows as a warning. The warning ends when the books agree again. | `86_reconcile`, `86_reconcile_changes` |
| R9 | A reversed pair starts as cleared, with a zero effect. | `86_reconcile` |
| C1 | The checklist has six items in a fixed shape. | `86_close_month` |
| C2 | An open reconciliation item or trial balance item always blocks the close (`LG061`). | `86_close_month` |
| C3 | A different open item needs its own written reason. The reason goes to the history. | `86_close_month` |
| C4 | Only role `owner` can close or reopen. A manager, an accountant, a staff member, an outsider, the service role and an anonymous caller are refused. | `86_close_month` |
| C5 | Reopen needs a reason. Close and reopen write the history. | `86_close_month` |
| C6 | A second close changes nothing. A month that did not end in the local calendar is refused. | `86_close_month` |
| C7 | A closed row of a different shape is split. The days outside the month keep their state. | `86_close_month` |
| C9 | A close after an open month with activity is refused, and a reopen before a closed month is refused (`LG065`). One action closes the earlier months. | `86_close_month` |
| R10 | An old automatic adjustment shows in the list with its own type. | `86_reconcile` |
| K1 | A card with a statement on the 15th closes three months in order. The next statement starts from the last one. | `86_reconcile_card` |
| K2 | The card lines after the statement are a warning with a count and a total, also in the history. | `86_reconcile_card` |
| K3 | A line of a closed month can clear in the next statement, and nothing posts. | `86_reconcile_card` |
| K4 | A card statement from the last day of the month before needs a written reason. An earlier one does not prove the month. A bank keeps the strict rule. An undo cannot delete the proof of a closed month. | `86_reconcile_card` |
| C8 | A client cannot write `fiscal_periods`, `reconciliation_boundaries`, the reconciliation tables or the reconciled columns of `bank_transactions`. | `86_close_month`, `86_reconcile` |
| P1 | Each posting function refuses a date in a closed month and works after a reopen. The test finds the functions in `pg_proc`. A function without a case fails the test. | `86_closed_month_posting` |
| P2 | An insert, a delete or a date change that does not use the kernel is also refused in a closed month. | `86_closed_month_posting` |
| N1 | A new line on or before the proof date that no completed report holds blocks the close. A line that the report listed as open is a warning with a count and a total, for a bank too. | `86_reconcile_review` |
| N2 | An owner reads the old reconciled marks with no report, then clears them with the token of the preview and a confirm. The migration changes no data. | `86_reconcile_review` |
| N3 | A finished transfer marks the bank row of its own ledger account, from each side, also when the second line arrives later. | `86_reconcile_review` |
| N4 | A deleted bank row does not remove the need for a proof. | `86_reconcile_review` |
| N5 | The account type and the normal balance cannot change for an account with lines in a closed month (`LG002`). | `86_reconcile_review` |
| N6 | A reason holds the count that the user saw. A different count at the close is refused (`LG061`). | `86_reconcile_review` |
| N7 | Each empty month that a close covers gets its own `closed` history row. | `86_reconcile_review` |
| T1 | No entry commits in a closed month, and no close commits with an old checklist. | TLC, section 4 |

## 3. Design

### Reconciliation

- `bank_reconciliations` has one row for each statement. The key is
  `account_id`, because a new bank connection for the same account must continue
  the same chain. One row for each account can be `in_progress`.
- `bank_reconciliation_lines` holds the clear mark for each `journal_entry_lines`
  id, plus a copy of the date, the text and the amount. A unique index permits
  one active mark for each line. There is no foreign key to the ledger line, so
  the report stays when a line is deleted.
- An amount is positive when it increases the balance of the account. For a card
  the balance is the amount owed.
- `difference = end balance - (ledger balance - uncleared lines) - interest or fee that did not post yet`.
  The ledger balance and the uncleared lines include all dates up to the
  statement date. An old reconciled line that changed also causes a difference.
- Finish and undo take `ledger_lock_periods`. No posting transaction is open
  during the read.
- `bank_transactions.is_reconciled` becomes a copy of the ledger mark for the
  screens. Only the finish and the undo write it.

### Changed lines

For each source record with a cleared line that changed, the function compares two
totals at the statement date: the lines that the report knew, and the lines in the
ledger now. All entries of one bank row are one source record, so a transfer can
become a category. A line that the report saved as open is not a changed line. The close
uses the last day of the month and the first report that covers it. A new category for the same
bank amount gives a reversal and a new line with a net of 0.00. The proof stays
correct, and the next reconciliation starts with that pair cleared. A different
total breaks the proof and opens the checklist item.

### Close

- `get_close_checklist` and `close_fiscal_month` use the same functions. The
  close runs them again after the lock.
- Months close in order, and reopen in the opposite order (`LG065`). One action can
  close all earlier open months. A close also closes the empty days before the
  month, from 1900-01-01. A reopen of the first closed month opens them again.
- A bank account is proved when two conditions are true. Its last completed
  reconciliation ends on or after the last day of the month. No changed line breaks
  the balance, and no new line is on or before the proof date.
- A card is proved by a statement date inside the month. A statement from the last
  day of the month before needs a written reason. The lines after the statement
  date, and the lines that a report listed as open, are a warning:
  the item is `ok`, `count` is the number of lines, and `detail` has the total.
  The next statement clears them, also when their month is closed. A clear mark is
  not a ledger entry.
- An undo is refused when a closed month needs that statement (`LG002`). For a card
  this includes a closed month that ends after the statement date.
- `close_fiscal_month` takes each reason as `{"uncategorized": {"reason": "...", "count": 2}}`.
  The count is the sum for all months of the action.
- `get_old_reconciled_marks` and `clear_old_reconciled_marks` are the way out for a
  bank line that has an old flag and no category. The checklist item names the function.
- A clearing account is an account with one of the roles `transfer_clearing`,
  `card_receivable`, `cash_receivable`, `delivery_receivable`, `customer_deposits`,
  `customer_receivable` or `net_pay_payable`.
  A balance that is not 0.00 is open until the owner writes the reason.
- `ledger_split_closed_periods` deletes the closed rows that touch the month and
  adds rows for the days outside it. Close and reopen both use it. It runs in the
  exclusive lock, and no other code can write the table, so two closed rows cannot
  overlap after a close.
- No exclusion constraint: an old overlap in production data would stop the
  deployment of the migration.

### Limits

- A bank line can arrive after the close. It has no ledger entry, so the closed
  month does not change. The posting of that line then gives `LG002`.

## 4. TLA+ check

Spec: `specs/tla/ledger-reconcile-close/LedgerReconcileClose.tla`. Actors: two
posters, the finish, the undo, the close, the reopen and the next statement, each
with two runs. The model is a card: its statement ends before the month.
`LedgerMonthOrder.tla` checks the order of two months with a poster, a close and a reopen.

```text
OK    LedgerMonthOrder: pass (expected pass; 4189 distinct states found)
OK    LedgerMonthOrder_CheckBeforeLock: violation (expected violation; 1761 distinct states found)
OK    LedgerMonthOrder_NoCloseOrder: violation (expected violation; 114 distinct states found)
OK    LedgerMonthOrder_NoReopenOrder: violation (expected violation; 704 distinct states found)
OK    LedgerReconcileClose: pass (expected pass; 1287556 distinct states found)
OK    LedgerReconcileClose_CheckBeforeLock: violation (expected violation; 5955 distinct states found)
OK    LedgerReconcileClose_NoFinishLock: violation (expected violation; 371 distinct states found)
OK    LedgerReconcileClose_NoNewLineCheck: violation (expected violation; 3839 distinct states found)
OK    LedgerReconcileClose_NoPosterLock: violation (expected violation; 870 distinct states found)
OK    LedgerReconcileClose_NoUndoGuard: violation (expected violation; 3712 distinct states found)
OK    LedgerReconcileClose_NoUndoLock: violation (expected violation; 5421 distinct states found)
---- 11/11 configs matched their EXPECT
```

## 5. Red output

`dev-tools/accounting-db.sh test '86*'` gives `0 of 3 files pass`.

```text
86_reconcile            ERROR:  relation "bank_reconciliations" does not exist
86_close_month          ERROR:  function get_close_checklist(unknown, date) does not exist
86_closed_month_posting
  not ok 1 - two reconciliations start
  not ok 2 - the lines clear
  not ok 3 - one reconciliation completes before the close
  ok 4 - each posting function has a closed month case in this file
  not ok 5 - no posting function adds an entry to the closed month
  not ok 6 - a direct insert in the closed month is refused
  not ok 7 - a direct delete in the closed month is refused
  not ok 8 - the owner reopens the month
  not ok 9 - each posting function posts after the reopen
```

Without the new functions, test 5 fails because four older functions post in a
closed month: `apply_reconciliation_adjustment`, `categorize_bank_transaction_split`,
`categorize_bank_transaction(uuid,uuid,uuid)` and `post_asset_depreciation`.
Test 9 also fails for `mark_as_transfer`: it writes the status `categorized`,
which is not in `transaction_status_enum`. Package 4 owns that function.

### Integration review

On the merged branch, before the fix, 32 of the 43 assertions that ran in
`86_reconcile_review` failed. `86_closed_month_posting` failed 8 of 17,
`86_reconcile` and `86_reconcile_changes` stopped with an error, and
`84_bank_account_links` failed test 31. The new assertions for the screens failed
in 10 of 39 tests.
