# A stored bank line follows its Stripe transaction: design

Date: 2026-12-26
Scope: `stripe-sync-transactions`, its planner, one migration, one review section on the
Banking page. All data in the tests and in this document is invented.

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

No scheduled function writes Stripe lines on its own.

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
`description` and `transacted_at` with `raw_data`. A change of `updated` alone is not a change.

A copy is **stale** when one of these is true:

- Its `updated` is less than the `updated` of the stored copy with the same Stripe ID, or of the
  copy in the review list.
- It says `pending` and the line is `posted` or `void`.

A stale copy changes nothing.

### 3.2 What the sync does with a change

"Facts" are `status`, `posted_date` and `raw_data`. A status of `reconciled` stays.

| Line | Same amount, not void | New amount | Void |
|---|---|---|---|
| Not categorized | Facts | Facts and amount | Facts, excluded |
| One category, one correct entry | Facts | Facts, amount, entry posted again with the same category, brand and text | Entry reversed, facts, excluded |
| Excluded by a user | Facts | Facts and amount. It stays excluded. | Facts. The reason of the user stays. |
| Deleted by a user | Nothing. The tombstone stays. | Nothing | Nothing |
| Excluded because the bank canceled it, and Stripe now reports `posted` | Facts, and review `returned` | The same | - |
| **Blocked** (3.3) | Facts | **Review** | **Review** |

The reason of an excluded line is `The bank canceled this transaction (Stripe status: void)`.

The `description` and the `transaction_date` of the line do not change. Rules, notes and closed
months use them. `raw_data` holds the new values.

### 3.3 Lines that need a person

The sync changes **nothing** on these lines. It adds one row to the review list. The first reason
that is true is the reason in the list.

| Reason | Test | What the person does |
|---|---|---|
| `reconciled` | `is_reconciled`, the status `reconciled`, or a cleared mark in `bank_reconciliation_lines` | Undo the reconciliation, then accept |
| `closed_period` | The local date is in a closed month | Reopen the month, then accept |
| `transfer` | The line is in a transfer, or waits for its other side | Undo the transfer, then accept |
| `expense_match` | `pending_outflows.linked_bank_transaction_id` | Undo the match, then accept |
| `other_record` | Payroll, loan, asset, register deposit | Change that record, then accept |
| `split` | The line has splits | New amount: split it again with the new total. Void: accept. |
| `entry_differs` | The active entry is not one correct entry for the category and the amount | Choose the category again, then accept |
| `not_posted` | The ledger refused the entry, for example the category is off. `detail` has the message. | Fix the cause, then accept |

When the blocker is gone, the next sync also applies the change.

**Split with a new amount.** A person cannot split a line for a new total before the line has it.
Thus `accept` on such a line changes the amount, reverses the entry, deletes the split and sends
the line to "For review". The dialog says this before the click.

### 3.4 Old differences

The first run after the release finds each old difference. The task says that a repair of existing
rows needs the owner. Thus the sync **holds** a change with the reason `older_line` when all three
are true:

- The sync stored the line before the release.
- The status or the amount is different.
- The Stripe event is before the release. The event time is `void_at` or `posted_at` for a new
  status, and `updated` for a new amount.

The migration stores the release time in the table `bank_feed_start`, which has one row. No
existing row of any other table changes.

The owner sees a preview, confirms it, and the repair applies the changes of 3.2. A blocked line
moves to the review list with its reason. The sync never applies an `older_line` row.

The hold also applies to a status change alone. One rule is clear: **no old line changes before
the owner approves**.

## 4. SQL (`20261226130000_bank_feed_follow.sql`)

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
| `bank_feed_blocker(uuid)` | internal | The reason of 3.3, or null |
| `bank_feed_apply_line(uuid, jsonb, text)` | internal | One line. Modes: `sync`, `repair`, `accept`. The caller holds the row lock. |
| `apply_bank_feed_updates(restaurant, bank, txns)` | service role only | One batch, 200 transactions maximum. Returns one count for each result. |
| `get_bank_feed_changes(restaurant, limit)` | `view:transactions` | The review list, without `older_line` |
| `accept_bank_feed_change(txn)` | `edit:transactions` | Apply now, or refuse with LG042 and the next step |
| `dismiss_bank_feed_change(txn)` | `edit:transactions` | Keep the line. The row comes back only if Stripe reports a new status or amount. |
| `preview_bank_feed_repair(restaurant, row_limit)` | owner | Token, counts and rows. It changes nothing. |
| `apply_bank_feed_repair(restaurant, token, confirm, limit)` | owner | One part. Returns `moved`, `remaining`, `next_token`. |
| `get_old_pending_bank_lines(restaurant, days)` | `view:transactions`; null restaurant = service role only | Read-only report: one row for each restaurant and bank account |

Each function is `SECURITY DEFINER` with a fixed `search_path`. The migration revokes `PUBLIC`.

### 4.3 Order in one batch

1. Check the caller. Check that the batch has 200 items or fewer.
2. Find the lines by Stripe ID, restaurant and bank. Lock ALL of them in id order with
   `ledger_lock_bank_lines`.
3. For each line, read it again and decide. Post in a subtransaction. LG002 becomes
   `closed_period`. A different error becomes `not_posted`. One bad line does not stop the batch.
4. Refresh the balances of all changed accounts one time.

This is the lock order of the kernel: all bank rows, then the period, then the entry, then the
accounts. The planner's result is only a hint. The decision under the lock is the rule.

A second run with the same data finds equal facts and writes nothing.

### 4.4 Undo of an exclude

A small trigger refuses the undo of an exclude while the status is `void` (LG042). Without it, one
click puts a canceled hold back in the books.

## 5. Edge function

- New decision `update_existing`. The planner sends only lines with a change that is not stale.
- `rekey_row` changes only `stripe_transaction_id`. The same transaction then goes to
  `apply_bank_feed_updates`. If the run stops between the two steps, the stored `raw_data` still has
  the old ID. The next run sees the difference and completes the work.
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
  description, the bank, the old and new amount or "Canceled by the bank", and one sentence for the
  reason. Buttons: "Accept" and "Keep as is". Both have an `aria-label` with the description.
- `accept` of a split asks for a confirmation in one dialog at list level.
- **Owner repair**: one row with "Check" opens `BankFeedRepairDialog.tsx`. It copies the pattern of
  `TransferClearingRepairDialog.tsx`: the report, a checkbox, then the button.
- **Old pending lines**: one line of text for each bank account with lines that are `pending` for
  more than 14 days. It has no button.

The hook is `src/hooks/useBankFeed.ts` (React Query, `staleTime` 30000; the preview has 0). The new
query keys go in `BANK_LEDGER_QUERY_KEYS` (`src/lib/bankLedgerQueries.ts:4`). The panel shows nothing
when all lists are empty. An error uses the alert that the panel has now.

## 7. TLA+ check

Model: `specs/tla/ledger-bank-feed/LedgerBankFeed.tla`. Two sync runs, two user actions (split,
exclude, reconcile, delete) and two Stripe changes on one line.

Invariants: `EntryMatchesLine`, `UserExcludeStays`, `NoSilentChange`, `NoOldData`, `NewestIsKnown`.

```text
OK    LedgerBankFeed: pass (expected pass; 66250 distinct states found)
OK    LedgerBankFeed_NoBlockerCheck: violation (expected violation; 8797 distinct states found)
OK    LedgerBankFeed_NoExcludeCheck: violation (expected violation; 8290 distinct states found)
OK    LedgerBankFeed_NoRowLock: violation (expected violation; 3538 distinct states found)
OK    LedgerBankFeed_NoStaleGuard: violation (expected violation; 15082 distinct states found)
---- 5/5 configs matched their EXPECT
```

The model covers one line. It does not cover the period lock or the account locks.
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
