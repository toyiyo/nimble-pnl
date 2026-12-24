# Package 7: payroll from Gusto

Goal: each payroll posts gross wages and employer taxes, and the bank lines clear it.
All data in this package is invented.

## Success criteria

The pgTAP files are in `supabase/tests/`. The Vitest files are in `tests/unit/`.

| # | Criterion | Test that proves it |
|---|---|---|
| C1 | A payroll with tips, two departments and employer taxes posts one entry that balances | `87_payroll_import` |
| C2 | Wages post by department and by type. Employer taxes are a cost | `87_payroll_import` |
| C3 | Paycheck tips reduce tips owed. They are not a wage cost. Cash tips post no line | `87_payroll_import` |
| C4 | Deductions go to their own liability. Reimbursements are not wages | `87_payroll_import` |
| C5 | An identical payroll changes nothing | `87_payroll_import`, `gustoPayrollJournal` |
| C6 | A corrected payroll changes nothing until a confirm. A stale confirm is refused | `87_payroll_import` |
| C7 | A closed month refuses the import, the bank match and the accrual | all three SQL files |
| C8 | One withdrawal clears two amounts. Two withdrawals clear one amount | `87_payroll_match` |
| C9 | The amounts to pay clear to zero. A match cannot go over the amount to pay | `87_payroll_match` |
| C10 | A retry of a match changes nothing. An unmatch opens the amounts again | `87_payroll_match` |
| C11 | The month end entry posts on the last day and reverses on the first day of the next month | `87_payroll_accrual` |
| C12 | No name, address, tax number or bank detail reaches the request, the database, the history or a log | `gustoPayrollJournal`, `usePayrollLedger`, `87_payroll_import` |
| C13 | A user of a different restaurant, a staff member and an anonymous caller are refused | all three SQL files |
| C14 | Two imports, a retry and a bank match at the same time keep one entry and no blind change | `specs/tla/ledger-payroll` |

## Design

### Normalized payroll

An adapter makes this shape. The Gusto file is the first adapter. A Gusto API
adapter can make the same shape later. The server accepts only these keys.

```json
{"provider": "gusto", "run_type": "regular",
 "period_start": "2026-03-02", "period_end": "2026-03-15", "check_date": "2026-03-20",
 "departments": [{"department": "Kitchen", "wages": {"regular": 1000, "overtime": 100},
   "paycheck_tips": 0, "cash_tips": 0, "employer_taxes": 90, "employee_taxes": 200,
   "employer_contributions": 0, "deductions": 50, "reimbursements": 0, "net_pay": 850}]}
```

Rule for each department:
`net_pay = wages + paycheck_tips + reimbursements - employee_taxes - deductions`.
Cash tips are for information only. The employee already has that money.

### The entry, dated on the check date

| Side | Amount | Role (qualifier) |
|---|---|---|
| Debit | wages, one line for each department and type | `wages` (department) |
| Debit | employer taxes, for each department | `employer_taxes` (department) |
| Debit | employer contributions, for each department | `employee_benefits` (department) |
| Debit | reimbursements, for each department | `reimbursements` (department) |
| Debit | paycheck tips, for each department | `tips_payable` |
| Credit | net pay | `net_pay_payable` |
| Credit | employee taxes + employer taxes | `payroll_taxes_payable` |
| Credit | deductions + employer contributions | `payroll_deductions_payable` |

A negative amount uses the other side.

### New roles (request to the integration owner)

`payroll_deductions_payable`, `employee_benefits`, `reimbursements`, `accrued_payroll`.
`docs/accounting/CONTRACTS.md` lists only the four base roles for package 7.
`setup_payroll_accounts` maps or creates the missing accounts. It does not set
`tips_payable`, because package 2 owns it.

### Identity and corrections

- One `payroll_imports` row for each restaurant, provider, pay period, check date
  and run type. A unique constraint holds this rule. The company is the restaurant.
- `import_payroll` inserts or locks that row first. It then compares the content.
- Different content returns `needs_confirm` with the differences and the `revision`.
  The caller sends that `revision` back to confirm. An old `revision` is refused.
- The change uses `replace_journal_entry`
  (`supabase/migrations/20261225100000_ledger_kernel.sql`).
- Limit: two runs of the same type, period and check date look like a correction.
  The preview shows this before a change.

### Bank match

- `payroll_bank_matches` links a bank line to a payroll and a kind: `net_pay`,
  `taxes` or `deductions`. The rows of one bank line add up to the full line.
- A match counts only while its bank entry is active. A new category on the bank
  line therefore opens the amount again.
- Lock order: payroll rows by `id`, then the bank line, then the kernel.
- The payroll row keeps its three payable accounts. A later change of a role does
  not split the credit and the debit between two accounts.
- The bank lines post through `post_bank_transaction_entry` (package 1).

### Month end entry

The estimate has two parts, for each department:

1. An imported payroll with work in the month and a check date after the month end:
   its cost x (its days up to the month end / its days).
2. Days after the last imported regular period: the daily cost of that payroll x days.

The user can change the amounts. Two entries post together: `payroll_accrual` on the
last day, and `payroll_accrual_reversal` on the first day of the next month.
Tips are not in the estimate.

### Privacy

- The browser reads the file and adds up the departments. Only totals leave the browser.
- A parser message gives a row number and a column name. It never gives a cell value.
- The app does not send the file name.
- The server refuses an unknown key. It also refuses a department that has the name
  of an employee.

### Access

Write: `edit:transactions` and `view:payroll`. Read: `view:transactions` and
`view:payroll`. The bookkeeper role has these, and has no `edit:payroll`
(`src/lib/permissions/definitions.ts:258`).

## Gusto column names: not confirmed

The network policy of the container blocks the Gusto help pages. A web search
confirmed the CSV format, the department grouping, and that columns depend on the
company. It did not confirm any column name. **Each name in `GUSTO_COLUMNS`
(`src/lib/payrollImport/gustoJournal.ts`) is an assumption.** A real header row
changes only that map.

## TLC result

`.claude/skills/run-tla/tlc.sh all specs/tla/ledger-payroll`: 6/6 configs matched
their EXPECT. The planned design passes with 110,368 distinct states.

| Config without one guard | Invariant that breaks |
|---|---|
| `NoUniqueKey` (also no row lock) | `OneActiveEntry` |
| `NoRowLock` | `NoOverMatch` |
| `NoRevision` | `NoBlindReplace` |
| `NoConfirm` | `NoBlindReplace` |
| `NoMatchKey` | `LineCountsOnce` |

The model does not cover the closed month. `specs/tla/ledger-kernel` covers it.

## Red output

```text
$ dev-tools/accounting-db.sh test '87*'
FAIL 87_payroll_accrual.test.sql  ERROR:  relation "payroll_imports" does not exist
FAIL 87_payroll_import.test.sql   ERROR:  relation "payroll_imports" does not exist
FAIL 87_payroll_match.test.sql    ERROR:  relation "payroll_imports" does not exist
0 of 3 files pass

$ npx vitest run tests/unit/gustoPayrollJournal.test.ts tests/unit/usePayrollLedger.test.tsx
Error: Failed to resolve import "@/lib/payrollImport/gustoJournal"
 Test Files  2 failed (2)
      Tests  no tests
```
