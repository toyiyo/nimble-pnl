# Keep the good copy of a canceled bank payment: design

Date: 2026-12-30
Scope: one migration, the owner report, the list "Changes from the bank", the counts of the sync.
All data in the tests and in this document is invented.

## 1. Problem

Some banks send two copies of one payment, with two Stripe IDs. They cancel one copy later. An older
cleanup kept one copy in the books and excluded the other one. The books can hold the copy that the
bank canceled.

- A canceled line that is not excluded gets the step `void` (`supabase/migrations/20261228030000_bank_feed_follow.sql:76`).
- The owner repair and the sync then reverse its entry and exclude it (`supabase/migrations/20261228030000_bank_feed_follow.sql:311`).
- No code looks for the excluded copy. The payment leaves the books and nothing replaces it.

## 2. Facts

| Fact | Source |
|---|---|
| An exclude writes the reason text in `excluded_reason`. It keeps the category and the split rows. | `supabase/migrations/20261226011000_ledger_writers.sql:602` |
| The app offers the reasons "Duplicate", "Personal" and "Not this restaurant", and a free text. | `src/components/banking/ExcludeTransactionDialog.tsx:20` |
| The older cleanup is not in the repository. Its reasons start with "Copy of". | Read-only query on production |
| `dismiss_bank_feed_change` keeps the line, with an undo. | `supabase/migrations/20261228030000_bank_feed_follow.sql:552` |
| After a dismiss, the sync skips the same status and amount. | `supabase/migrations/20261228030000_bank_feed_follow.sql:250` |
| A canceled line cannot return to the books. | `supabase/migrations/20261228030000_bank_feed_follow.sql:720` |
| `stripe_transaction_id` is unique. | `supabase/migrations/20251018183326_5da7500b-3a17-4a58-af24-d2175258f871.sql:112` |
| The re-key of a reconnect changes only the Stripe ID of a row. | `supabase/functions/stripe-sync-transactions/index.ts:304` |

## 3. The swap

**A swap exchanges the Stripe identity of the two rows. It does not move the books.**

| Column | Row in the books | Excluded row |
|---|---|---|
| `stripe_transaction_id`, `raw_data`, `posted_date` | From the good copy | From the canceled copy |
| `status` | From the good copy. A status of `reconciled` stays. | `void` |
| `excluded_reason` | null, as before | The same reason, as before |
| `amount` | No change | The amount of the payment. It differs only when a new amount waited for the owner. |
| All other columns, the entry, the split, each link | No change | No change |

The row in the books keeps its `id`. All links use this `id`: the entry, the split, the transfer pair,
the expense, the payroll, the loan, the asset, the deposit, the reconciliation mark, the brand and the
suggestions. Thus no link needs a move, no entry changes, and no balance changes. The same step works
for a split, a transfer, a match, a reconciled line and a closed month.

The date and the text of the row stay, as in the first design. `raw_data` holds the bank values.

The excluded row keeps its copy reason. If the bank posts that copy again, it stays excluded, because
the good copy is in the books. The trigger for canceled lines still refuses its undo.

### Alternatives

| Choice | Why not |
|---|---|
| Undo the exclude of the good copy, copy the category and the links, then exclude the canceled copy | It posts and reverses entries. It fails in a closed month. Each new link table needs new code. |
| Undo the exclude, and let the person enter the category again | The payment leaves the reports until the person does it. The owner has many lines. |

## 4. Rules

A line with the step `void` gets one of these results. The sync, the owner repair and the list use the
same function, so they cannot differ.

**A possible copy** has the same restaurant, connected bank, currency and signed amount. Its local date is
7 days or less from the line. Its reason starts with "Copy of" or "Duplicate". Its newest stored bank
value is not `void`. The newest value can wait in `bank_feed_changes`.

**A usable copy** also has no entry, no match, no transfer and no reconciled mark, and its bank values
belong to its Stripe ID and have the amount of the line. A line of a file import is not usable, because it has no bank values.

| Case | Sync and owner repair | List |
|---|---|---|
| One possible copy. It is usable and clear. | Swap | `copy_ready`: one button, and "Keep it" |
| More than one possible copy, or an unclear copy | Review `copy_choice` | One button for each usable copy, and "Keep it" |
| Possible copies, but none is usable | Review `copy_in_use` | "Keep it" |
| No copy | Review: the reason of the first design, `other_line` or `no_copy` | "Keep it". Also "Take it out", when no other step must come first. |

- **An unclear copy.** A person decides when one of these is true:
  - A different line in the books, in any bank account, also fits the copy. The copy can belong to that line, and a swap then
    counts one payment two times. The design review found this case.
  - The two lines have different Stripe accounts.
  - The copy is `pending` and the line is not.
- **`other_line`.** The bank can also cancel a hold and post the payment with a new ID, and that line is not
  excluded. The list shows the date and the text of that line. Without this, the user can keep one payment two
  times.
- **The newest amount counts.** An amount that waits for the owner counts as the amount of its line. Thus one
  part of the repair cannot change the result of a later part, and the token of the report stays correct.
- The rule is the same for a line with no category. That line can also be a real payment, and nobody can
  undo the exclude of a canceled line. Thus only a person takes a canceled line out.
- "Take it out" is refused while a possible copy exists. It needs a confirm, because no undo exists.
- "Keep it" is `dismiss_bank_feed_change`. It needs no new code.
- The person sends the ID of the copy. The function checks it again under the lock.
- A swap is permitted in a closed month. No entry, amount, category or date of that month changes.
  A canceled line with no copy in a closed month goes to review with `closed_period`, as before.

## 5. SQL (`20261231010000_bank_feed_good_copy.sql`)

| Function | Change |
|---|---|
| `bank_feed_is_copy_reason(text)` | New. The reasons of a copy. |
| `bank_feed_match(line)` | New. The link of a line, from `bank_feed_blocker`. The blocker and the copy check use it. |
| `bank_feed_newest(line)` | New. The newest bank values of a row, stored or held. |
| `bank_feed_same_amount(line)` | New. The other lines of the restaurant with this amount, stored or held. |
| `bank_feed_copies(line)` | New. The possible copies, with `usable` and `unclear`. |
| `bank_feed_lock(ids, canceled)` | New. Locks the lines and their possible copies in one id order. |
| `bank_feed_swap(line, copy, stripe, source)` | New. The three updates of section 3, and one history event. |
| `bank_feed_blocker` | Checks the copies first. It also returns `copy_id`. |
| `bank_feed_apply_line` | Does the swap. New argument: the copy that a person selects. New result: `swapped`. |
| `apply_bank_feed_updates` | Locks the copies too. It finds the row of each Stripe ID again after the lock, because a swap moves the ID. The cancel of a line in the books goes last in a batch. |
| `get_bank_feed_changes` | Each row has `copies`. |
| `accept_bank_feed_change` | New argument `p_copy_id`. |
| `bank_feed_repair_rows`, `preview_bank_feed_repair` | New result `swap` with the date and the text of the copy, and `swap_count`. No `void_count`, because the repair takes no line out. The row key has the ID of the copy. |
| `apply_bank_feed_repair` | A swap also completes a held change of the good copy. That line counts as moved. |

- All new functions are internal. No client role can call them.
- Lock order: the transfer lock, all bank rows in id order, then the kernel. The swap locks its copy with
  `NOWAIT`. The caller holds that lock already, so the wait occurs only for a copy that came late. The
  run then stops, and the next sync tries again.
- New index: `bank_transactions (restaurant_id, amount)`.
- The migration changes no row.

## 6. Edge function

The new result `swapped` counts as `updated`. The planner does not change: after a swap, each stored
ID agrees with its `raw_data`. Release the migration first.

## 7. UI

**Owner report** (`src/components/banking/BankFeedRepairDialog.tsx:19`). Each group has a name, a count
and one sentence:

| Group | Sentence |
|---|---|
| Swap to the good copy | The bank canceled the copy in your books. The good copy takes its place. Your totals do not change. |
| Get a new amount | The bank changed the amount. Your books get the new amount. |
| Needs your decision | Nothing changes now. You decide each one in the list "Changes from the bank". |
| Status only | We save the values of the bank. Your books do not change. |

**List** (`src/components/banking/BankFeedChangesSection.tsx:22`). A canceled line has "Keep it", and "Take
it out" or one button for each copy. "Take it out" opens a dialog
with its own title. The dialog says that no undo exists. Each copy shows its date and text.

## 8. TLA+ check

`specs/tla/ledger-bank-feed/LedgerBankFeedCopies.tla`: three copies, a sync, the owner repair, one user
action, any cancels and the next sync. `LedgerBankFeed.tla` now sends each cancel of a line in the
books to a person.

| Invariant | Meaning |
|---|---|
| `PaymentStays`, `NoSilentLoss` | The payment leaves the books only by a person, and never with "Take it out" while a good copy exists |
| `NotTwice` | One copy at most is in the books, unless a person puts one back |
| `NoVoidInBooks` | A stored cancel is never in the books |
| `OneRowPerId`, `KnownIsTrue` | A swap keeps the IDs and the status correct |
| `UserLineStays` | A swap never uses a line with a different reason |
| `NoChoiceByCode` | Code never selects one of more copies |
| `Settled` | After the next sync, each cancel is stored or waits for a person |

```text
OK    LedgerBankFeedCopies: pass (expected pass; 411723 distinct states found)
OK    LedgerBankFeedCopies_NoAskWhenMany: violation (expected violation)
OK    LedgerBankFeedCopies_NoAskWhenNone: violation (expected violation)
OK    LedgerBankFeedCopies_NoCopyLock: violation (expected violation)
OK    LedgerBankFeedCopies_NoCopySearch: violation (expected violation)
OK    LedgerBankFeedCopies_NoFindAgain: violation (expected violation)
OK    LedgerBankFeedCopies_NoReasonCheck: violation (expected violation)
OK    LedgerBankFeed: pass (expected pass; 102392 distinct states found)
```

The six older counterexamples of `LedgerBankFeed` still fail as expected. The first run of
`NoCopyLock` passed. The model then got `NoVoidInBooks`, which finds that race.

The model has one payment. It does not cover a copy that fits two payments. pgTAP covers it.

## 9. Reviews

| Finding | Result |
|---|---|
| The copy can belong to a different good line. A swap then counts one payment two times. | An unclear copy goes to a person. |
| That line can be in a different bank account. | The check reads all bank accounts of the restaurant. |
| A held amount can change a result during the repair. | The rules use the newest amount. pgTAP runs a repair with one line in each part. |
| The user can keep a canceled hold while the posted line is also in the books. | The reason `other_line`. |
| The data of a held change can go to the wrong row after a swap. | The repair reads each change again. The sync finds the row of each ID again. |
| A user can lock a line of a different restaurant with `p_copy_id`. | The function locks only the copies that it finds. |
| "Take it out" opened a dialog about a split. | The dialog has its own title, and it says that no undo exists. |

Speed: 400 canceled lines in 20,000 lines take 1.7 s in the report, and 0.5 s in the list.

## 10. Limits

- A copy in a different connected bank row is not a copy. After a reconnect, the line goes to review.
- The dates and the amount cannot show that two lines are one payment. The reason of the exclude shows it.
- A line in the books that gets a different amount does not count as the owner of a copy with its old amount.
- A line that the first release already excluded does not come back.
- After a swap, the line keeps its first date and text.
- A line with no copy goes to review one at a time. A bulk "Keep it" is not in this change.
