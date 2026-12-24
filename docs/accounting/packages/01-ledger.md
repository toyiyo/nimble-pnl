# Package 1: ledger

Text is STE-aligned (ASD-STE100), not certified. All data in this file is invented.

**Goal:** each categorized bank transaction has one correct ledger entry. The
database refuses an entry that does not balance.

## 1. What is wrong today

| Fact | Where |
|---|---|
| The 3-argument categorize inserts entries itself and has no access check | `supabase/migrations/20251019162954_f54ff640-3573-4e86-88dd-16ff9b0c2210.sql:2-147` |
| A category change posts a second entry with type `reclassification` | `supabase/migrations/20260820210100_categorize_local_entry_day.sql:165` |
| The first categorize changes a posted entry in place | the same file, `DELETE FROM journal_entry_lines` |
| `is_balanced` compares the header totals only | `supabase/migrations/20251018183326_5da7500b-3a17-4a58-af24-d2175258f871.sql:171` |
| A split accepts a difference of 0.01, so its entry does not balance | `supabase/migrations/20251020023456_4e2c9b71-b642-4fd1-8ea0-35ffde1708c7.sql`, `> 0.01` |
| `mark_as_transfer` writes `status = 'categorized'`, which is not in the enum. Each call fails | `supabase/migrations/20251019180355_d2bfe819-d400-46cb-b127-b13330c9798e.sql`; the enum is `pending, posted, reconciled, void` |
| A delete removes the bank line and keeps its entry | `supabase/migrations/20260820120000_bank_delete_rpcs_membership_guard.sql:91,191` |
| A revert of a split keeps the entry | `src/hooks/useBankTransactions.tsx:612-650` |
| The connector writes the category and posts no entry | `supabase/functions/ai-execute-tool/index.ts:3560-3566` |
| The browser writes the opening balance | `src/hooks/useCalculateOpeningBalance.tsx:95-135` |
| The bank disconnect deletes entries | `supabase/functions/stripe-disconnect-bank/index.ts:170-176` |

## 2. Success criteria

| # | Criterion | Proof |
|---|---|---|
| C1 | `post_bank_transaction_entry` posts one balanced entry on the local date. A retry changes nothing | `81_bank_transaction_entry` |
| C2 | `reverse_bank_transaction_entries` reverses each active entry of a line, also `reclassification` and `bank_transfer` | `81_bank_transaction_entry` |
| C3 | An entry that does not balance fails at commit, also when its header totals match | `82_ledger_constraints` |
| C4 | A new line has one positive side | `82_ledger_constraints` |
| C5 | Clients cannot insert, change or delete ledger rows directly | `82_ledger_constraints` |
| C6 | Categorize, change, split, transfer, exclude and delete each leave the correct net balance | `83_bank_writers`, `84_bank_line_removal` |
| C7 | Each posting function refuses a user of a different restaurant, a staff member and an anonymous caller | `83`, `84`, `85` |
| C8 | Each posting function obeys the closed month | `83`, `84`, `85` |
| C9 | The connector and the page produce the same entry | `83_bank_writers`, `tests/unit/bankCategorize.test.ts` |
| C10 | Each delete path reverses the entry: the two RPCs, a direct delete, the cascade from `connected_banks`, and the disconnect | `84_bank_line_removal` |
| C11 | The ledger check lists each fault type | `86_ledger_check_repair` |
| C12 | The repair preview changes nothing. Confirm fixes the rows | `86_ledger_check_repair` |
| C13 | Old entries that do not balance do not block the migration | `82_ledger_constraints` |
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

### 3.2 Model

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
