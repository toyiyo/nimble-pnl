# Automatic bank transfers: design

Date: 2026-12-31. Feature key: `auto_bank_transfers`.
Outcome page: [2026-12-30-auto-bank-transfers-outcome.md](2026-12-30-auto-bank-transfers-outcome.md).
All data in the tests and in this document is invented.

## 1. Facts about the present code

| Fact | Source |
|---|---|
| `suggest_bank_transfers` gives open pairs within 5 days, with `days_apart` and `other_choices`. It does not read the bank text or the bank status. | `supabase/migrations/20261226040100_bank_transfers.sql:211` |
| `accept_bank_transfer` takes the transfer lock, then both rows in id order. It checks the amount, the currency, the exclude, the reconciled mark and the matched expense. Then it posts one entry. | `supabase/migrations/20261226040100_bank_transfers.sql:461` |
| It accepts the sources `user`, `connector` and `ai` only. | `supabase/migrations/20261226040100_bank_transfers.sql:311` |
| `undo_bank_transfer` reverses the entry and opens both lines. | `supabase/migrations/20261226040100_bank_transfers.sql:540` |
| A person who clears a line sets `automation_hold`. A caller with no user does not. | `supabase/migrations/20261226100000_ai_proposals.sql:934` |
| Each line has one live proposal at most. A change of the line by a different writer closes it. | `supabase/migrations/20261226100000_ai_proposals.sql:157`, `:870` |
| A posting checks the closed month under a shared lock. A close takes the same lock alone. | `supabase/migrations/20261225100000_ledger_kernel.sql:166`, `:182` |
| The source `rule` cannot post to an equity, loan or clearing account. A linked bank account always passes. | `supabase/migrations/20261226100000_ai_proposals.sql:20` |
| The sync holds a bank change for a person in `bank_feed_changes`. A line in a transfer always goes there. | `supabase/migrations/20261228030000_bank_feed_follow.sql:24`, `:121` |
| The rules do not take a line of a pair with `other_choices = 0`. | `supabase/migrations/20261226100200_ai_rule_sweep.sql:58` |
| The gate permits 20 records or fewer in one run. | `dev-tools/factory-gate.mjs:588` |
| The report endpoint reads `punch_reminders` only. | `supabase/functions/factory-gate-report/index.ts:19` |

## 2. The clear pair

`clear_bank_transfers(restaurant, mode)` is the one definition. The job uses it two times: to find the pairs, and again
after the locks. It starts from `suggest_bank_transfers`, thus "one possible match" has the meaning of the outcome page.

A pair is clear when all of these are true:

| # | Rule |
|---|---|
| 1 | The amounts are opposite, the currency is the same, and the local day is the same (`days_apart = 0`). |
| 2 | No other open line fits one of the two lines within 5 days (`other_choices = 0`). |
| 3 | No other line that names a transfer fits, also when it has a category or waits for its other side. A line in a complete pair does not count. |
| 4 | Both bank rows have a link to a ledger account, and the two accounts are different. |
| 5 | The bank text of both lines names a transfer (section 3). |
| 6 | Both lines are `posted`, in the column and in the Stripe copy. No change of the bank waits for a person. |
| 7 | No line has a category, a split, an entry, a match (expense, payroll, loan, asset, deposit), a reconciliation mark or an exclude. No line waits for a card deposit. |
| 8 | The outflow has no open expense that fits exactly. Such an expense is a second possible match. |
| 9 | The day is not in a closed month. |
| 10 | No line has `automation_hold`, and the job has no earlier record of this pair in this mode. |

## 3. The text rule

`bank_text_names_transfer(text)` is true when the text has a transfer word and no stop word. The words are whole words.

- Transfer words: `transfer`, `transfers`, `xfer`, `xfr`, `trnsfr`, `trnsfer`, `tfr`, `tfer`.
- Stop words for a fee or a correction: `fee`, `fees`, `refund`, `reversal`, `reversed`, `return`, `returned`, `chargeback`.
- Stop words for a payment company: `stripe`, `square`, `paypal`, `venmo`, `zelle`, `cash app`, `toast`, `clover`, `shopify`,
  `doordash`, `uber`, `grubhub`, `wise`, `remitly`, `western union`. A payout with the text "transfer" is a sales deposit, not a transfer
  between two accounts of the restaurant.

A text with no transfer word stays in the list for a person. This is the safe side.

## 4. The job

`run_auto_bank_transfers()` is a procedure. The cron job `auto-bank-transfers` calls it each 5 minutes. It commits after each
restaurant, so the locks are short. It stops after 60 seconds. The restaurant with the oldest run is first.

`record_clear_bank_transfers(restaurant, limit = 20)` does one restaurant:

1. Take the transfer lock with no wait. If a person has it, stop. The next run tries again.
2. Read the mode and the setting after the lock. If the mode is `off` or the setting is off, record nothing.
3. Find the clear pairs. Take 20 at most, the oldest first.
4. Lock the rows of all these pairs in id order, with `SKIP LOCKED`. A row that a different writer holds waits for the next run.
5. Find the clear pairs again. Use only the pairs that are still clear and have both locks.
6. For each pair, in its own block: add one row in `auto_bank_transfers`. In the mode `on`, also add one posted proposal for
   each line, and call `accept_bank_transfer(..., 'rule')`. An error rolls back this pair only.
7. Write the result of the run in `auto_bank_transfer_runs`.

In the mode `record`, step 6 writes the row only.

**Why cron and not the sync.** Three paths bring bank lines: the sync, the webhook and a file import. One cron job reads the result of all
three. It also finds a pair whose second bank synced later. The sync function does not change.

**Why the source `rule`.** No person accepted the entry, and it is not AI. `assert_accept_source` now also accepts `rule`, but
only when the request has no user. A client can thus not use this label.

**Limit of 20.** The gate refuses more than 20 records in one run. 60 pairs need 3 runs, which is 15 minutes.

### Lock order

The transfer lock, all bank rows in id order, the period, the reference, the entry, the accounts. This is the order of the package.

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

Both undo functions work: `undo_bank_transfer` and `undo_bank_automation`. Each one opens both lines and closes both proposals.
A person sets `automation_hold` on both lines. The row in `auto_bank_transfers` also stops the same pair, for an undo by a caller
with no user.

## 7. Screens

| Place | Change |
|---|---|
| Line in the list (`src/components/banking/MemoizedTransactionRow.tsx`) | The text "Recorded automatically" below the description, with the button "Undo". |
| Card on a phone and the detail sheet (`src/components/banking/ProposalPanel.tsx`) | The heading "Recorded automatically", the reason, and "Undo this transfer". |
| Banks, Rules (`src/components/banking/EnhancedCategoryRulesDialog.tsx`) | The switch "Record clear transfers automatically", on the tab for bank transactions. |

The proposal has `candidate_kind = 'auto_transfer'`. The list already reads this column, so the query does not change.
The switch shows only when the mode is `on`. Before that, it would control nothing. A role that cannot change rules sees it, but cannot change it.

## 8. Health and gate

- `auto_bank_transfers_health(now)` is false when a restaurant in the release has no run for 20 minutes, or when clear pairs
  wait for more than 10 minutes and the runs record none of them. It is true when the mode is `off` for all restaurants.
- The public endpoint `auto-bank-transfers-health` gives `{"ok": boolean}` only, as `punch-reminders-health` does.
- `auto_bank_transfers_gate_report(...)` gives the same fields as the report for `punch_reminders`. `records` counts the rows,
  `sent` counts the posted transfers, and `no_channel` is always 0.
- `factory-gate-report` gets the parameter `feature`. With no value it reads `punch_reminders`, as before.
- `ops/grafana/auto-bank-transfers/` has the check, the SLO and the alert.

| Verdict | Mode `record` | Mode `on` |
|---|---|---|
| Correct | A person joined the same two lines | The two lines are a pair with one entry |
| Wrong | A person gave one line a category, a split, an exclude or a different pair | A person undid the transfer, or a line has two entries |
| Not known | Both lines are still open, or the bank canceled one | The bank canceled one line |

## 9. Limits

- Two transfers of the same amount on the same day between four accounts can join in the wrong pairs, when the banks sync at different
  times. The balance of each account is still correct.
- A transfer that arrives on two different days stays in the list for a person.
- The setting stops new transfers. It does not undo the old ones.
- The job does not change the old bank rules or the transfer clearing account.

## 10. TLA+ check

`specs/tla/ledger-auto-transfers/LedgerAutoTransfers.tla`. Actors: two overlapping runs of the job, a person (accept, undo,
category, setting), a month close, the bank sync (cancel) and a new line that also fits.
