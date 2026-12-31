# Package 7: payroll

**Change on 2026-12-31:** the feature works for each payroll provider. Read
[the design](../../superpowers/specs/2026-12-31-payroll-any-provider-design.md). Where the
text below says "Gusto", it describes the first version.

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
| C14 | A payroll with a paper check: the NET line clears the direct deposits, and the check line clears the check | `87_payroll_match` |
| C15 | A payroll with all totals zero posts nothing | `87_payroll_import` |
| C16 | One payroll from a file and from Gusto's id posts one time. Two ids with the same dates are two payrolls | `87_payroll_import` |
| C17 | The department split adds up to the payroll totals, or the payroll is refused with the difference | `87_payroll_import` |
| C18 | The close check gives one row: `ok`, `open` or `not_applicable` | `87_payroll_close_check` |
| C19 | A read-only report lists the old bank lines that a cost account holds | `87_payroll_close_check` |
| C20 | A repair, the undo of an exclude and the move of an upload keep the match of a bank line | `87_payroll_match` |
| C21 | The close check opens when a payroll changes the days of a month end entry or of a "nothing is owed" record | `87_payroll_accrual`, `87_payroll_close_check`, `specs/tla/ledger-payroll-accrual` |
| C22 | The close check finds a payroll payment in a cost account, and an amount that is open after its usual pay date | `87_payroll_close_check` |
| C23 | An off-cycle payroll with no id and with the dates of a posted one asks the user | `87_payroll_import`, `payroll-books.spec.ts` |
| C24 | A department comes from the list of the restaurant. The pay of one person is not a department | `87_payroll_import`, `payrollDepartments` |
| C25 | A correction refreshes each balance one time | `87_payroll_accrual` |
| C26 | Two imports, a retry and a bank match at the same time keep one entry and no blind change | `specs/tla/ledger-payroll` |

## Design

### Normalized payroll

The source is the processed payroll in Gusto. Gusto calculates and pays the taxes.
The ledger records the result. `src/utils/payrollGustoExport.ts:8` makes the file
that goes INTO Gusto. That file has no taxes and no net pay, so it is not a source.

This shape is the main input. The server accepts only these keys.

```json
{"provider": "gusto", "source_payroll_id": "<uuid, optional>", "run_type": "regular",
 "period_start": "2026-03-02", "period_end": "2026-03-15", "check_date": "2026-03-20",
 "check_amount": 0,
 "totals": {"wages": {"regular": 1000, "overtime": 100}, "paycheck_tips": 0, "cash_tips": 0,
   "employer_taxes": 90, "employee_taxes": 200, "employer_contributions": 0,
   "deductions": 50, "reimbursements": 0, "net_pay": 850},
 "departments": [{"department": "Kitchen", "...": "the same fields as totals"}]}
```

- `departments` is optional. When it is there, each field adds up to `totals`.
- `net_pay = wages + paycheck_tips + reimbursements - employee_taxes - deductions`.
  The server refuses a difference and shows it.
- `check_amount` is the part of the net pay on paper checks.
- Cash tips are for information only. The employee already has that money.

Two adapters make the shape:

| Adapter | Input | State |
|---|---|---|
| `payrollTotals.ts` | The payroll totals of each provider. The field names come from the API of Gusto. The user types them today. An API reader can use the same function later. | Relations checked by the other chat, only for payrolls with no benefits, deductions or reimbursements |
| `payrollJournal.ts` | The payroll journal CSV of each provider | Column names not confirmed |

`payrollTotals.ts` uses `wages = gross_pay - employee_paycheck_tips` and
`tax_debit = employee_taxes + employer_taxes` and `net_pay = net_pay_debit + check_amount`.
It reads `benefits` as the part that the company pays. That is not confirmed. If it is
wrong, the net pay does not agree and the server refuses the payroll.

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

- The id of the source (`source_payroll_id`) is the identity when the source gives it.
- Without an id, the identity is restaurant, provider, pay period, check date and run
  type. Two names of a run that is not regular join when the totals are equal. The company is the restaurant.
- A payroll with an id also finds a row from a file with the same dates. That row
  then keeps the id. Two different ids are always two payrolls.
- No unique key can hold this rule across the two sources. One import lock for each
  restaurant holds it. Two unique indexes are a second guard.
- `import_payroll` takes that lock, then locks the row, then compares the content.
- Different content returns `needs_confirm` with the differences and the `revision`.
  The caller sends that `revision` back to confirm. An old `revision` is refused.
- The change uses `replace_journal_entry`
  (`supabase/migrations/20261225100000_ledger_kernel.sql`).
- Limit: two runs from files with the same type, period and check date look like a
  correction. The preview shows this before a change.
- Limit: a correction in a closed month needs an open month. An undo can use a date
  in an open month.

### Bank match

- `payroll_bank_matches` links a bank line to a payroll and a kind: `net_pay`,
  `paper_checks`, `taxes` or `deductions`. The rows of one bank line add up to the full line.
- A match counts while the bank line has an active entry that debits the payable
  account for the matched amount (`payroll_active_matches`). It does not use the id of
  the entry, because package 4 posts a bank line again with a new id. A new category
  on the bank line opens the amount again.
- Lock order: payroll rows by `id`, then the bank line, then the kernel.
- The payroll row keeps its three payable accounts. A later change of a role does
  not split the credit and the debit between two accounts.
- A deposit pays back a negative open amount. This occurs for a negative payroll, and
  when the source corrects a paid payroll down.
- The bank lines post through `post_bank_transaction_entry` (package 1).

### Month end entry

The estimate has two parts, for each department:

1. An imported payroll with work in the month and a check date after the month end:
   its cost x (its days up to the month end / its days).
2. Days after the last imported regular period of each pay schedule: the daily cost of
   that payroll x days. The function finds a second schedule only when its payrolls
   ran at the same time as the first.

The user can change the amounts. The user can also record that nothing is owed. The database keeps the estimate
that the user saw (`payroll_accrual_reviews`). When the present estimate is different,
the decision is out of date. The card, the import and the close check then show it.
An amount that the user changed by hand stays current. Two entries post together: `payroll_accrual` on the
last day, and `payroll_accrual_reversal` on the first day of the next month.
Tips are not in the estimate.

### Departments

- `payroll_departments` is the list of the restaurant. The owner or the accountant
  changes it on `/payroll/books`. The server refuses each other name.
- The browser compares the labels of the file with the list before a request. A label
  that is not in the list goes to "Other departments" until the user maps or adds it.
- A department that is private, or that has one employee, posts under
  "Other departments". When that line has one person, the smallest department joins it.
- That line has one amount for all the wage types. A salary line with one person would
  show the pay of that person.
- `employees` holds a number for each employee with pay, in the order of the file. The
  numbers show that two departments have the same person. The books do not keep them.
  A department with no numbers counts as one person.
- Limit: a payroll with no department split shows its wage types for the full company.
- The import dialog has the class `ph-no-capture`, because a label can be a name.

### Privacy

- The browser reads the file and adds up the departments. Only totals leave the browser.
- A parser message gives a row number and a column name. It never gives a cell value.
- The app does not send the file name.
- The parser refuses a row that has more cells than the header. A comma in an address
  can move an address into a different column.
- The browser and the server refuse a department with the words of an employee name,
  in any order. They also refuse a department with four or more digits.
- The server refuses an unknown key.
- The kernel logs the lines of each entry in `ledger_history`. The rule for one person
  runs before the entry, so it also covers the history.

### Access

Write: `edit:transactions` and `view:payroll`. Read: `view:transactions` and
`view:payroll`. The bookkeeper role has these, and has no `edit:payroll`
(`src/lib/permissions/definitions.ts:258`).

### Close check and old lines

`ledger_close_check_payroll` returns `open` for each of these items:

- A payroll of the month has no active entry.
- A Gusto withdrawal of the month has no category.
- A payroll payment of the month is in a cost account. A fee is not a payment.
- Net pay or taxes are open 7 days after the check date. Deductions are open after
  30 days. A paper check can stay open. A restaurant with no bank lines has no such item.
  An amount does not count when its payable account has a zero balance. A manual entry
  can clear a deduction that the company keeps. The payroll page still shows it as open.
- A bank line pays a payroll that somebody undid.
- The month end decision is out of date.
- The estimate for the month end is not zero, and the month end entry is missing.
- The last payroll is too old for an estimate.

It returns `not_applicable` when the restaurant has no payroll near the month.

`report_old_payroll_lines` lists the bank lines with "Gusto" that a cost account holds.
Before this package, NET went to wages and TAX went to payroll tax cost. Tips then
counted as wages. The report changes nothing.

### Limits

- `view:transactions` shows wages by department in the entry lines. The history holds
  no department amounts apart from those lines.

## Column names: not confirmed

No provider confirmed a column name. **Each name in `COLUMN_NAMES`
(`src/lib/payrollImport/payrollJournal.ts`) is an assumption.** The person selects the
columns that the import does not find.

## TLC result

- `specs/tla/ledger-payroll`: 8/8 configs matched their EXPECT. The design config has 1,911,395 distinct states.
- `specs/tla/ledger-payroll-accrual`: 3/3 configs matched their EXPECT. 133 distinct
  states. The model showed that the server must keep the estimate that the user saw.
  An import between the read and the post hides the old decision without it.

| Config without one guard | Invariant that breaks |
|---|---|
| `NoImportLock` (a file and a source id at the same time) | `OneActiveEntry` |
| `NoProviderMatch` (a wrong provider selection) | `OneActiveEntry` |
| `NoRowLock` | `NoOverMatch` |
| `NoRevision` | `NoBlindReplace` |
| `NoConfirm` | `NoBlindReplace` |
| `NoMatchKey` | `LineCountsOnce` |
| `NoContentMatch` (a match with the entry id) | `PaymentStaysMatched` |
| `PayrollAccrual_NoBaseline` | `OkMeansCurrent` |
| `PayrollAccrual_ServerEstimate` | `OkMeansCurrent` |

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

## Green output

This is the state after the review of the combined branch.

```text
$ .claude/skills/run-tla/tlc.sh all specs/tla/ledger-payroll            7/7 configs
$ .claude/skills/run-tla/tlc.sh all specs/tla/ledger-payroll-accrual    3/3 configs
$ dev-tools/accounting-db.sh test '87*'     4 of 4 files pass (123 + 63 + 57 + 27 = 270 tests)
$ dev-tools/accounting-db.sh test           297 of 301 files pass
$ npm run test                              1176 files pass, 1 skipped
$ npm run lint                              exit 0
$ npm run build                             exit 0
$ npx playwright test payroll-books         1 passed
```

The 4 files that fail are `84_bank_account_links`, `86_closed_month_posting`,
`86_reconcile` and `86_reconcile_changes`. They fail on the combined branch before this
change also. They name no payroll function.

Three sessions made 150 corrections and month end posts at the same time. There was no
deadlock, and each cached balance was correct.

Tests changed after the red commit, for these reasons:

- The payload changed: the master session made the Gusto totals the main input.
- One test compared arrays of different sizes, which `array_agg` cannot do.
- The parser now refuses a file with no "Employer Taxes" column, and warns when the
  file does not end with a total row.
- `get_payroll_imports` got a page size, so the hook test expects `p_limit`.
- A refund match is now correct, so the tests expect it.
