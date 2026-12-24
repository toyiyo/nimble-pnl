# Package 8: loan, equipment and landlord allowance

Goal: the balance sheet shows what the business owns and owes. The monthly entries post on time.

## 1. Success criteria

| # | Criterion | Proof |
|---|---|---|
| 1 | A loan record holds the lender, the liability account, the interest account, the start date, the rate and the rate method. | `88_loan_disbursements` |
| 2 | Money that the lender paid to a vendor debits equipment, buildout or startup cost. It credits the loan. No bank line is necessary. | `88_loan_disbursements` |
| 3 | A retry of a disbursement does not post it again. | `88_loan_disbursements` |
| 4 | A payment gets a suggested split. The rate method changes the interest. A draw in the middle of the period counts from its own date. | `88_loan_payments` |
| 5 | The statement is correct. The ledger holds the typed amounts, also when they differ from the suggestion. | `88_loan_payments` |
| 6 | After vendor payments and three monthly payments, the loan balance equals the statement. | `88_loan_payments` |
| 7 | Only the interest is on the P&L. The principal and the escrow are not. A lender fee uses its own account. | `88_loan_payments` |
| 8 | An equipment purchase debits the asset account. The function refuses an accumulated depreciation account. | `88_asset_purchases` |
| 9 | The user sees each purchase that has an accumulated depreciation category, with a suggested asset account. | `88_asset_purchases` |
| 10 | A schedule posts amortization for loan costs, a franchise fee or a similar item. | `88_monthly_entries` |
| 11 | The run posts one entry for each item and month. A second run posts nothing. | `88_monthly_entries`, `88_depreciation_run`, TLC `OneEntryPerMonth` |
| 12 | One failed item does not stop the others. | `88_monthly_entries`, TLC `FailureIsLocal` |
| 13 | The sum of all months equals the cost less the salvage value. The last month takes the difference. | `88_monthly_entries`, `88_depreciation_run` |
| 14 | A closed month gets no entry. The run lists the item. The user can choose a date in an open month. The key stays the original month. | `88_monthly_entries`, TLC `NoCommitAfterClose` |
| 15 | The landlord allowance is one deferred balance and one entry each month. The user chooses both accounts and the number of months. | `88_monthly_entries` |
| 16 | The screen says that the tax preparer decides the treatment. | `tests/unit/AmortizationDialog.test.tsx` |
| 17 | A user of a different restaurant, a staff member and an anonymous caller cannot read or write. | each `88_*` file |
| 18 | The cron job posts only for a restaurant that turned it on, and only from the month that the user chose. | `88_monthly_entries` |
| 19 | The month-end close shows a month with a missing entry as `open`. | `88_depreciation_close_check` |
| 20 | The user can undo a draw, a payment and a month. The balance, the equipment list and the open months follow. | `88_loan_disbursements`, `88_loan_payments`, `88_monthly_entries`, `88_depreciation_run` |
| 21 | An asset edit never leaves an amount with no month. A split divides the purchase and the salvage value. | `88_depreciation_run` |
| 22 | The loan balance and the asset list are available on each date, with the disposed assets. | `88_loan_payments`, `88_asset_register` |
| 23 | A disposal with no journal entry shows a warning on the asset page and in the close check. | `88_asset_register`, `tests/e2e/loan-assets.spec.ts` |
| 24 | A brand change, an exclude and its undo, a bank repair and an upload move keep the payment, the draw and the purchase. A new category from a person ends them. | `88_bank_rewrites` |
| 25 | A reconciled line and a transfer are refused. | `88_bank_rewrites` |
| 26 | The interest suggestion counts the months since the last month with interest. | `88_loan_payments`, `tests/unit/LoanPaymentDialog.test.tsx` |
| 27 | A disposed asset has its open months up to the disposal. | `88_asset_register` |

## 2. What exists

- `supabase/migrations/20260122000000_create_assets_equipment.sql:36` holds the three accounts of an asset. No code uses `asset_account_id` in an entry.
- `20260122000000_create_assets_equipment.sql:361` adds `rate * months` with no round step. The kernel refuses a part of a cent (`20261225100000_ledger_kernel.sql:295`).
- `20260122000000_create_assets_equipment.sql:108` permits one schedule row for each asset and period start. After a reversal, the old row stops a new entry.
- `20260201160000_add_quantity_to_assets.sql:70` splits an asset. The new asset has no posted months, so a monthly run would post the old months again.
- `src/lib/chartOfAccountsUtils.ts:38` gives each accumulated depreciation account a parent. The parent is the asset account. The review list uses this link for its suggestion.
- No loan record and no amortization record exist.

## 3. Design

### Tables

| Table | Use |
|---|---|
| `loans` | The loan and its accounts, rate and method |
| `loan_disbursements` | One draw: paid to vendors, or paid into the bank |
| `loan_payments` | One bank line with its interest, principal, fees and escrow |
| `asset_purchases` | The link from an asset to the bank line or draw that paid for it |
| `amortization_schedules` | Loan costs, franchise fee, landlord allowance, other |
| `monthly_entry_settings` | The first month that the cron job can post |

`assets` gets `in_service_date` and `depreciation_from_month`.

**Active records.** A draw, a payment or a purchase counts while its bank line has an active entry with its
amount on its account. The id of the entry can change: a brand change, a repair, an upload move and the
undo of an exclude post the line again. A new category from a person ends the record. The views
`active_loan_payments`, `active_loan_disbursements` and `active_asset_purchases` hold this rule.

### Loan interest

`interest_method` is an input of the loan record:

| Method | Interest |
|---|---|
| `monthly` | balance x rate / 12 |
| `30/360` | balance x rate x 30-day-month days / 360 |
| `actual/360` | balance x rate x calendar days / 360 |
| `actual/365` | balance x rate x calendar days / 365 |

The `monthly` method counts the full months since the last month with interest. A payment can come 7 days
early. A missed month gives two months, and an extra payment gives none. The screen shows the number.
The day methods count from the last payment. Each draw counts from its own date.
The rate is the current rate of the loan. The user changes it when the lender changes it.
The result is a suggestion. `record_loan_payment` posts the amounts that the user confirms.

`opening_principal` is the balance on the date when the user starts the record. Package 5
posts the opening balance entry. The loan record does not post it.

### Monthly amounts

`ledger_spread_amount(total, months, posted_months, posted_amount)` gives the next month:

1. One month is left: the full remaining amount.
2. The posted amount equals `round(total / months, 2) * posted_months`: that same base amount.
3. All other cases (an edit, a split, an opening amount): the remaining amount, divided by the months left.

The sum is always exact. A closed month that has no entry stays in the count of months left.
Its amount thus does not move into a different month.

The first month is the month of `in_service_date`. If that date is empty, it is the month of the purchase.
Each month is a full month.

### Monthly run

`run_monthly_entries(restaurant, month, items, entry_date)`:

1. Find the items that have no entry for the month.
2. Lock **all** source rows: assets by `id`, then schedules by `id`.
3. Take the shared period lock.
4. For each item, open a subtransaction. Read the posted months again. Post.
5. Refresh the account balances one time.

The result has one row for each item: `posted`, `already_posted`, `closed`, `not_ready` or `failed`.
The posted months come from the ledger. If the cron job misses a day, the next run finds the months.

The cron job is a procedure. It commits after each month of each restaurant. The locks are thus short,
and a timeout keeps the work that is complete.

The cron job is off for each restaurant until the user turns it on. The user chooses the first month.
A deploy thus posts nothing.

### Edits, splits and undo

- `asset_depreciation_schedule` has no client write. The run and the close check trust its rows.
- An edit of the cost, the life or the dates sets the status again. The database refuses an edit that
  leaves an amount with no month.
- A split divides the cost, the salvage value, the posted months and the purchase link. An undo of an
  earlier month changes both parts. An older split divided only the total. Its months have no undo.
- An asset account with a credit balance counts as accumulated depreciation, also with a different subtype.
- `undo_monthly_entry` reverses one item and month. A bank line keeps its own date, so its month must be open.

### Limits of this package

- An asset disposal does not post an entry. The owner makes a journal entry and links it with
  `resolve_asset_disposal`. The warning shows until then, and again after a reversal of that entry.
- The record does not decide the tax treatment. The screen says so.
- A loan payment needs a bank line. A payment from a personal account needs a manual entry (package 5).

## 4. TLA+ check

Spec: `specs/tla/ledger-monthly-run/`. Actors: the cron job, a user click, a retry of each, a user who posts
a different entry, and a month close.

| Config | Result |
|---|---|
| `MonthlyRun` | pass, 22880 states |
| `MonthlyRun_LockPerItem` | deadlock: run, item editor and close |
| `MonthlyRun_NoSort` | deadlock: two runs |
| `MonthlyRun_NoRecheck` | `OneEntryPerMonth` fails |
| `MonthlyRun_NoSavepoint` | `FailureIsLocal` fails |
| `MonthlyRun_RefreshPerItem` | deadlock: run and a different poster |

The model changed the design in two places. The run locks all source rows before the period lock.
The run refreshes the balances one time at the end.

`specs/tla/ledger-kernel/` covers a retry of one draw or one payment.

## 5. Dependencies

| Need | From | State |
|---|---|---|
| `post_bank_transaction_entry`, `reverse_bank_transaction_entries` | package 1 | ready |
| `post_asset_depreciation` with `p_entry_date`, `p_source`, `p_skip_rebuild` | package 1 | ready |
| `ledger_close_check_depreciation` | package 6 calls it | this package has the body |

## 6. First red output

```text
$ dev-tools/accounting-db.sh test "88_*"
FAIL 88_asset_purchases.test.sql
88_asset_purchases.test.sql:72: ERROR:  function get_accumulated_depreciation_purchases(unknown) does not exist
FAIL 88_depreciation_run.test.sql
88_depreciation_run.test.sql:62: ERROR:  function run_monthly_entries(unknown, date) does not exist
FAIL 88_loan_disbursements.test.sql
 not ok 1 - the owner saves a loan
88_loan_disbursements.test.sql:60: ERROR:  relation "loans" does not exist
FAIL 88_loan_payments.test.sql
88_loan_payments.test.sql:58: ERROR:  function save_loan(unknown, jsonb) does not exist
FAIL 88_monthly_entries.test.sql
88_monthly_entries.test.sql:58: ERROR:  function save_amortization_schedule(unknown, jsonb) does not exist
0 of 5 files pass
```

Vitest: 4 files fail with `Failed to resolve import`. The components and the helpers do not exist.

Each failure is a missing function, table or file. This is the correct cause.

## 7. Review and green output

Five reviewers read the first build. Their tests came first: 4 of 6 files failed for a missing function or
the reported fault. Then the fix followed. One suggestion is not in the code: the account fields keep the
plain list, because the user can type the account number to select it.

```text
$ dev-tools/accounting-db.sh test '88_*'
7 of 7 files pass
$ .claude/skills/run-tla/tlc.sh all specs/tla/ledger-monthly-run
---- 6/6 configs matched their EXPECT
```

A race of 6 cron calls and 6 user runs on 60 items and 11 months gave 660 entries, 0 duplicates and
0 stale balances.

## 8. Second review

An independent review found eight faults. Each one got a test first. The red output of the first run:

```text
FAIL 88_asset_register.test.sql       not ok 20 to 23: the months before the disposal are open (have: NULL)
FAIL 88_bank_rewrites.test.sql        not ok 3, 5, 7, 10: 60000.00/60000.00/0/60000.00/0
                                      want: 60000.00/61000.00/900.00/60000.00/1200.00
FAIL 88_depreciation_run.test.sql     not ok 47: an undo works after a split with a rounded share
FAIL 88_loan_disbursements.test.sql   not ok 34: before the void date, the record has the draw (have: 0/60000.00)
FAIL 88_loan_payments.test.sql        record "r" has no field "interest_months"
3 of 8 files pass
```

Green: 8 of 8 files pass, and 333 of 333 files on the combined branch. The rule test fails without the hold
(`have: true,true`, `want: false,true`). With 50,000 bank lines, the loan and asset lists take 12 to 98 ms.
