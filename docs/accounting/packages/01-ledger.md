# Package 1: ledger

Text is STE-aligned (ASD-STE100), not certified. All data in this file is invented.

**Goal:** each categorized bank transaction has one correct ledger entry. The
database refuses an entry that does not balance.

## 1. What is wrong today

| Fact | Where |
|---|---|
| The 3-argument categorize inserts entries itself. The new version uses the shared access check | `supabase/migrations/20251019162954_f54ff640-3573-4e86-88dd-16ff9b0c2210.sql:2-147` |
| A category change posts a second entry with type `reclassification` | `supabase/migrations/20260820210100_categorize_local_entry_day.sql:165` |
| The first categorize changes a posted entry in place | the same file, `DELETE FROM journal_entry_lines` |
| `is_balanced` compares the header totals only | `supabase/migrations/20251018183326_5da7500b-3a17-4a58-af24-d2175258f871.sql:171` |
| A split accepts a difference of 0.01, so its entry does not balance | `supabase/migrations/20251020023456_4e2c9b71-b642-4fd1-8ea0-35ffde1708c7.sql`, `> 0.01` |
| `mark_as_transfer` writes `status = 'categorized'`, which is not in the enum. Each call fails | `supabase/migrations/20251019180355_d2bfe819-d400-46cb-b127-b13330c9798e.sql`; the enum is `pending, posted, reconciled, void` |
| A delete removes the bank line and keeps its entry | `supabase/migrations/20260820120000_bank_delete_rpcs_membership_guard.sql:91,191` |
| A revert of a split keeps the entry | `src/hooks/useBankTransactions.tsx:612-650` |
| The connector writes the category and posts no entry | `supabase/functions/ai-execute-tool/index.ts:3560-3566` |
| The bank sync posts an automatic adjustment to equity | `apply_reconciliation_adjustment`, called by `stripe-sync-transactions` |
| The bank disconnect deletes entries | `supabase/functions/stripe-disconnect-bank/index.ts:170-176` |

## 2. Success criteria

| # | Criterion | Proof |
|---|---|---|
| C1 | `post_bank_transaction_entry` posts one balanced entry on the local date. A retry changes nothing | `81_bank_transaction_entry` |
| C2 | `reverse_bank_transaction_entries` reverses each active entry of a line, also `reclassification` and `bank_transfer` | `81_bank_transaction_entry` |
| C3 | An entry that does not balance fails at commit, also when its header totals match | `81_ledger_constraints` |
| C4 | A new line has one positive side | `81_ledger_constraints` |
| C5 | Package 5 owns this: clients cannot write the ledger tables | package 5 |
| C6 | Categorize, change, split, transfer, exclude and delete each leave the correct net balance | `81_bank_writers`, `81_bank_line_removal` |
| C7 | Each posting function refuses a user of a different restaurant, a staff member and an anonymous caller | `81_bank_writers`, `81_bank_line_removal`, `81_other_posting` |
| C8 | Each posting function obeys the closed month | `81_bank_writers`, `81_bank_line_removal`, `81_other_posting` |
| C9 | The connector and the page produce the same entry | `81_bank_writers`, `tests/unit/bankCategorize.test.ts` |
| C10 | Each delete path reverses the entry: the two RPCs, a direct delete, the cascade from `connected_banks`, and the disconnect | `81_bank_line_removal` |
| C11 | The ledger check lists each fault type | `81_ledger_check_repair` |
| C12 | The repair preview changes nothing. Confirm fixes the rows | `81_ledger_check_repair` |
| C13 | Old entries that do not balance do not block the migration | `81_ledger_constraints` |
| C15 | Each category line has its brand. Two brands on one account stay two lines | `81_bank_writers` |
| C16 | An older bank line posts no automatic adjustment | `81_other_posting`, `tests/unit/noAutomaticAdjustment.test.ts` |
| C14 | Concurrent writers and a close give one entry, no late entry and no deadlock | TLA+ `ledger-bank-posting`, `dev-tools/ledger-race.sh` |

## 3. Design

### 3.1 The shared functions (migration `20261226010000`)

`post_bank_transaction_entry` does these steps:

1. Check the access. Lock the bank line. Lock the other side of a transfer too,
   in `id` order.
2. Reverse each active entry of the line that is not its own `bank_transaction`
   entry: an older `reclassification` entry, or a `bank_transfer` entry.
3. Add the bank line for the full amount on `ledger_account_for_bank`.
4. Call `replace_journal_entry` on the local date.

Details that a caller must know:

- **A zero line.** A bank line of 0.00 needs no entry. The function returns
  `{"action": "none", "journal_entry_id": null}`.
- **An excluded line** is refused.
- **A transfer.** One entry covers both lines. The reversal of that entry frees
  both lines: `is_transfer`, `transfer_pair_id` and `is_categorized` go back to
  their defaults. The caller then sets the flags of its own line.
- **An old entry that does not balance.** The kernel refuses to reverse it
  (`LG001`). `ledger_reverse_legacy_entry` writes the exact opposite, so the pair
  nets to zero for each account. The check in 3.2 permits only this case.
- **The caller sets the bank line flags** (`is_categorized`, `category_id`,
  `is_split`). The shared functions do not know the category.

**Lock order.** All bank rows of the transaction in `id` order, then the period.
A batch must lock all its rows first. If it takes the period between two rows,
it can deadlock with a close (counterfactual `PeriodBeforeRows`).

**One exception.** A signed-in owner or manager can send a REST `DELETE` for many
bank lines. The row trigger then takes the period between two rows. No code in this
repository does that: the app deletes one line directly, or calls the RPCs, which lock
all rows first. If a person does it during a close, PostgreSQL stops one of the two
transactions with a deadlock error. The books stay correct.

**The entry description** is the bank description, not `merchant_name`. The older
3-argument categorize used `merchant_name` first.

### 3.2 The writers (migration `20261226011000`)

One function builds the category lines: `ledger_category_lines`. Categorize,
split, the rule sweep, the expense match, the connector and the repair use it.
So the page and the connector produce the same entry by construction.

| Writer | Change |
|---|---|
| `categorize_bank_transaction` (5 arguments) | A category change reverses the entry and posts a new one. A split line can get one category |
| `categorize_bank_transaction` (3 arguments) | The same entry. It refuses a split and a transfer, because a background job calls it |
| `split_bank_transaction`, `categorize_bank_transaction_split` | The parts must match to the cent. Local date |
| `bulk_categorize_bank_transactions` | New argument `p_source` (`user`, `ai`, `connector`). It locks all lines first |
| Rule sweep | A percentage rule gives the last cents to the largest part. It does not change a transfer |
| `mark_as_transfer` | One entry with the outflow line as its reference. Each side uses `ledger_account_for_bank`. `LG042` when a line is already in a transfer, or when both sides have the same account |
| Expense match and its undo | The undo reverses the entry. It does not delete it |
| `apply_reconciliation_adjustment` | Off, and closed to each role. The page shows the difference only |
| `post_asset_depreciation` | New arguments `p_entry_date`, `p_source`, `p_skip_rebuild`. An overlap is refused. `calculate_asset_depreciation` decides the amount, so package 8 owns the cents of the last month |

Package 5 replaces the opening balance of the browser. That hook does not change here.

**Brands.** `ledger_category_lines` puts `resolve_segment` on each category line.
The `segment_id` of a split part wins. When a caller sends split parts with no
`segment_id`, each part keeps the brand of its old split row.

### 3.3 Delete, exclude and undo

A `BEFORE DELETE` trigger on `bank_transactions` reverses the entries. It covers
the RPCs, a direct delete, a job and the cascade. A trigger on `connected_banks`
does the whole bank in one step. A restaurant delete skips both, because the
ledger goes away too.

The delete of one side of a transfer reverses the transfer. The other side goes
back to For Review. The foreign key `transfer_pair_id` is now `ON DELETE SET NULL`.

An exclude keeps the category and the split rows, and it needs a reason. `LG042`
refuses a line of a transfer and a line with a matched expense.

`uncategorize_bank_transaction` (new) undoes a category, a split or a transfer.

**What the user sees for a closed month.** Nothing changes, and the message is:

| Action | Message |
|---|---|
| Categorize | `Cannot categorize transaction in closed fiscal period. The date 2020-01-15 is in a closed fiscal period` |
| Split | `Cannot split transaction in closed fiscal period. ...` |
| Transfer | `Cannot record a transfer in closed fiscal period. ...` |
| Delete | `Cannot delete a transaction in closed fiscal period. ...` |
| Exclude | `Cannot exclude a transaction in closed fiscal period. ...` |
| Bulk categorize | The line is in the "skipped" list, with the reason `closed_period` |
| Bank disconnect with "delete the data" | The lines of the closed month stay. The dialog and the reply say so |

### 3.4 The database rules (migrations `20261226012000` and `20261226013000`)

- A deferred constraint trigger checks each entry at commit: two or more lines,
  debits equal credits, and the header has the same totals.
- `journal_entry_lines_one_side` is `NOT VALID`. It checks new rows only, so an
  old row does not block the migration.
- **Order of the release:** the hook `useCalculateOpeningBalance` saves the header and
  the lines in two requests. The constraint refuses the first one. So part 3 and
  package 5 must go to production together.
- The access check is now in each function that posts, and also in
  `split_asset`, `rebuild_account_balances`, `check_reconciliation_boundary` and
  eight functions that write sales or daily results. The anonymous role lost
  `EXECUTE` on all of them.

### 3.5 The check and the repair (migration `20261226014000`)

`get_ledger_check(restaurant_id)` is for owners. It lists seven faults: `no_entry`,
`bank_line_gone`, `not_balanced`, `more_than_one_entry`, `entry_without_category`,
`category_differs` and `automatic_adjustment`. The older split undo makes the fifth.
The older connector makes the sixth. The older bank sync makes the last. The page is
Financial Statements, "Check ledger". It shows the repair preview too.

`repair_ledger(restaurant_id, rows, confirm = false, preview_token = NULL)` takes those rows. The
default is a preview, and a preview writes nothing. The app never sends
`confirm = true`. A confirm needs the `preview_token` of the current preview. If the
data changed, the repair raises `LG043`. The repair skips a closed month. It asks for a person when the
data does not say what is correct: a reconciled line, an inactive category, a
manual entry, or an automatic adjustment.

### 3.6 Model

`specs/tla/ledger-bank-posting/BankPosting.tla`, ten configs, all as expected:

| Config | Expected | Guard |
|---|---|---|
| (default), `_Bulk`, `_TransferCategorize`, `_TransferDelete`, `_TwoTransfers` | pass | |
| `_NoRowLock` | violation | the row lock |
| `_UnsortedRows` | deadlock | the `id` order |
| `_PeriodBeforeRows` | deadlock | all rows before the period |
| `_NoTransferCover` | violation | the transfer reversal |
| `_NoReverseOnDelete` | violation | the reversal on delete |

## 4. Red output

### 4.1 Shared functions

```
FAIL 81_bank_transaction_entry.test.sql
psql:/home/user/nimble-pnl/supabase/tests/81_bank_transaction_entry.test.sql:53: ERROR:  function post_bank_transaction_entry(uuid, jsonb) does not exist
0 of 1 files pass
```

### 4.2 Writers, removal, constraints, check and repair

Each file stops or fails because the new behavior is not there. Example: the first
line of `81_ledger_check_repair` shows the `status` fault of `mark_as_transfer`.
```
81_bank_writers:
 not ok 6 - a category change writes no reclassification entry
 not ok 8 - the original, the reversal and the new entry all stay
 not ok 10 - the split has the correct net balance
 not ok 13 - a split that is one cent short is refused
 not ok 14 - the refused split changes nothing
 not ok 16 - the new split replaces the old split
 not ok 18 - the split rows are gone
 not ok 20 - the older split function has the correct net balance
 ERROR:  function bulk_categorize_bank_transactions(uuid[], uuid, uuid, boolean, unknown) does not exist
81_bank_line_removal:
 not ok 3 - a delete reverses the entry
 not ok 4 - the entry and its reversal stay
 not ok 6 - a bulk delete reverses each entry
 not ok 8 - a direct delete reverses each entry
 not ok 9 - a delete also reverses an older reclassification entry
 ERROR:  invalid input value for enum transaction_status_enum: "categorized"
81_other_posting:
 not ok 2 - month two posts
 not ok 3 - month three posts
 not ok 4 - three months add up to the cost
 not ok 5 - the asset is fully depreciated
 not ok 6 - each month has its key
 not ok 7 - a month posts one time
 not ok 8 - an overlap is refused
 not ok 9 - a closed month refuses depreciation
 ERROR:  function set_opening_balance(uuid) does not exist
81_ledger_constraints:
 not ok 2 - an unbalanced entry fails at commit, also when its header totals match
 not ok 3 - an entry with no lines fails at commit
 not ok 4 - header totals that differ from the lines fail at commit
 not ok 5 - a negative line is refused
 not ok 6 - a line with no amount is refused
 not ok 7 - a line with two sides is refused
 not ok 8 - the delete of one line fails at commit
 not ok 9 - a change of one line fails at commit
 not ok 10 - a false reversal cannot skip the balance check
 not ok 13 - the old entry and its opposite net to zero
 not ok 14 - the line rule does not check old rows, so they do not block the migration
 not ok 15 - a client cannot insert an entry
 not ok 16 - a client cannot change a line
 not ok 17 - a client cannot delete an entry
 not ok 18 - a client can read the entries
81_ledger_check_repair:
 ERROR:  invalid input value for enum transaction_status_enum: "categorized"
```

Vitest:
```
      Tests  4 failed | 29 passed (33)
 FAIL  tests/unit/bankCategorize.test.ts [ tests/unit/bankCategorize.test.ts ]
 FAIL  tests/unit/deleteBankData.test.ts [ tests/unit/deleteBankData.test.ts ]
 FAIL  tests/unit/useCalculateOpeningBalance.test.ts > useCalculateOpeningBalance > calls set_opening_balance and writes no table from the browser
 FAIL  tests/unit/useCalculateOpeningBalance.test.ts > useCalculateOpeningBalance > raises the database error
 FAIL  tests/unit/usePendingOutflows.test.ts > usePendingOutflowMutations > confirmMatch > marks a no-category outflow as categorized when the matched transaction already has a journal entry
 FAIL  tests/unit/useRevertSplit.rulesEvaluatedAt.test.tsx > revert-split mutations reset rules_evaluated_at > useRevertBankTransactionSplit calls uncategorize_bank_trans
 Test Files  5 failed (5)
AssertionError: expected "vi.fn()" to be called with arguments: [ …(2) ]
AssertionError: expected [Function] to throw error including 'Opening balance already set' but got 'Cannot read properties of undefined (…'
Error: Failed to resolve import "../../supabase/functions/_shared/accounting/bankCategorize" from "tests/unit/bankCategorize.test.ts". Does the file exist?
Error: Failed to resolve import "../../supabase/functions/_shared/accounting/deleteBankData" from "tests/unit/deleteBankData.test.ts". Does the file exist?
TypeError: Cannot read properties of undefined (reading 'select')
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 4 ⎯⎯⎯⎯⎯⎯⎯
```

## 5. Old tests that change

| Test | Change | Reason |
|---|---|---|
| `22_bulk_categorize_bank_transactions`, test 10 | It checks for one active `bank_transaction` entry on the new category, not for a `RECLASS-` entry | Rule 4 |
| `23_backfill_bank_transaction_journal_entries` | The same fixtures and row rules run on `repair_ledger`. The four result tests use its result shape | The repair replaces the backfill |
| `66_categorize_local_entry_day`, heal | It reads the active entry | The old entry stays, with a reversal |
| `69_auto_link_pending_outflows`, scenarios 21 and 23 | It counts active entries, and it expects no `RECLASS-` entry | Rule 4 |
| `70_unlink_pending_outflow`, full revert | It counts active entries | The undo reverses the entry |
| `70_unlink_pending_outflow`, scenario E | The setup clears the user claims before the sweep | The setup only. The sweep runs as a job, and the kernel now checks a signed-in user |
| `23_asset_quantity` | The setup gives the test user a role | The setup only. `split_asset` checks the access |
| `useRevertSplit.rulesEvaluatedAt.test.tsx` | It checks the call of `uncategorize_bank_transaction` | `81_bank_line_removal` checks `rules_evaluated_at` |

## 6. Notes for other packages

- **Package 4.** "Mark as transfer" for many lines (`src/hooks/useBulkTransactionActions.tsx`,
  `useBulkMarkAsTransfer`) writes `is_transfer` directly. It posts no entry, and it
  keeps the entry of the old category. The import code writes a random
  `transfer_pair_id` (`src/hooks/useBankStatementImport.tsx:819-821`), which the foreign
  key refuses, and the code ignores that error.

## 7. Green output

| Check | Result |
|---|---|
| `dev-tools/accounting-db.sh test` | 280 of 280 files pass |
| `tlc.sh all specs/tla/ledger-bank-posting` | 10/10 configs |
| `dev-tools/ledger-race.sh` | 12 of 12 checks |
| Vitest, all files | 15040 pass, 2 skipped |
| `npm run typecheck`, `npm run lint` | rc=0 |
| Playwright: income statement, balance sheet, expense match, auto-link, bank delete | 5 of 5 pass |

The edge functions ran later: see part 8.

## 8. Access review and the run of the edge functions

- Each reader of sales and bank patterns checks its view right. The server
  functions are closed to signed-in users. `81_access_review` has the tests.
- `post_asset_depreciation` accepts the sources `user` and `connector` from a
  signed-in user. A job can send each source.
- **New rule for the bulk save.** The same category on a line with no active entry
  posts the missing entry. Test 9 of `22_bulk_categorize_bank_transactions` asserts
  the exact entry. Before, it asserted that no entry exists.
- `20261226120000_ledger_last_rights.sql` runs after all packages, because it
  changes the rights of objects of packages 3, 8 and 9.
- `ai-execute-tool`, `mcp` and `categorize-uncategorized-transactions` ran on the
  local stack with real local users. Their entries equal the entries of the page.
- That run found one fault: a batch of 560 lines failed with `URI too long`. The
  tool now reads 150 ids in each request.
- `stripe-disconnect-bank` did not run to its end: it needs a Stripe key.
