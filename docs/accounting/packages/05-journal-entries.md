# Package 5: journal entries, opening balances and the history

Rules: [LEDGER_RULES.md](../LEDGER_RULES.md). Contracts: [CONTRACTS.md](../CONTRACTS.md).

**Goal:** a user can record what the bank does not show, start from the balances
of a different system, and see who changed what.

## 1. Success criteria

| # | Criterion | Test |
|---|---|---|
| C1 | An entry that does not balance is not saved. The Save button is off, and the server refuses it. | `85_journal_entries`, `journalEntryDraft.test.ts` |
| C2 | A retry with the same request id posts one entry, also after a reversal. | `85_journal_entries`, TLA+ `NoRepost` |
| C3 | A self-reversing entry nets to zero across the two months. | `85_journal_entries` |
| C4 | A reversal of one half of the pair reverses the two halves, or none. | `85_journal_entries`, TLA+ `PairTogether` |
| C5 | A recurring entry posts one entry for each template and date. | `85_recurring_entries`, TLA+ `OneEntryEver` |
| C6 | An occurrence waits for approval. Only an owner can turn on automatic posting. | `85_recurring_entries`, TLA+ `ApprovedContentOnly` |
| C7 | A closed month blocks the occurrence and shows the reason. The entry posts after the month opens again. | `85_recurring_entries`, TLA+ `BlockedRecovers` |
| C8 | An opening trial balance gives the same balances in the trial balance. | `85_opening_balances` |
| C9 | A new opening trial balance replaces the old one and the old single number. | `85_opening_balances` |
| C10 | Entries on or before the opening date cause a warning with the total by account. The server does not post until the caller confirms these exact entries. | `85_opening_balances` |
| C11 | Each posting and each reversal writes one history row. A category change also writes one. Package 6 logs a close and a reopen. | `85_journal_entries`, `85_ledger_lockdown` |
| C12 | No role can change or delete a history row. | `85_ledger_lockdown` |
| C13 | A direct insert, update or delete on the ledger tables fails for a client and for the service role. An update of a posted entry fails for all roles. | `85_ledger_lockdown` |
| C14 | A deleted restaurant deletes its ledger and its history. | `85_ledger_lockdown` |
| C15 | The connector lists entries. It posts one only with the token of a preview. | `mcpJournalEntryTools.test.ts` |
| C16 | The CSV import reads the Wave shape and the QuickBooks shape, and shows each row that it skips. | `trialBalanceCsv.test.ts` |
| C17 | An exported cell that starts with formula text is safe. | `csvSafeCell.test.ts` |
| C18 | A user of a different restaurant, a staff member and an anonymous caller are refused. | all pgTAP files |

## 2. What exists

- The kernel posts, reverses and writes history: `supabase/migrations/20261225100000_ledger_kernel.sql`.
- Before this package, `src/hooks/useCalculateOpeningBalance.tsx` wrote one opening
  number from the browser. This package deletes it. It credited account `3000` and wrote `reconciliation_boundaries`.
- `apply_reconciliation_adjustment` adds a `reconciliation_adjustment` entry that
  corrects that number.
- The policies on `journal_entries` and `journal_entry_lines` let an owner or a
  manager insert, update and delete.
- A restaurant that has posted lines cannot be deleted today. The foreign key
  `journal_entry_lines_account_id_fkey` is `RESTRICT`, and the cascade deletes the
  accounts before the lines.

## 3. Design

### 3.1 Manual entries

`create_manual_journal_entry(p_restaurant_id, p_request_id, p_entry_date, p_memo,
p_lines, p_auto_reverse = false, p_source = 'user', p_dry_run = false,
p_entry_kind = 'standard') RETURNS jsonb`

- `p_request_id` is a uuid that the client makes one time for each draft. It is the
  `reference_id`. There is no table of manual entries: the ledger entry is the record.
- A second call with the same id returns `{status: 'duplicate'}` and the first entry.
  The check reads all entries, also reversed entries. The same id with different
  content raises `LG005`.
- `p_auto_reverse` posts a second entry on the first day of the next month in the
  same transaction. Its type is `auto_reversal`. The two entries post, or none.
- `p_entry_kind` is `standard` or `adjusting`. Package 11 reads `adjusting` for the
  year-end entries of the accountant. A self-reversing entry has no special label.
- `p_dry_run` calls the kernel and then rolls back. The kernel is thus the only
  code that checks an entry. The connector preview uses it.

`reverse_user_journal_entry(p_entry_id, p_reason, p_closed_month_date = NULL,
p_source = 'user') RETURNS jsonb`

- It accepts `manual_entry`, `auto_reversal`, `recurring_entry` and
  `opening_balance`. A bank entry must change on the Banking page, because the bank
  line keeps its own category.
- **Decision on the pair:** the two halves always reverse together. The caller can
  give the id of either half.
- Each reversal uses the date of its own entry. When that month is closed, it uses
  `p_closed_month_date`. When that date is NULL, the function raises `LG002`.

### 3.2 Recurring entries and the occurrence service

`recurring_journal_entries` holds the template: the memo, the lines, the frequency
(`monthly`, `quarterly`, `yearly`), the first date, the last date and `auto_post`.
Occurrence `k` is the first date plus `k` months. A date after the end of the
month moves to the last day of the month. The frequency and the first date cannot change after
the first occurrence, so one period cannot get two dates.

`ledger_occurrences` holds one row for each `(restaurant_id, reference_type,
reference_id, reference_key)`. The service is generic, so package 8 can use it with
its own reference types:

```sql
post_ledger_occurrence(
  p_restaurant_id uuid, p_reference_type text, p_reference_id uuid,
  p_reference_key text, p_entry_date date, p_description text, p_lines jsonb,
  p_auto_post boolean DEFAULT false, p_source text DEFAULT 'system',
  p_skip_rebuild boolean DEFAULT false)
RETURNS jsonb
  -- {status: posted | pending | blocked | skipped,
  --  occurrence_id, journal_entry_id, reason}
```

| Status | Meaning | Next step |
|---|---|---|
| `pending` | It waits for a person. | Approve or skip |
| `blocked` | A person or `auto_post` approved it, but the kernel refused it. `reason` has the text. | The cron job tries again each hour |
| `posted` | The entry is in the ledger. This status is final. | None |
| `skipped` | A person skipped it. This status is final. | None |

- A second call with the same key changes nothing after `posted` or `skipped`.
- A call with new content changes a `pending` or `blocked` row, adds 1 to `version`,
  and deletes the approval. An approval sends the `version` that the person saw. A
  different version raises `PT409`.
- A person who stops a template, or its automatic posting, takes back the approval
  of its blocked occurrences. They become `pending` again.
- If an active entry for the reference already exists, the row links to it.
- `run_recurring_journal_entries()` runs each hour. It makes the due occurrences
  with the local date of each restaurant. Then it tries each blocked row again. It
  uses `SKIP LOCKED` on templates and occurrences. It refreshes the account balances
  one time at the end, in id order, so it cannot deadlock with a close or a poster.
- `chart_of_accounts.current_balance` ignores future entries. The same job refreshes
  the accounts of an entry when its future date arrives.

### 3.3 Opening balances

`post_opening_balances(p_restaurant_id, p_opening_date, p_lines,
p_overlap_seen = NULL, p_source = 'user') RETURNS jsonb`

- The balances are the balances at the end of `p_opening_date`.
- It calls `replace_journal_entry` with the key `opening`. The same content changes nothing.
- It reverses the old single number (key `''`) and its `reconciliation_adjustment`
  entries. It deletes the `reconciliation_boundaries` row, because that row starts
  adjustments of the old number. The history keeps the old values.
- `get_opening_balance_overlap(restaurant, date)` counts the entries on or before
  the date and gives the total by account and a fingerprint. When the fingerprint is not equal to
  `p_overlap_seen`, the function posts nothing and returns `{status: 'overlap'}`.
- It takes `ledger_lock_periods` first. It waits for each open posting transaction,
  so the overlap contains each entry that commits before the opening entry.
- An old adjustment in a closed month reverses on the opening date.
- No code adds a line for a difference. The trial balance must balance.

### 3.4 History and lock

- Triggers refuse `UPDATE`, `DELETE` and `TRUNCATE` on `ledger_history` for each role.
  A delete passes only when the restaurant row is gone, thus only in the cascade.
- Triggers on `journal_entries` and `journal_entry_lines` do the same. The one
  permitted change is `reversed_by_entry_id` from NULL to the entry that reverses this row.
- The clients and the service role lose `INSERT`, `UPDATE`, `DELETE` and `TRUNCATE`.
- A read needs `view:transactions` or `view:financial_statements`. Two old policies let
  each member read the ledger, also staff.
- A trigger on `bank_transactions` logs `categorized` with the old and new category.
  A trigger sees each writer. **Other packages must not log this event again.**
- A superuser can turn off a trigger. This is outside the control of the database.

### 3.5 Connector

`list_journal_entries` needs `view:transactions`. `create_journal_entry` needs
`edit:transactions`. It uses `runWriteFlow`. The preview makes the request id and
puts it in the token. A confirm that runs two times sends the same id, so it posts
one entry.

### 3.6 Screens

`/journal-entries` has four tabs: Entries, Recurring, Opening balances and History.
The route uses the `transactions` area.

## 4. TLA+ check

Spec: `specs/tla/ledger-journal-entries/`. TLC output is in section 6.

## 5. Dependencies

The lock (migration `20261226050200`) needs package 1, which moves the old direct
writers. This branch contains package 1.

## 6. Results

### TLC

```text
OK    LedgerManualEntry: pass (expected pass; 475 distinct states found)
OK    LedgerManualEntry_ActiveOnly: violation (expected violation; 215 distinct states found)
OK    LedgerManualEntry_NoRefLock: violation (expected violation; 457 distinct states found)
OK    LedgerManualEntry_OneHalf: violation (expected violation; 45 distinct states found)
OK    LedgerRecurring: pass (expected pass; 329 distinct states found)
OK    LedgerRecurring_Auto: pass (expected pass; 2874 distinct states found)
OK    LedgerRecurring_NoPeriodLock: violation (expected violation; 82 distinct states found)
OK    LedgerRecurring_NoRetry: violation (expected violation; 898 distinct states found)
OK    LedgerRecurring_NoRowLock: violation (expected violation; 963 distinct states found)
OK    LedgerRecurring_NoVersionCheck: violation (expected violation; 63 distinct states found)
---- 10/10 configs matched their EXPECT
```

### Red

The files had the numbers 85 to 88 at that time. `dev-tools/accounting-db.sh test '8[5-8]*'` gives `0 of 4 files pass` (159 planned tests).
Files 85 to 87 stop at `ERROR: function ... does not exist`. File 88 fails because the
guards do not exist: `not ok 1 - an update of a posted entry fails for the table owner`.

Vitest gives `Test Files  4 failed (4)`. Three files fail at
`Failed to resolve import`. `csvSafeCell.test.ts` fails 13 of 13 tests with
`TypeError: csvSafeCell is not a function`.

### Green

| Command | Result |
|---|---|
| `tlc.sh all specs/tla/ledger-journal-entries` | `10/10 configs matched their EXPECT` |
| `accounting-db.sh test '85*'` | 4 files, 175 tests, all pass |
| `accounting-db.sh test`, with package 1 | `282 of 284 files pass` |
| `tlc.sh all specs/tla` | `96/96 configs matched their EXPECT` |
| `npx vitest run` | `1155 passed \| 1 skipped` files, `15134 passed \| 2 skipped` tests |
| `playwright` on 4 specs (journal entries, balance sheet, income statement, pending outflow match) | `7 passed` |
| `npm run typecheck`, `npm run lint` | 0 errors |

With package 1, files 66, 69 and 70 pass. Two files fail because the lock is correct:

- `67_redate_bank_journal_entries.sql` runs the `UPDATE` of an old one-time migration.
  It passes when the test turns off the trigger `journal_entries_no_change`.
- `81_ledger_constraints.test.sql` expects `LG001` for a direct delete and a direct
  change of a line. The lock refuses them first, with `LG006`.

Two-session check: 12 sessions sent one request id at the same time. The result was
1 `posted`, 11 `duplicate` and one pair of entries. 12 sessions called the occurrence
service with one key while the job ran. The result was one entry.

### Not done

- No test ran the connector tools through the edge runtime. The runtime does not start in the
  container, because it does not trust the proxy certificate. Unit tests cover the tools.
- The connector preview does not yet warn about an account that needs a person. It
  needs the function of package 10.
- No code sets the roles `opening_balance_equity` and `retained_earnings`. This package
  does not need them, because an opening trial balance must balance.
- The brand of a line (`segment_id`) has no field on the screen. Package 9 can add it.
- The history query can read rows of other restaurants before it finds its own rows. It
  took 80 ms at 365,000 rows. The result holds only rows of the restaurant.
