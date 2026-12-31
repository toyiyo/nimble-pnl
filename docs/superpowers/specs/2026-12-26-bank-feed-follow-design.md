# A stored bank line follows its Stripe transaction: design

Date: 2026-12-26
Scope: `stripe-sync-transactions`, its planner, one migration, one review section on the
Banking page. All data in the tests and in this document is invented.

**Changed on 2026-12-30:** the sync and the owner repair no longer exclude a canceled line. See
`docs/superpowers/specs/2026-12-30-bank-feed-good-copy-design.md`. It replaces each rule for `void` in
this document.

## 1. Problem

The planner gives `skip_existing` when the Stripe ID exists
(`supabase/functions/_shared/bankTransactionRekey.ts:165-166`). The function then does
nothing (`supabase/functions/stripe-sync-transactions/index.ts:274-277`). Thus:

1. A `pending` line stays `pending` after the bank posts it.
2. A hold that the bank canceled (`void`) stays in the books as a cost.
3. A line keeps the hold amount when the final amount is different.

Two more defects are in the same code:

4. The function reads `txn.posted_at` (`index.ts:293`, `index.ts:357`). The Stripe object has
   no such field. The field is `status_transitions.posted_at`. Thus `posted_date` is null on
   every line that the sync stores.
5. A new transaction with the status `void` becomes a normal line (`index.ts:344-365`). A rule
   can then give it a category.

## 2. Facts

### 2.1 Stripe

Source: <https://docs.stripe.com/api/financial_connections/transactions/object> and
<https://docs.stripe.com/financial-connections/transactions>, read on 2026-12-26.

| Question | What the documentation says |
|---|---|
| Status values | `pending`: "This transaction is processing and does not yet affect the account's balance." `posted`: "This transaction has processed and affects the account's balance." `void`: "This transaction has disappeared and no longer affects the account's balance." |
| Does the ID stay? | One object carries `status_transitions` ("The timestamps at which the transaction status was updated.") with `posted_at` and `void_at`. `transaction_refresh` is "The token of the transaction refresh that last updated or created this transaction." Stripe thus updates one object in place. **No sentence says that the ID never changes.** The re-key step stays necessary. |
| Can the amount change? | **The documentation does not say.** The task reports production lines with this change. The design accepts it. |
| Order of copies | `updated`: "Time at which the object was last updated." |
| History | "up to the last 180 days of transaction history". An older line can never get an update. |

### 2.2 Other writers of `bank_transactions`

| Writer | Effect on Stripe lines |
|---|---|
| `stripe-financial-connections-webhook` | None directly. It calls `stripe-sync-transactions` (`index.ts:153`, `:344`, `:436`). Two runs can thus overlap. |
| `stripe-verify-connection-session` | None directly. It calls the same function (`index.ts:178`). |
| Statement import | It adds lines with its own IDs (`src/hooks/useBankStatementImport.tsx:462`). The planner ignores them (`bankTransactionRekey.ts:138`). |
| Ledger functions | They lock the line with `ledger_lock_bank_lines` (`supabase/migrations/20261226010000_ledger_bank_entries.sql:10`), then read it again. |
| Restore of a deleted line | It inserts a row with no `raw_data` (`20261226011000_ledger_writers.sql:915`). |
| Cron `post-card-deposits` | It gives a deposit its category (`20261226020400_card_deposit_posting.sql:1386`, `:429`). |
| Cron `resolve-pending-transfer-checks` | It joins a line to a waiting transfer (`20261226040100_bank_transfers.sql:142`). |
| Rule sweep | It gives a category to an open line (`20261226100200_ai_rule_sweep.sql:8`). |

No scheduled function stores or updates the Stripe values. The jobs change only the category and
the transfer state. After a void, the line is excluded, and each job ignores it. After a new
amount, the line keeps its category, or it is open and the jobs read the new amount.

`set_reconciliation_lines_cleared` locks the reconciliation, not the bank line
(`20261226060000_ledger_reconcile_close.sql:764-797`). Section 4.5 fixes this.

### 2.3 Ledger functions

- `exclude_bank_transaction` refuses a reconciled line, a transfer and a matched expense
  (`supabase/migrations/20261226011000_ledger_writers.sql:566`). It reverses the entry and sets
  `excluded_reason`.
- `post_bank_transaction_entry` uses the amount on the line. It refuses an excluded line
  (`20261226010000_ledger_bank_entries.sql:164`, `:189`).
- `ledger_reverse_bank_lines` reverses each active entry (`:254`).
- `ledger_set_bank_category` finds the brand again. It also writes a reclassification
  (`20261226011000_ledger_writers.sql:74`). **This design does not use it.** The category does not
  change, so the design posts the old category line with the new amount.
- `bank_entry_other_lines` returns the lines of an entry without the bank line
  (`20261226040000_bank_account_links.sql:157`).
- `undo_exclude_bank_transaction` posts the old entry again (`20261226040300_bank_review.sql:15`).
- `assert_repair_confirmed` and the preview and apply pair give the repair pattern
  (`20261226040200_bank_repairs.sql:7`, `:176`, `:205`).

## 3. Rules

### 3.1 What counts as a change

The planner and the SQL compare the Stripe ID, `status`, `amount`, `status_transitions`,
`description` and `transacted_at` with `raw_data`. A change of `updated` alone is not a change
of the line, but the sync stores the newer copy. Two more cases need work, also when the copy is equal to `raw_data`:

- The line has a review row. If the newest copy equals the line, the sync deletes the row. The planner
  does not send the same copy again for an `older_line` row. This is also true for a dismissed row,
  until a person excludes the line.
- Stripe says `void` and the line is not excluded. Defect 5 made such lines.

A copy is **stale** when one of these is true:

- Its `updated` is less than the `updated` of the stored copy with the same Stripe ID, or of the
  copy in the review list.
- It says `pending` and the line is `posted` or `void`.

A stale copy changes nothing.

The bank can change a value and then change it back. The sync stores the newer `updated` of the equal copy,
in the line and in the review list. Thus a slow run cannot bring the middle copy. The result is `unchanged`.

### 3.2 What the sync does with a change

"Facts" are `status`, `posted_date` and `raw_data`. A status of `reconciled` stays.

| Line | Same amount, not void | New amount | Void |
|---|---|---|---|
| Not categorized | Facts | Facts and amount. If a transfer waits for this amount, the line gets `transfer_check_pending`, and the job that exists joins it. | Facts, excluded |
| One category, one correct entry | Facts | Facts, amount, entry posted again with the same category, brand and text | Entry reversed, facts, excluded |
| Excluded by a user | Facts | Facts and amount. It stays excluded. | Facts. The reason of the user stays. |
| Deleted by a user | Nothing. The tombstone stays. | Nothing | Nothing |
| Excluded because the bank canceled it, and Stripe now reports `posted` | Facts, and review `returned` | The same | - |
| **Blocked** (3.3) | Facts | **Review** | **Review** |

The sync finds the blockers (3.3) before it uses the first two rows of this table. A new amount of
0 has no entry, and that is correct.

A posted proposal of the AI or of a rule (`bank_transaction_proposals`) gets the ID of the new entry,
so that its undo still operates. A `pending` split proposal becomes `superseded` when the amount
changes.

The reason of an excluded line is `The bank canceled this transaction (Stripe status: void)`.

The `description` and the `transaction_date` of the line do not change. Rules, notes and closed
months use them. `raw_data` holds the new values.

### 3.3 Lines that need a person

The sync changes **no amount, no entry and no exclude** on these lines. It adds one row to the review
list. The first reason that is true is the reason in the list. The list finds the reason again each
time it loads, so it never shows an old step. When no reason stays, the row says "Nothing stops this
change now".

| Reason | Test | What the person does |
|---|---|---|
| `closed_period` | The local date is in a closed month | Reopen the month. Only the owner can do this. |
| `reconciled` | `is_reconciled`, or a cleared mark in `bank_reconciliation_lines` | Undo the reconciliation or clear the old mark, on the Reconciliation tab |
| `reconciled`, detail `old_status` | The status `reconciled` with no mark. This test is the last one, so it never hides a different reason. | Accept. The status stays. |
| `transfer` | The line is in a transfer, or waits for its other side | Use Undo Transfer in the menu of the line |
| `expense_match` | `pending_outflows.linked_bank_transaction_id` | Undo the match on the Expenses page |
| `payroll`, `loan`, `asset` | `payroll_active_matches`; `active_loan_payments` and `active_loan_disbursements`; `active_asset_purchases` | Undo that match first |
| `deposit` | A confirmed `deposit_match_links` row, a `card_deposit_paid_days` row, or `card_deposit_is_ours` | The app has no undo of this match. For a void, exclude the line. The sync then follows the cancel. For a new amount, use Keep as is and a journal entry. |
| `split` | The line has splits | Accept. See below. |
| `entry_differs` | The active entry is not one correct entry for the category and the amount | Choose a different category, and then the correct one. For a void, Accept reverses the entry. |
| `not_posted` | The ledger refused the entry. `detail` has the message. | Fix the cause |
| `returned` | The bank canceled the line, then posted it | Accept puts the line back, with the logic of `undo_exclude_bank_transaction`. Without a category it goes to "For review". |

**Accept** applies the change now. It refuses with LG042 when a step stays.

Accept and Keep as is send the new status and the new amount that the screen showed. The function
compares them with the review row before the lock and again after it. If the bank changed the line
again, the function refuses with LG042. Accept also refuses a split that the person did not confirm,
or that is newer than the confirm. It also refuses a change that a different screen kept with "Keep
as is". An undo ends only the choice of the same user.

**Keep as is** stops the change. The sync skips a change with the same status and amount, also after
the blocker is gone. The row comes back only when Stripe reports a different status or amount. The
toast has an "Undo" button.

If a person deletes the blocker and did not choose "Keep as is", the next sync applies the change.

**Split.** A person cannot split a line for a new total before the line has it. Thus "Accept" changes
the amount, reverses the entry, deletes the split and sends the line to "For review". For a void,
"Accept" reverses the entry and excludes the line. A dialog says this first, with both totals.

### 3.4 Old differences

The first run after the release finds each old difference. A repair of existing rows needs the
owner. Thus the sync **holds** a change with the reason `older_line` when all three are true:

- The line is older than the release, or it has no `raw_data`.
- The status or the amount is different, or the line is `void` and not excluded.
- Stripe gives no transition time at or after the release. The time is `void_at` for a void, and
  `posted_at` for all other changes. A null time also holds the line.

`updated` is not in this rule, because Stripe can update an old object again.

The hold stays until the owner decides. A newer copy only refreshes the row. **Accept** and **Keep as
is** refuse an `older_line` row, so a manager cannot go around the owner.

The migration stores the release time in the table `bank_feed_start`, which has one row. No
existing row of any other table changes.

The owner sees a preview, confirms it, and the repair applies the changes of 3.2. A blocked line
moves to the review list with its reason. The token of the next part comes from the approved lines only.
If a sync adds a line during the repair, the next part fails with LG043. The owner then
reads a new preview. The hold also applies to a status change alone. One rule
is clear: **no old line changes its status or its amount before the owner approves**.

## 4. SQL (`20261228030000_bank_feed_follow.sql`)

### 4.1 Tables

```sql
bank_feed_start   (only_row boolean PRIMARY KEY DEFAULT true CHECK (only_row),
                   started_at timestamptz NOT NULL DEFAULT now())

bank_feed_changes (bank_transaction_id uuid PRIMARY KEY,
                   restaurant_id uuid NOT NULL,
                   reason text NOT NULL CHECK (...), detail text,
                   stripe_data jsonb NOT NULL,
                   new_status transaction_status_enum NOT NULL, new_amount numeric(15,2) NOT NULL,
                   dismissed_at timestamptz, dismissed_by uuid,
                   created_at, updated_at,
                   FOREIGN KEY (bank_transaction_id, restaurant_id)
                     REFERENCES bank_transactions (id, restaurant_id) ON DELETE CASCADE)
-- index (restaurant_id, reason)
```

RLS is on for both tables. No policy exists, and `anon` and `authenticated` have no rights. The app
reads through functions.

### 4.2 Functions

| Function | Caller | Purpose |
|---|---|---|
| `bank_feed_facts(jsonb)` | internal, immutable | The compared fields of a Stripe object |
| `bank_feed_void_reason()` | internal, immutable | The reason of an excluded `void` line |
| `bank_feed_step(line, status, amount)` | internal | What the change does: `void`, `amount`, `returned`, `facts` or `none` |
| `bank_feed_blocker(line, step)` | internal | The reason of 3.3 with its detail and `can_accept`, or no row |
| `bank_feed_hold(line, stripe, status, amount, reason, detail)` | internal | Adds or changes a review row |
| `bank_feed_assert_review(txn, new_status, new_amount)` | internal | The checks of accept and dismiss |
| `bank_feed_repair_rows(restaurant)` | internal | The rows and the row keys of the preview |
| `bank_feed_apply_line(uuid, jsonb, text)` | internal | One line. Modes: `sync`, `repair`, `accept`. The caller holds the row lock. |
| `apply_bank_feed_updates(restaurant, bank, txns)` | service role only | One batch, 200 transactions maximum. Returns one count for each result. |
| `get_bank_feed_changes(restaurant, limit)` | `view:transactions` | The review list, without `older_line`, with the current reason, `can_accept` and the full count |
| `accept_bank_feed_change(txn, new_status, new_amount, split_key)` | `edit:transactions` | Apply now, or refuse with LG042 and the next step |
| `dismiss_bank_feed_change(txn, new_status, new_amount, undo)` | `edit:transactions` | Keep the line, or undo that choice |
| `preview_bank_feed_repair(restaurant, row_limit)` | owner | Counts for each result, rows, and a token of line, status, amount and reason. It changes nothing. |
| `apply_bank_feed_repair(restaurant, token, confirm, limit)` | owner | One part. Returns `moved`, `applied`, `sent_to_review`, `remaining`, `next_token`. `moved` counts applied and blocked lines, because `runRepairParts` stops at 0. |
| `get_old_pending_bank_lines(restaurant, days)` | `view:transactions`; null restaurant = service role only | Read-only report: one row for each restaurant and bank account |

Each function that reads a table is `SECURITY DEFINER`. All functions have a fixed `search_path`. The
migration revokes `PUBLIC`.

### 4.3 Order in one batch

1. Check the caller. Check that the batch has 200 items or fewer.
2. Find the lines by Stripe ID, restaurant and bank. Lock ALL of them in id order with
   `ledger_lock_bank_lines`.
3. For each line, read it again and decide. Read the old category line with the OLD amount. Call
   `ledger_assert_open_date` before each change, also for a line with no entry. Post in a
   subtransaction. LG002 becomes `closed_period`. An `LG` error becomes `not_posted`. A deadlock, a
   lock error or a timeout goes to the caller, and the next run tries again.
   After 5 seconds, stop and return the IDs that remain.
4. Refresh the balances of all changed accounts one time.

This is the lock order of the kernel: all bank rows, then the period, then the entry, then the
accounts. The planner's result is only a hint. The decision under the lock is the rule.

A second run with the same data finds equal facts and an equal `updated`, and it writes nothing.

A new amount or a cancel also ends each pending suggestion that uses the line. The suggestion has the old
values, so nobody can accept it.

### 4.4 Undo of an exclude

A small trigger refuses the undo of an exclude while the status is `void` (LG042). Without
this trigger, one click puts a canceled hold back in the books. An old line can keep the status
`reconciled`, so the trigger also reads `raw_data` of a Stripe line.

### 4.5 Changes to code that exists

- `set_reconciliation_lines_cleared` also locks its bank lines before it adds a mark, the same as
  `finish_bank_reconciliation` (`20261226060000_ledger_reconcile_close.sql:867-873`). If a different
  transaction reversed an entry during the wait, it refuses the mark (LG063). The race script showed
  that the lock alone is not sufficient.
- The trigger `bank_transactions_guard_client_update` also protects `status`, `raw_data`,
  `posted_date`, `stripe_transaction_id` and `created_at`. The sync trusts these fields. No client code updates
  them: `src/hooks/useAttachments.ts:234` changes only the invoice link.
- A new trigger refuses a client insert with a Stripe ID (`fctxn_`). The statement import uses `csv_`
  and `manual_`.

## 5. Edge function

- New decision `update_existing` for the cases of 3.1. The function also reads the review rows of the
  bank, so that the planner can send these lines.
- A re-key looks at the status, in this order:
  1. Each new Stripe ID takes a row with the same status.
  2. A `posted` copy takes a `pending` row. A `pending` copy can be old, so it takes a `posted` row.
  3. A `void` copy takes a `pending` row last, so it cannot take the row of a `posted` copy.
  4. A copy takes a row with no status only when no better row is there.
  5. A `void` copy and a `posted` row never join, and a `posted` copy and a `void` row never join.
- `rekey_row` changes only `stripe_transaction_id`. The same transaction then goes to
  `apply_bank_feed_updates`. If the run stops between the two steps, the stored `raw_data` still has
  the old ID. The next run sees the difference and completes the work. Until then, a review row of the
  old ID stays out of the list, of Accept, of Keep as is and of the owner repair. Without this, a
  cancel of the old ID can exclude the line of the new ID.
- The update batches run one after the other, 200 at a time.
- If a batch fails, the run does not set `last_sync_at`, the same as for a failed re-key
  (`index.ts:386-392`).
- `posted_date` comes from `status_transitions.posted_at`.
- A new `void` transaction is stored as excluded. It never enters the books.
- The response has the new counts `updated` and `needsReview`.

Known limit: when Stripe gives a new ID to a line that waits for review, the re-key can miss it,
because the stored amount is the old one. The duplicate section then shows both lines only if the
amounts are equal.

## 6. UI

In `BankReviewPanel` (`src/components/banking/BankReviewPanel.tsx:47`), above the other sections:

- **"Changes from the bank"**, new file `BankFeedChangesSection.tsx`. Each row shows the date, the
  description, the bank, the old and new amount or "canceled by the bank", and one sentence that
  says what to do and where. Buttons: "Accept" (hidden while a step stays) and "Keep as is". The
  `aria-label` has the action, the description and the amount.
- A user without `edit:transactions` sees no buttons. A user who is not the owner sees "Ask the owner
  to reopen March 2026".
- The section has its own skeleton row, and its own error text with "Try again".
- After an action, the focus moves to the section.
- One confirm dialog at list level for a split.
- **Owner repair**: one row with "Check" opens `BankFeedRepairDialog.tsx`, with the pattern of
  `TransferClearingRepairDialog.tsx`. It shows the counts for each result before the checkbox. It
  stays open and shows "12 changed. 3 need your review."
- **Old pending lines**: "4 transactions in Checking are pending for more than 14 days. Compare them
  with your bank statement. Exclude the ones that the bank canceled." Lines with a change
  from the bank are not in this count.
- The preview of the owner repair checks each held line. It loads with the page, after a sync, after a
  repair, and when the dialog opens. It does not load again after each category.
- "Undo Exclude" does not show on a line that the bank canceled (`MemoizedTransactionRow.tsx`,
  `BankTransactionCard.tsx:250`).

`useSyncBankTransactions.tsx` uses the new counts: "3 new, 5 updated, 2 need your review." It calls
`invalidateBankLedgerQueries`. The undo of a reconciliation, a reopen of a month and the undo of an
expense match also refresh the review list.

The hook is `src/hooks/useBankFeed.ts` (React Query, `staleTime` 30000; the preview has 0). The new
query keys go in `BANK_LEDGER_QUERY_KEYS` (`src/lib/bankLedgerQueries.ts:4`).

## 7. TLA+ check

Model: `specs/tla/ledger-bank-feed/LedgerBankFeed.tla`. One line, two sync runs, two user actions
(split, exclude, reconcile, delete), two Stripe changes, and the next sync after all of them.

Invariants: `EntryMatchesLine`, `UserExcludeStays`, `NoSilentChange`, `NoOldData`, `Settled`.

```text
OK    LedgerBankFeed: pass (expected pass; 99524 distinct states found)
OK    LedgerBankFeed_NoBlockerCheck: violation (expected violation; 12402 distinct states found)
OK    LedgerBankFeed_NoClearLock: violation (expected violation; 15081 distinct states found)
OK    LedgerBankFeed_NoExcludeCheck: violation (expected violation; 12975 distinct states found)
OK    LedgerBankFeed_NoReviewInPlan: violation (expected violation; 71082 distinct states found)
OK    LedgerBankFeed_NoRowLock: violation (expected violation; 4697 distinct states found)
OK    LedgerBankFeed_NoStaleGuard: violation (expected violation; 31660 distinct states found)
---- 7/7 configs matched their EXPECT
```

`Settled` holds after the next sync, not after each run. Two overlapping runs can leave an old review
row until then. The model does not cover the period lock or the account locks.
`specs/tla/ledger-bank-posting` covers them.

## 8. Alternatives

| Choice | Why not |
|---|---|
| Update the rows from the edge function | The status, the amount and the entry then change in different requests. A crash leaves them different. |
| Apply old differences automatically | The task forbids it. The first run can change months that the owner already reported. |
| Delete a `void` line | The user loses the history, and the next sync needs a tombstone. |
| Post a correction entry for a split or a closed month | The rule for the shares is a decision of a person. |

## 9. Not in this change

- Old `posted` lines with a null `posted_date` (defect 4) keep it. `raw_data` has the value.
- Lines older than the 180 days of Stripe stay `pending`. The report shows them.
- The order of the release: the migration first, then the edge function.

## 10. Design review

The two reviewers of Phase 2.5 reported 22 concerns: 2 critical, 14 major and 6 minor. This document
has a rule for each one. The two critical concerns were a hold that `updated` could end (3.4) and a
wrong statement about the cron jobs (2.2).
