# Package 4: bank accounts, transfers, exclusions and matches

Goal: each bank and card account has its own ledger account. The user can
categorize, split, match, transfer or exclude each bank line.

## 1. Success criteria

pgTAP files are in `supabase/tests/`. "Links" is `84_bank_account_links.test.sql`,
"Transfers" is `84_bank_transfers.test.sql`, "Review" is `84_bank_review.test.sql`
and "Repairs" is `84_bank_repairs.test.sql`.

| # | Criterion | Proof |
|---|---|---|
| C1 | A bank or card row links to one ledger account. A bank uses an asset account. A card uses a liability account. | Links |
| C2 | A row that holds the lines of two or more statement uploads cannot link until each upload has an account. | Links, Repairs |
| C3 | No posting function reads account `1000`. | Links |
| C4 | The bank repair has a preview that changes nothing. The run needs the owner, `p_confirm` and the token of the preview. It keeps the category, the split and the brand. | Repairs |
| C5 | A repair lists the lines of a closed month and does not change them. | Repairs |
| C6 | The app suggests two lines with opposite amounts, in two accounts, not more than five days apart. | Transfers |
| C7 | A transfer changes two bank accounts with one entry. Net income does not change. | Transfers |
| C8 | A card purchase and its payment count the expense once. | Transfers |
| C9 | A one-sided transfer posts now. The other line joins when it arrives and posts nothing. | Transfers, TLA+ `CountsOnce` |
| C10 | A retry, a second user, the bank sync and the rules sweep never count a line twice. | TLA+ `CountsOnce`, `NoLostOtherSide` |
| C11 | Undo of a transfer returns each line to the review list. | Transfers |
| C12 | An excluded line has no ledger effect. The function requires a reason. | Review |
| C13 | Undo of an exclude restores the same category or split. | Review |
| C14 | The review list shows two lines with the same account, amount and local date. The user decides. | Review |
| C15 | A match closes the expense. The expense and the bank line cannot match again. | Review, TLA+ `ExpenseOnce`, `LineOnce` |
| C16 | The app flags an open expense when its date is more than one year from its upload date. | `tests/unit/expenseUploadDate.test.ts` |
| C17 | A previewed repair moves the balances of the transfer clearing account and account `3010`. These accounts then stop. | Repairs |
| C18 | Staff, a user of a different restaurant and an anonymous caller cannot use these functions. | All four files |

## 2. Facts in the code before this package

| Fact | Location |
|---|---|
| A Stripe account has one row for each institution and mask. | `supabase/migrations/20260723130000_connected_banks_reauth_columns.sql:48-50` |
| A PDF import uses ONE shared row for the restaurant. One row can hold two accounts. | `src/hooks/useBankStatementImport.tsx:419-427`, `:925-960` |
| A CSV import adds a row with no mask, so one account can have two rows. | `src/components/BankCSVUpload.tsx:253-262`, `:338-347` |
| `mark_as_transfer` sets a `status` that the enum does not have. It fails. | `supabase/migrations/20251019180355_d2bfe819-d400-46cb-b127-b13330c9798e.sql` |
| The CSV import writes a random id to `transfer_pair_id`. The foreign key refuses it. The code ignores the error. | `src/hooks/useBankStatementImport.tsx:812-820` |
| "Mark as Transfer" sets only a flag. It posts no entry, and its undo does nothing. | `src/hooks/useBulkTransactionActions.tsx`, `useBulkMarkAsTransfer` |
| The match runs in three requests. A lost race categorizes the line and does not close the expense. | `src/hooks/usePendingOutflows.tsx`, `confirmMatch` |
| `exclude_bank_transaction` exists. No screen calls it. | `src/types/supabase.ts:12287` is the only use |

## 3. Design

### Links (`20261226040000_bank_account_links.sql`)

- `link_bank_ledger_account` links a row, or adds a new account and links it.
- A trigger on `connected_banks` checks the account type. A direct client update
  cannot skip the check.
- **The rule for the account.** First version: an asset with subtype `cash` or
  `bank`, or a liability with subtype `credit_card`. Now also permitted: an asset
  with subtype `other_current_assets`, `other_assets` or none, and a liability with
  subtype `other_current_liabilities`, `other_liabilities` or none. Real charts have
  bank accounts with these subtypes. The rule stays safe for four reasons:
  - It refuses each specific subtype, for example inventory, loan, receivable or
    fixed assets. It refuses income, expense and equity accounts.
  - When the bank gives the kind, a card needs a liability and a bank needs an asset.
  - It refuses the old transfer clearing accounts.
  - When the bank does not give the kind (CSV and PDF), the user chooses the type.
- `count_bank_lines_with_wrong_restaurant()` is a read-only count for the owner of
  the database. Validate the new foreign key when the result is 0.
- Two live rows cannot share one account. A disconnected row can share it,
  because a reconnect with no mask adds a second row for the same account. The
  screen shows such rows, because one bank line can then exist two times.
- A new link does not move old entries. The function returns the number of
  entries on the old account, and the screen offers the repair.

### Transfers (`20261226040100_bank_transfers.sql`)

- `bank_transactions.transfer_counter_bank_id` holds the chosen account of a
  one-sided transfer. The transfer waits while `transfer_pair_id` is NULL.
- The entry uses `reference_type = 'bank_transfer'`. The `reference_id` is the
  outflow, or the line that started a one-sided transfer. It does not change
  when the other line joins.
- The trigger `bank_transactions_join_transfer` joins the line in the
  transaction of its insert. It covers the Stripe sync, CSV, PDF and restore.
- The trigger never waits and never stops an import. If a user has the transfer
  lock, or an error occurs, the line gets `is_transfer` with no entry. It stays in
  the review list, and the rules must skip it. The line also gets
  `transfer_check_pending`. The job `resolve-pending-transfer-checks` looks again
  each 5 minutes. It joins the line or clears the two marks. A person can act first.
- A new link looks for open lines that a transfer waits for, and joins them.
- An automatic join refuses a reconciled line and a line that pays an expense.
- Two imports share the lock. A user takes it alone.
- Clients cannot write the columns that decide the ledger entry: the id, the amount,
  the currency, the date, the bank, the upload, the category and the state flags.
  They cannot write a split row. They can add an open line.
- `accept_bank_transfer` and `confirm_pending_outflow_match` have a last argument
  `p_source`: `user` (default), `connector` or `ai`. A different value gives `22023`.
  The job for clear transfers uses `rule`, which a request with a user cannot use. Design:
  [2026-12-31-auto-bank-transfers-design.md](../../superpowers/specs/2026-12-31-auto-bank-transfers-design.md).
  The new entry and the reversal of an earlier entry have this source. A join posts no
  entry, so its row in `ledger_history` has the source.
- Clients cannot call `mark_as_transfer`. They use `accept_bank_transfer`, which has more checks.
- Each transfer uses one currency. Each request refreshes the balances one time.
- The trigger joins a line with the exact opposite amount in the chosen account,
  from 5 days before to 30 days after the first line. The oldest transfer is first.
- After 30 days the transfer stays open. The screen lists it, and the user joins
  the line by hand.
- `create_one_sided_transfer` refuses when the other side is already in the
  chosen account. It returns that line, so that the user can pair the two.

**Lock order:** transfer lock (one for each restaurant), source rows by `id`,
period, reference, entry row, account rows.

### Exclusions, duplicates and matches (`20261226040300_bank_review.sql`)

- `undo_exclude_bank_transaction` posts the lines of the entry that the exclude
  reversed. It uses the current link for the bank line. The result is `restored`,
  `joined` (a transfer waits for the line) or `needs_review` (no usable entry).
- `duplicate_dismissed_at` records "not a duplicate". A new line with the same
  data shows the group again.
- `confirm_pending_outflow_match` does the match in one transaction. It locks
  the expense and then the bank line, in the order of the auto-link sweep. When the
  amounts differ it returns `amount_differs` until the caller sends `p_confirm_amount`.

### Changes from the bank (`20261228030000_bank_feed_follow.sql`)

A stored line follows its Stripe transaction. The rules, the blocked lines and the owner
repair are in `docs/superpowers/specs/2026-12-26-bank-feed-follow-design.md`. The lock order
is the same as here. A canceled line never leaves the books without a person
(`20261231010000_bank_feed_good_copy.sql`,
`docs/superpowers/specs/2026-12-30-bank-feed-good-copy-design.md`). `dev-tools/bank-feed-race.sh` checks the races on a local database.

### Repairs (`20261226040200_bank_repairs.sql`)

Nobody runs a repair without the owner.

Run them in this order: 3, 1, 2. The clearing repair stops accounts. The kernel
then refuses to post an old entry again when it uses such an account.

1. Bank repair: moves the bank line of each entry to the linked account.
2. Clearing repair: changes two clearing lines into one transfer. It lists each
   line with no partner. The user finishes these with a one-sided transfer.
3. Upload repair: moves the lines of one statement upload to its own bank row. The
   preview has a token and the lines that stop the move. The confirm needs the token.

## 4. TLA+ check

`specs/tla/ledger-bank-transfers/` has two modules.

- `LedgerBankTransfers`: two users, the bank sync, the rules sweep and the check job.
- `LedgerExpenseMatch`: three callers, two expenses and two bank lines.

```text
OK    LedgerBankTransfers: pass (expected pass; 1256279 distinct states found)
OK    LedgerBankTransfers_JobNoCheck: violation (expected violation; 25765 distinct states found)
OK    LedgerBankTransfers_LateJoin: violation (expected violation; 133843 distinct states found)
OK    LedgerBankTransfers_NoHold: violation (expected violation; 6005 distinct states found)
OK    LedgerBankTransfers_NoLinkJoin: violation (expected violation; 103490 distinct states found)
OK    LedgerBankTransfers_NoOtherSideCheck: violation (expected violation; 15974 distinct states found)
OK    LedgerBankTransfers_NoRowLock: violation (expected violation; 9429 distinct states found)
OK    LedgerBankTransfers_NoTransferCheck: violation (expected violation; 42904 distinct states found)
OK    LedgerBankTransfers_NoTransferLock: violation (expected violation; 16409 distinct states found)
OK    LedgerBankTransfers_NoUndoCheck: violation (expected violation; 229291 distinct states found)
OK    LedgerBankTransfers_TriggerWaits: violation (expected violation; 1623 distinct states found)
OK    LedgerExpenseMatch: pass (expected pass; 125532 distinct states found)
OK    LedgerExpenseMatch_NoLineCheck: violation (expected violation; 10678 distinct states found)
OK    LedgerExpenseMatch_NoLocks: violation (expected violation; 14685 distinct states found)
---- 14/14 configs matched their EXPECT
```

The model assumes that the other side arrives inside the join window. A line
that arrives later than 30 days stays in the review list, and a rule can
categorize it. The open-transfer list is the control for that case. The same list
is the control for a line that got its category before the link of its bank row.

## 5. Red state

Each failed test needs a function, a column or a rule that does not exist. The
error code `42883` means "function does not exist". The 26 tests that pass now
check that a refused action or a preview changes nothing.

```text
84_bank_account_links: exit 0, 0 ok, 25 not ok, # Looks like you failed 25 tests of 25
84_bank_repairs: exit 0, 6 ok, 29 not ok, # Looks like you failed 29 tests of 35
84_bank_review: exit 0, 8 ok, 30 not ok, # Looks like you failed 30 tests of 38
84_bank_transfers: exit 0, 12 ok, 40 not ok, # Looks like you failed 40 tests of 52
expenseUploadDate.test.ts: 1 failed file, "Failed to resolve import @/lib/expenseUploadDate"
```

## 6. Green state

The branch contains package 1 (`91f7ef80`). All results use its real functions.

```text
84_bank_account_links 39 ok, 84_bank_repairs 45 ok, 84_bank_review 55 ok, 84_bank_transfers 64 ok
all pgTAP files: 283 of 284 pass. 80_ledger_kernel test 35 fails (see below)
TLC: 11/11 configs matched their EXPECT
dev-tools/bank-transfer-race.sh: 10 ok
Vitest: 15048 passed, 2 skipped
typecheck: no error. ESLint: 0 errors
```

- `80_ledger_kernel` test 35 counts all rows of `ledger_history`. The test also
  links a bank, and that link now has a history row. The test must count only the
  rows with `entity_type = 'journal_entry'`. The integration owner has that file.
- Browser check on the local stack: link, bank report, transfer, card payment,
  duplicates, exclude and undo, old transfer accounts, and a width of 390 pixels.
  The PDF import and the edge functions were not in this check, because the edge
  runtime does not start in this container.
- Speed with 20,000 invented lines: suggestions 0.1 s, bank report 0.2 s, clearing
  report 0.2 s, 200 moved entries 1.5 s, 20 recorded pairs 1.1 s. The time of
  `move_statement_upload` was not measured.

## 7. The old match tests and their replacements

The match is now one database function. "Review" is `84_bank_review.test.sql`.
"Hook" is `tests/unit/usePendingOutflows.test.ts`.

| Deleted test in `usePendingOutflows.test.ts` | Replacement |
|---|---|
| blocks a match onto a transfer | Review: "a transfer line cannot match" |
| blocks a match onto a split parent | Review: "a split line cannot match" |
| blocks a match onto an excluded row | Review: "an excluded line cannot match" |
| should copy expense data to bank transaction | Review: "the expense closes", "the line keeps its notes and gets the notes of the expense" |
| blocks a different-category match with no journal entry | Changed: the match posts the missing entry. Review: "a line with a category and no entry gets its entry" |
| allows a different-category match with a journal entry | Package 1 `81_bank_writers`: a category change keeps one entry. The match calls that function |
| calls `categorize_bank_transaction` with the category and the merged notes | Review: "the expense counts once", "the line keeps its notes..." |
| calls the RPC before the `bank_transactions` update | Not necessary: one transaction. Review: "the refused matches count nothing" |
| sends a metadata-only update | Not necessary: the browser writes no table. Hook: "matches with one database call and no direct table write" |
| keeps the bank notes unchanged when they contain the notes | Review: "the match does not add the same note twice" |
| blocks a same-category match with no journal entry | Changed: Review: "a reversed entry does not count, so the match posts the entry" |
| allows a same-category match with a journal entry | Review: "a match with the same category keeps the entry and adds none" |
| marks a no-category outflow as categorized | Review: "the expense takes the category of the line" |
| does not copy the category with no journal entry | Changed: the match posts the entry, then copies the category. Same test as above |
| skips the RPC when the outflow has no category | Review: "a match with no category posts nothing" |
| shows the categorize reminder, shows the cleared toast | Hook: "shows the correct message when categorized is ..." |
| invalidates the ledger queries | Hook: "refreshes the ledger queries on success" |
| handles errors, reconciled guard, closed-period guard, generic copy | Hook: `maps the error "..."` (three cases). Review: "a closed month refuses the match", "the expense of the closed month stays open" |
| rejects an already-cleared outflow | Review: "a second bank line cannot use the same expense" |
| surfaces a lost compare-and-set race | `bank-transfer-race.sh`: "the second match is refused" |

## 8. The 12 findings of the independent review

Each finding has a red test in `84_bank_findings.test.sql`. Red: 6 ok, 43 not ok.

| # | Fix |
|---|---|
| 1 | The undo of an exclude joins the transfer that waits. It posts nothing. |
| 2 | The move compares all active entries with the present category. |
| 3 | A new link joins the open lines. The list also shows a line with a category. |
| 4 | An exclude always has an undo. A line with no usable entry goes to review. |
| 5 | A job clears `transfer_check_pending`. A mark that a person set stays. |
| 6 | Transfers, suggestions, the clearing repair and duplicates compare the currency. |
| 7 | Each request refreshes the balances one time. |
| 8 | The entry that a match posts has the brand of its category. |
| 9 | The link refuses an account that has a role in `ledger_account_roles`. |
| 10 | A match with two amounts asks first. |
| 11 | The upload move needs the token of its preview. |
| 12 | Clients cannot write the columns that decide the entry. |

Two reviewers then read the fixes. They found six more points in this package. All have
a red test and a fix: the row lock in the undo, a line that pays an expense, the `id` of a
line, the upload of a line, the bank id of a row, and the text of the link error.

Green state after the fixes:

```text
84_bank_account_links 39 ok, 84_bank_findings 70 ok, 84_bank_repairs 45 ok,
84_bank_review 55 ok, 84_bank_transfers 64 ok
TLC: 14/14 configs matched their EXPECT
dev-tools/bank-transfer-race.sh: 16 ok. dev-tools/ledger-race.sh: 12 ok
Vitest: 15305 passed, 2 skipped
all pgTAP files: 299 of 302 pass
```

`86_closed_month_posting`, `86_reconcile` and `86_reconcile_changes` fail in the same way
without these fixes. Run `bank-transfer-race.sh` last: its rows stay in the database.
