# Automatic bank transfers: design

Date: 2026-12-31. Feature key: `auto_bank_transfers`.
Outcome page: [2026-12-30-auto-bank-transfers-outcome.md](2026-12-30-auto-bank-transfers-outcome.md).
All data in the tests and in this document is invented.

## 1. Facts about the present code

| Fact | Source |
|---|---|
| `suggest_bank_transfers` gives open pairs within 5 days, with `days_apart` and `other_choices`. It does not read the bank text or the bank status. | `supabase/migrations/20261226040100_bank_transfers.sql:209` |
| `accept_bank_transfer` takes the transfer lock, then both rows in id order. It checks the amount, the currency, the exclude, the reconciled mark and the matched expense. Then it posts one entry. | `supabase/migrations/20261226040100_bank_transfers.sql:430` |
| It accepts the sources `user`, `connector` and `ai` only. | `supabase/migrations/20261226040100_bank_transfers.sql:294` |
| `undo_bank_transfer` reverses the entry and opens both lines. | `supabase/migrations/20261226040100_bank_transfers.sql:505` |
| A person who clears a line sets `automation_hold`. A caller with no user does not. | `supabase/migrations/20261226100000_ai_proposals.sql:927` |
| Each line has one live proposal at most. A change of the line by a different writer closes it. | `supabase/migrations/20261226100000_ai_proposals.sql:151`, `:870` |
| A posting checks the closed month under a shared lock. A close takes the same lock alone. | `supabase/migrations/20261225100000_ledger_kernel.sql:165`, `:182` |
| The source `rule` cannot post to an equity, loan or clearing account. A linked bank account always passes. | `supabase/migrations/20261226100000_ai_proposals.sql:20` |
| The sync holds a bank change for a person in `bank_feed_changes`. A line in a transfer always goes there. | `supabase/migrations/20261228030000_bank_feed_follow.sql:23`, `:121` |
| The rules do not take a line of a pair with `other_choices = 0`. | `supabase/migrations/20261226100200_ai_rule_sweep.sql:62` |
| The gate permits 20 records or fewer in one run. | `dev-tools/factory-gate.mjs:588` |
| The report endpoint reads `punch_reminders` only. | `supabase/functions/factory-gate-report/index.ts:18` |

## 2. The clear pair

`clear_bank_transfers(restaurant, mode)` is the one definition. The job uses it two times: to find the pairs, and again
after the locks. It starts from `single_bank_transfer_pairs`. This function gives the pairs of `suggest_bank_transfers` with
`other_choices = 0` and `days_apart = 0`, thus "one possible match" has the meaning of the outcome page. It counts the matches of each
line before the join, so many equal lines do not make the job slow. A pgTAP test compares the two functions.

A pair is clear when all of these are true:

| # | Rule |
|---|---|
| 1 | The amounts are opposite, the currency is the same, and the local day is the same (`days_apart = 0`). |
| 2 | No other open line fits one of the two lines within 5 days (`other_choices = 0`). |
| 3 | No other line that names a transfer fits, also when it has a category or waits for its other side. A line in a complete pair does not count, and rule 12 is the exception. |
| 4 | Both bank rows have a link to an active ledger account, and the two accounts are different. |
| 5 | The bank text of both lines names a transfer (section 3). |
| 6 | Both lines are `posted`, in the column and in the Stripe copy. No change of the bank waits for a person. |
| 7 | No line has a category, a split, an entry, a match (expense, payroll, loan, asset, deposit), a reconciliation mark or an exclude. No line waits for a card deposit. |
| 8 | The outflow has no open expense that fits exactly. Such an expense is a second possible match. |
| 9 | The day is not in a closed month. |
| 10 | No line has `automation_hold` or `transfer_undone`, or a transfer entry, also a reversed one. The job has no earlier record of this pair in this mode. |
| 11 | Each bank of the pair had a full sync that started after its line came. Each other bank that is not disconnected finished a refresh after the two lines came. After 12 hours the pair does not wait more. A file account (`manual…` or `csv_import…`) has no sync, so no pair waits for it. |
| 12 | No second line of the same account, amount and day exists. Some banks send two copies of one payment, and a copy can come after the record. |
| 13 | No recorded transfer waits for one of the two lines (`find_waiting_transfer`). |

## 3. The text rule

`bank_text_names_transfer(text)` is true when the text has a transfer word and no stop word. The words are whole words.

- Transfer words: `transfer`, `transfers`, `xfer`, `xfr`, `trnsfr`, `trnsfer`, `tfr`, `tfer`.
- Stop words for a fee or a correction: `fee`, `fees`, `refund`, `refunded`, `reversal`, `reversed`, `return`, `returned`, `chargeback`.
- Stop words for a payment company: `stripe`, `square`, `paypal`, `venmo`, `zelle`, `cash app`, `toast`, `clover`, `shopify`,
  `doordash`, `uber`, `grubhub`, `wise`, `remitly`, `western union`. A payout with the text "transfer" is a sales deposit, not a transfer
  between two accounts of the restaurant.

A text with no transfer word stays in the list for a person. This is the safe side.

## 4. The job

`run_auto_bank_transfers()` is a procedure. The cron job `auto-bank-transfers` calls it each 5 minutes. It commits after each
restaurant, so the locks are short. It stops after 60 seconds. The restaurant with the oldest run is first.
The `statement_timeout` of the database (2 minutes in production) stops one long call. The job keeps this failure for the health check.

`record_clear_bank_transfers(restaurant, limit = 20)` does one restaurant:

1. Take the transfer lock with no wait. If a person has it, stop. The next run tries again.
2. Read the mode and the setting after the lock. If the mode is `off` or the setting is off, record nothing.
3. Find the clear pairs. Take 20 at most, the oldest first.
4. Lock the rows of all these pairs in id order, with `SKIP LOCKED`. A row that a different writer holds waits for the next run.
5. In the mode `on`, take the shared period lock, then lock the bank accounts of the batch in id order. Without this, two pairs of one
   batch can deadlock with a different post.
6. Find the clear pairs again. Use only the pairs that are still clear and have both locks.
7. For each pair, in its own block: add one row in `auto_bank_transfers`. In the mode `on`, also add one posted proposal for
   each line, and call `accept_bank_transfer(..., 'rule')`. An error rolls back this pair only.
8. Write the result of the run in `auto_bank_transfer_runs`.

In the mode `record`, step 7 writes the row only.

**Why cron and not the sync.** The sync and the file import both bring bank lines. One cron job reads the result of both. It also finds a pair whose second bank synced later. The sync function writes two
new columns of `connected_banks`. `last_sync_at` is not sufficient, because `stripe-refresh-balance` also writes it.

- `transactions_stored_at` is the start of the last full sync. The sync stores lines one by one, and two syncs of one bank can overlap.
  The end of a sync is thus no proof. A pair waits for a full sync of its own two banks that started after its lines came. That sync
  read each line that the earlier sync read, so no second match is on its way. Stripe normally starts this second sync, because each
  sync asks for a refresh and the end of the refresh starts a sync. If not, the limit of 12 hours applies.
- `transactions_synced_at` is the time of the oldest finished refresh of the accounts, not the time of the sync.

A client cannot write these two columns, `transfer_undone`, `automation_hold` or the text of a line. Triggers refuse it.

The sync writes them only when each account gave its list, each new line was stored, and no re-key waits for the next run.

**Why the source `rule`.** No person accepted the entry, and it is not AI. `assert_accept_source` now also accepts `rule`, but
only when the request has no user. A client can thus not use this label.

**Limit of 20.** The gate refuses more than 20 records in one run. 60 pairs need 3 runs, which is 15 minutes.

### Lock order

The transfer lock, all bank rows in id order, their live proposals, the period, the accounts of the batch in id order, then the kernel. No other writer waits for a
bank row or for the transfer lock while it holds an account.

## 5. Tables

| Table | Content | Access |
|---|---|---|
| `auto_bank_transfers` | One row for each pair and mode: `outflow_id`, `inflow_id`, `mode`, `amount`, `entry_day`, `journal_entry_id`, `created_at`. Unique on the pair and the mode. | `service_role` |
| `auto_bank_transfer_runs` | One row for each restaurant: `last_run_at`, `waiting_since`. | `service_role` |
| `bank_automation_settings` | One row for each restaurant: `record_clear_transfers`, `updated_by`, `updated_at`. No row means on. | Through two functions |

`get_auto_transfer_setting(restaurant)` gives `is_released` (the mode is `on`) and `is_enabled`. It needs `edit:transactions`.
`set_auto_transfer_setting(restaurant, enabled)` needs an owner or a manager. It takes the transfer lock before it writes.
Thus after its commit no run records one more pair.

## 6. Undo

The screens use `undo_bank_transfer`. It opens both lines, closes both proposals and refreshes each ledger query.
`undo_bank_automation` also works, because the job writes `prior` and the entry on each proposal.
A person sets `automation_hold` on both lines. For an undo by a caller with no user, the reversed entry stops the pair. TLC found this case.
The entry names the outflow only. A trigger thus sets `bank_transactions.transfer_undone` on both lines. The inflow of an undone transfer
stays for a person, also when a new outflow comes.

## 7. Screens

| Place | Change |
|---|---|
| Line in the list (`src/components/banking/MemoizedTransactionRow.tsx`) | The text "Recorded automatically" below the description, with the button "Undo". The menu keeps "Undo Transfer". |
| Card on a phone and the detail sheet (`src/components/banking/AutoTransferPanel.tsx`) | The heading "Recorded automatically", the reason, and "Undo this transfer". |
| Banks, Rules (`src/components/banking/EnhancedCategoryRulesDialog.tsx`) | The switch "Record clear transfers automatically", on the tab for bank transactions. |

The proposal has `candidate_kind = 'auto_transfer'`. The list already reads this column, so the query does not change.
A reconciled line keeps the label and has no Undo, because the server refuses it. The switch keeps the saved value until the server answers.
The switch shows only when the mode is `on`. Before that, it would control nothing. A role that cannot change rules sees it, but cannot change it.

## 8. Health and gate

- `auto_bank_transfers_health(now)` is true when the mode is `off` for all restaurants. It is false in these cases:
  - The cron job does not run for 20 minutes.
  - The runs of one restaurant fail for more than 10 minutes.
  - Clear pairs of one restaurant wait for more than 10 minutes, and no run records one.
- A restaurant that links its second account has no run yet. This is not a failure.
- The public endpoint `auto-bank-transfers-health` gives `{"ok": boolean}` only, as `punch-reminders-health` does.
- `auto_bank_transfers_gate_report(...)` gives the same fields as the report for `punch_reminders`. `records` counts the rows,
  `sent` counts the posted transfers, and `no_channel` is always 0.
- `factory-gate-report` gets the parameter `feature`. With no value it reads `punch_reminders`, as before.
- `ops/grafana/auto-bank-transfers/` has the check, the SLO and the alert. One probe runs each 5 minutes. A copy of the first check
  (two probes, each minute) goes above the free tier of Grafana.

| Verdict | Mode `record` | Mode `on` |
|---|---|---|
| Correct | A person joined the same two lines | The two lines are a pair with one entry |
| Wrong | A person gave one line a category, a split, an exclude or a different pair, or deleted it | A person undid the transfer or deleted a line, or a line has two entries |
| Not known | Both lines are still open, or the bank canceled one | The bank canceled one line |

## 9. Limits

- When a bank does not sync for 12 hours, the job can join a pair before the true other side comes.
- A transfer to an account that is not in the app can look like the other side of a different transfer. Both must name a transfer and have the
  same amount and day. The label with Undo is the control.
- An owner who tests Undo in the step `demo` makes the gate count 1 wrong record.
- A transfer that arrives on two different days stays in the list for a person.
- The setting stops new transfers. It does not undo the old ones.
- The job does not change the old bank rules or the transfer clearing account.

## 10. TLA+ check

`specs/tla/ledger-auto-transfers/LedgerAutoTransfers.tla`. Actors: two overlapping runs of the job, a person (accept, undo,
category, setting), a month close, the bank sync (cancel) and a new line that also fits.

The first run of the planned design failed. A caller with no user undid a transfer that a person recorded by hand, and the job recorded it
again. The design got the guard `CheckReversed` (rule 10).

| Invariant | Meaning |
|---|---|
| `CountsOnce` | No line counts two times |
| `NoBadCommit` | No commit of the job has a bad outcome: no text, more matches, the setting off, an undone pair, a cleared line, a canceled line, the work of a person, a closed month, or a transfer in the mode `record` |
| `OneRow` | One row for each pair and mode |
| `FlagHasEntry` | A transfer has an entry, and an entry has a transfer |

`tlc.sh all specs/tla/ledger-auto-transfers`: 15 of 15 configurations give the expected result. The design passes with 108184 states. Each
of the 14 guards has a counterexample.

## 11. Speed

One restaurant with 20,000 open lines and 100 clear pairs: 2.6 s for a run that records 20 pairs. The locks last for this time.
With the mode `off`, the cron job reads no bank line.
