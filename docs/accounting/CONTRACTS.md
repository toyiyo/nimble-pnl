# Accounting contracts

Eleven work packages build on the same base. This document fixes the parts
that they share. Read [LEDGER_RULES.md](LEDGER_RULES.md) first.

To change a contract, ask the integration owner. Do not change it on a
package branch.

## 1. The kernel (ready)

Migration: `supabase/migrations/20261225100000_ledger_kernel.sql`.
Tests: `supabase/tests/80_ledger_kernel.test.sql`.
Model: `specs/tla/ledger-kernel/`.

```sql
post_journal_entry(
  p_restaurant_id uuid, p_entry_date date, p_description text, p_lines jsonb,
  p_reference_type text, p_reference_id uuid = NULL, p_reference_key text = '',
  p_source text = 'user', p_entry_kind text = 'standard',
  p_skip_rebuild boolean = false) RETURNS uuid

reverse_journal_entry(
  p_entry_id uuid, p_reason text, p_reversal_date date = NULL,
  p_source text = 'user', p_skip_rebuild boolean = false) RETURNS uuid

replace_journal_entry(
  ...the arguments of post_journal_entry, through p_entry_kind...,
  p_reason text = 'The source record changed',
  p_skip_rebuild boolean = false)
  RETURNS jsonb  -- {action: posted | replaced | unchanged, journal_entry_id, reversal_id}
```

- `p_lines` is `[{account_id, debit, credit, description, segment_id}]`.
  Each line has one positive side, in whole cents.
- `p_source` is `user`, `rule`, `ai`, `system`, `connector` or `import`.
- `p_entry_kind` is `standard`, `opening`, `adjusting` or `recurring`.
- One source record has a maximum of one active entry. The source record is
  `(restaurant_id, reference_type, reference_id, reference_key)`.
- An entry is active when `reversed_by_entry_id` and `reverses_entry_id` are both NULL.
- Balances and reports add **all** entries. A reversed pair nets to zero. Do not
  filter reports by "active".
- Use `replace_journal_entry` when a source record can change or when the
  caller can retry. The same content changes nothing.
- A reversal uses the date of the original entry. If that month is closed, the
  function raises `LG002`. The user then picks a date in an open month.

Clients cannot call the kernel. Write a `SECURITY DEFINER` wrapper for each
feature. Each wrapper must:

1. Set `search_path`.
2. Call `ledger_assert_access(restaurant_id, capability)` first.
3. Lock the source row with `FOR UPDATE`.
4. Call the kernel.
5. Revoke `EXECUTE` from `PUBLIC` and `anon`.

The kernel also checks `edit:transactions`. The wrapper can require more.

| Error code | Meaning |
|---|---|
| `LG001` | The entry does not balance, or a line is not correct |
| `LG002` | The date is in a closed month |
| `LG004` | An account or a segment is not in this restaurant, or is inactive |
| `LG005` | The source record already has an active entry |
| `LG006` | The entry cannot be reversed |
| `LG007` | No account is set for this role |
| `LG008` | This account needs a person (package 10) |
| `LG009` | The proposal is stale (package 10) |
| `LG041` | The bank row holds the lines of more than one account (package 4) |
| `LG042` | The state of the bank line does not permit this action (package 4) |
| `LG043` | A repair needs a confirm and the token of the current preview (package 4) |
| `LG061` | The month-end checklist is not complete (package 6) |
| `LG062` | The bank has no ledger account of its own (package 6) |
| `LG063` | The reconciliation is in the wrong state (package 6) |
| `LG064` | The reconciliation difference is not 0.00 (package 6) |
| `LG065` | The months must close or reopen in order (package 6) |
| `42501` | The caller has no access |

**Lock order:** source row, period, reference, entry row, account rows. Sort
the source rows by `id` in a batch. A close or a reopen calls
`ledger_lock_periods(restaurant_id)` before it reads the ledger.

**Batches:** lock ALL source rows before the first `ledger_assert_open_date` or
the first post. Use `ledger_lock_bank_lines(uuid[])` for bank lines. Pass
`p_skip_rebuild = true` and refresh the balances one time at the end. The models
of packages 1 and 8 show a deadlock without this rule.

**Two posts in one transaction:** pass `p_skip_rebuild => true` to each post and
each reversal. Then call `ledger_refresh_balances` one time with all the accounts.
Two refreshes can deadlock with a second user. `dev-tools/ledger-lock-order.sh`
and `specs/tla/ledger-kernel/LedgerAccountLocks.tla` show the fault.

### Lookups

| Function | Use |
|---|---|
| `ledger_account_for_bank(connected_bank_id)` | The ledger account of a bank or a card. Never read account `1000` in a posting function. |
| `get_ledger_account(restaurant_id, role, qualifier = '', required = true)` | The account for a job. Never read any `account_code`. |
| `bank_txn_entry_day(transaction_date, timezone)` | The local date of a bank line. |
| `log_ledger_event(...)` | One row in `ledger_history`. Post and reverse already write it. |

### Bank account link

`connected_banks.ledger_account_id` links one bank or card to one account. The
Stripe and CSV imports use one `connected_banks` row for each account. The older
PDF import does not: it puts each upload of a restaurant in one shared
`Manual Upload` row. Package 4 fixes that import, and refuses a link for a
shared row. Two rows for one account can share one ledger account. Until the owner sets the link,
`ledger_account_for_bank` returns account `1000`.

### Account roles

The table is `ledger_account_roles (restaurant_id, role, qualifier, account_id)`.
Use these names. The `qualifier` holds a sale type, a department or a register
source. The empty qualifier is the default.

| Owner | Roles |
|---|---|
| 2 | `sales`, `discounts`, `refunds`, `sales_tax_payable`, `tips_payable`, `gift_card_liability`, `card_receivable`, `cash_receivable`, `delivery_receivable`, `customer_deposits`, `customer_receivable`, `card_fees`, `cash_over_short` |
| 4 | `transfer_clearing` |
| 5 | `opening_balance_equity`, `retained_earnings` |
| 6 | `bank_interest_income`, `bank_fees` |
| 7 | `wages`, `employer_taxes`, `net_pay_payable`, `payroll_taxes_payable`, `payroll_deductions_payable`, `employee_benefits`, `reimbursements`, `accrued_payroll`, `payroll_fees` |
| 8 | `loan_interest`, `amortization_expense`, `accumulated_amortization` |

### Brand

`journal_entry_lines.segment_id` points to `ledger_segments` (`kind` is `brand`,
`location` or `department`). NULL means Shared.

```sql
resolve_segment(p_restaurant_id uuid, p_account_id uuid, p_transaction_id uuid = NULL,
                p_rule_id uuid = NULL, p_pos_system text = NULL,
                p_item_name text = NULL, p_pos_category text = NULL) RETURNS uuid
```

- The base returns NULL. Package 9 replaces the body and keeps the argument names.
- The order is: user choice, rule, source of the line, account default, Shared. The source of a sale is its item, its category or its
  register (`ledger_segment_items`). The source of a bank line is its payee or its bank account (`ledger_segment_bank_sources`).
- `bank_transaction_splits.segment_id` is an explicit choice. When it is set, use
  it and do not call `resolve_segment`. Then one bill can hold two brands on
  the same account.
- Call it after the `FOR UPDATE` lock on the source row, in a separate statement.
- Clients cannot call it.

### Accounts that need a person (package 10)

Triggers raise `LG008` when an entry with source `ai` or `rule` uses a blocked
account. A reversal always passes. `bank_transfer` can use `transfer_clearing`.
The source `connector` passes, because a person confirms the preview. The preview
must show a warning for a blocked account.

### Closed months (package 6)

- Package 6 ships a trigger that calls `ledger_assert_open_date` for direct writes
  to `journal_entries` and `journal_entry_lines`. No other package adds one.
- Months close in order. A month closes only when each earlier month with entries,
  or with bank lines that have no category, is closed. The first close also closes
  the empty days before it. An older opening balance then needs a reopen. A month reopens only when each later month is open.
- `ledger_close_check_payroll` (package 7) and `ledger_close_check_depreciation`
  (package 8) take `(p_restaurant_id uuid, p_start date, p_end date)`. They return
  one row `(check_key text, status text, count integer, detail text)`. `status` is
  `ok`, `open` or `not_applicable`. Package 6 ships the default bodies.

### Reference types

| Owner | `reference_type` | `reference_id` | `reference_key` |
|---|---|---|---|
| 1 | `bank_transaction` | bank transaction | |
| 1, 4 | `bank_transfer` | the outflow bank transaction, or the line that started a one-sided transfer | |
| 1, 8 | `asset_depreciation` | asset | `YYYY-MM` |
| 1, 5 | `opening_balance` | | `opening` |
| 2 | `pos_sales_day` | | `YYYY-MM-DD:source` |
| 5 | `manual_entry` | manual entry | |
| 5 | `recurring_entry` | template | `YYYY-MM-DD` |
| 5 | `auto_reversal` | manual entry | |
| 6 | `reconciliation` | reconciliation | `interest` or `fee` |
| 7 | `payroll` | payroll import | |
| 7 | `payroll_accrual`, `payroll_accrual_reversal` | | `YYYY-MM` |
| 8 | `loan_disbursement` | disbursement | |
| 8 | `amortization` | schedule | `YYYY-MM` |

A bank line always uses `bank_transaction`, also when it is a deposit, a payroll
withdrawal or a loan payment. The lines differ. The reference type does not.
An entry that reverses itself next month is a second `post_journal_entry` with
its own type. It is not `reverse_journal_entry`, because both months stay active.

### Shared bank function (ready)

```sql
post_bank_transaction_entry(
  p_transaction_id uuid, p_lines jsonb, p_description text = NULL,
  p_source text = 'user', p_skip_rebuild boolean = false) RETURNS jsonb
```

`p_lines` holds only the lines that are not the bank line. The function adds the
bank line for the full amount, finds the local date, and calls
`replace_journal_entry`. Packages 2, 4, 7, 8 and 10 use it for each bank line.
It is not open to clients.

- The caller sets `is_categorized`, `category_id`, `is_split` and the split rows.
- A bank line of 0.00 returns `{"action": "none"}`. An excluded line is refused.
- `bank_feed_apply_line` applies a change that Stripe reports. For a new amount, it posts the entry again.
  For a `void` line in the books with one good copy, `bank_feed_swap` exchanges the Stripe IDs of the two rows. No entry
  changes. The other `void` lines that are not excluded wait in `bank_feed_changes`: only a person takes a line out. A change of only the status, the date or
  the text applies to each line. For a new amount, the sync and the owner repair add these
  lines to `bank_feed_changes` and do not change them:
  - a line with a split or a match
  - a line in a transfer
  - a line with a reconciled mark
  - a line in a closed month
- `stripe_transaction_id`, `raw_data`, `status` and `posted_date` can move to a different row. Always link to
  a bank line with its `id`.
- No code can undo the exclude of a line with the status `void` (`LG042`).
- A post by a person on a transfer line reverses the transfer and frees both lines.
  A post with the source `rule` or `ai` on a transfer line is refused.

`reverse_bank_transaction_entries(p_transaction_id uuid, p_reason text, p_source text = 'user') RETURNS integer`
reverses each active entry of a bank line. This includes the older
`reclassification` entries that `transaction_reclassifications` lists.

### Ledger rows and history

- Package 5 refuses each update of `journal_entries`, except `reversed_by_entry_id`
  from NULL to the reversal. No code deletes ledger rows.
- Package 5 makes `journal_entry_lines_account_id_fkey` deferred. No other package
  changes that key.
- A trigger of package 5 logs `categorized` on bank lines. Do not log it again.
- `close_fiscal_month` and `reopen_fiscal_month` (package 6) log `closed` and
  `reopened`, one row for each month, with the reason. Only they write
  `fiscal_periods`. No trigger logs these events.
- Do not add a second foreign key from `bank_transactions` to `connected_banks`. It
  makes each REST embed of `connected_banks` ambiguous, and those queries fail.
- A new posting function needs one row in `pg_temp.cases` in
  `supabase/tests/86_closed_month_posting.test.sql`.

## 2. Reports (functions ready)

All are `STABLE SECURITY DEFINER`, check `view:financial_statements`, and return
unrounded cents. The page, the connector and each export call them. No caller
adds up lines.

```sql
get_income_statement(p_restaurant_id uuid, p_start date, p_end date)
get_balance_sheet(p_restaurant_id uuid, p_as_of date)
get_cash_flow_statement(p_restaurant_id uuid, p_start date, p_end date)
  RETURNS TABLE (line_order int, section text, line_type text, line_key text,
                 account_id uuid, account_code text, account_name text,
                 is_active boolean, amount numeric)

get_trial_balance(p_restaurant_id uuid, p_as_of date)
  RETURNS TABLE (account_id uuid, account_code text, account_name text,
                 account_type text, account_subtype text, is_active boolean,
                 debit_balance numeric, credit_balance numeric)

get_general_ledger(p_restaurant_id uuid, p_start date, p_end date,
                   p_account_id uuid = NULL, p_limit int = 500, p_offset int = 0,
                   p_account_ids uuid[] = NULL)
  RETURNS TABLE (account_id uuid, account_code text, account_name text,
                 journal_entry_id uuid, line_id uuid, entry_number text,
                 entry_date date, description text, reference_type text,
                 reference_id uuid, debit numeric, credit numeric,
                 running_balance numeric, segment_id uuid, entry_source text,
                 entry_kind text, total_count bigint)
```

```sql
get_income_statement_accounts(p_restaurant_id uuid)
  RETURNS TABLE (account_id uuid, account_code text, account_name text,
                 is_active boolean, section text, line_order int, amount_sign int)
```

`get_income_statement_accounts` is the only place that classifies an account for
the income statement. `amount = amount_sign * sum(credit - debit)`. Packages 3 and
9 call it. It is `STABLE SECURITY DEFINER` and closed to clients.

- `line_type` is `account` or `total`. The report by brand also has `share`.
- `other` is a cost section, so interest income is negative there.
  `net_income = operating_income - total_other`.
- `retained_earnings_prior` and `current_year_net_income` are `account` lines with a
  NULL `account_id`. The key of each other account line is the account id.
- `net_change`, `opening_cash` and `closing_cash` use the section `cash`.
- `get_general_ledger` has no upper limit in SQL. The API returns a maximum of 1,000
  rows for each call, so a client reads pages until it has `total_count` rows.
- `get_financial_statements(restaurant_id, start, end)` returns all statements and
  their checks from one snapshot. The page and the connector call it.
- Income statement sections, in order: `sales`, `cogs`, `labor`, `controllable`,
  `non_controllable`, `other`. Totals (`line_key`): `net_sales`, `total_cogs`,
  `gross_profit`, `total_labor`, `prime_cost`, `total_controllable`,
  `total_non_controllable`, `operating_income`, `total_other`, `net_income`.
- Balance sheet sections: `assets`, `liabilities`, `equity`. Computed lines:
  `retained_earnings_prior`, `current_year_net_income`. Totals: `total_assets`,
  `total_liabilities`, `total_equity`, `total_liabilities_and_equity`.
- Cash flow sections: `operating`, `investing`, `financing`. Totals:
  `net_operating`, `net_investing`, `net_financing`, `net_change`,
  `opening_cash`, `closing_cash`.
- Sales, liabilities and equity are positive in their normal direction. Costs are
  positive when they reduce income. A contra balance is negative.

Package 9 ships `get_income_statement_by_segment(p_restaurant_id, p_start, p_end)`.
It has the same columns plus `segment_id`, `segment_name`, `direct_amount`,
`shared_amount`, `column_type` (`segment`, `shared` or `total`) and `column_order`.

## 3. File and migration ownership

**Migration versions.** Package `N` uses `20261226NNmmss`, where `NN` is the
two-digit package number. Package 4 uses `20261226040000` to `20261226045959`.
This gives the integration order. Do not edit a migration of a different package.

| Shared file | Rule |
|---|---|
| `supabase/functions/ai-execute-tool/index.ts` | Put the logic in `supabase/functions/_shared/accounting/<topic>.ts`. Add only the import and the `case` here. |
| `supabase/functions/_shared/tools-registry.ts` | Add the definitions of a package in one block. |
| `src/integrations/supabase/types.ts`, `src/types/supabase.ts` | Generate them. Commit them alone, as the last commit. The integration owner generates them again. |
| `src/pages/Banking.tsx`, `src/components/banking/*` | Add new components in new files. Keep each change to an existing file small. |
| `src/components/financial-statements/*` | Package 3 owns them. Package 9 and 11 add new files. |

**pgTAP file names:** `supabase/tests/8N_*.test.sql` for packages 1 to 9, and
`90_*` and `91_*` for packages 10 and 11.

**TLA+ specs:** `specs/tla/ledger-<topic>/`.

## 4. Test database rules

- Each access test covers a user of a different restaurant, a staff member and an
  anonymous caller.
- Each posting function has a closed month test.
- A deferred constraint fires only at commit. Use `SET CONSTRAINTS ALL IMMEDIATE`
  in a pgTAP test.
- Use invented names and round, invented amounts.
