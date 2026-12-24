# Package 11: tax package and sales tax

A tax preparer gets the full year from one download. The owner can check the
sales tax debt on one worksheet. The app does not file anything.

## 1. Success criteria

| # | Criterion | Test that proves it |
|---|---|---|
| 1 | One download has 12 sections: adjusted trial balance, trial balance, income statement, balance sheet, cash flow, general ledger, sales tax, tax lines, equipment, loans, bank reconciliations and the contents list. | `91_tax_package.test.sql` "the manifest names each section"; `taxPackageFiles.test.ts` |
| 2 | Each stored section has the same rows as the report function that the page calls. | `91_tax_package.test.sql` "section ... equals the report" |
| 3 | The Excel file and the PDF file have the same amounts as the stored sections. | `taxPackageFiles.test.ts` reads the Excel file back |
| 4 | A section with no data source has the state "not available" and a reason. It stays in the contents list. | `91_tax_package.test.sql`, `taxPackageFiles.test.ts` |
| 5 | All sections come from one ledger state, also when a user posts at the same time. | `specs/tla/ledger-tax-package`; `91_tax_package.test.sql` "each function that the build reads is STABLE" |
| 6 | The browser refuses a package that lost a page. | `taxPackageDownload.test.ts` |
| 7 | The page tells the user when the books changed after the package. | `91_tax_package.test.sql` "a new entry makes the package old" |
| 8 | The tax preparer maps an account to a tax line. The app never fills a line. An account with no line shows as "No tax line". | `91_tax_lines.test.sql` |
| 9 | Each change to a tax line is in the history with the old and the new value. | `91_tax_lines.test.sql` |
| 10 | The adjusted trial balance has the columns before, adjustments and after. Before plus adjustments equals after. For a balance sheet account, after equals `get_trial_balance`. The income accounts add up to the net income of the year. | `91_adjusted_trial_balance.test.sql` |
| 11 | On the worksheet, the tax collected in the ledger equals the credits to the sales tax account, net of reversed entries. | `91_sales_tax_report.test.sql` |
| 12 | The worksheet shows the register side, the ledger side and each difference. | `91_sales_tax_report.test.sql` |
| 13 | If the POS does not give taxable sales, the line is "not available". It is not zero. | `91_sales_tax_report.test.sql` |
| 14 | A tax preparer cannot post. This is proved for each function in `pg_proc` that writes the ledger, the bank lines, the accounts, the assets or the periods. | `91_tax_preparer_access.test.sql` |
| 15 | A tax preparer reads the ledger, the reports, the history and the tax lines, and can change only the tax lines. | `91_tax_preparer_access.test.sql` |
| 16 | `collaborator_accountant` keeps `edit:transactions`. | `91_tax_preparer_access.test.sql` |
| 17 | A text cell that starts with `=`, `+`, `-` or `@` is not a formula. | `taxPackageFiles.test.ts` |
| 18 | A general ledger of 50,000 lines does not stop the browser. | The worker in `src/lib/taxPackage/worker.ts`; one page for each request |

## 2. Facts about the current code

- The kernel checks `edit:transactions` in each posting function
  (`supabase/migrations/20261225100000_ledger_kernel.sql:280`, `:383`, `:460`).
- `ledger_history` is readable with `view:transactions` (`20261225100000_ledger_kernel.sql:137`).
- A role maps to areas, and an area level maps to capabilities
  (`supabase/migrations/20260806140000_legacy_role_sensitive_flags.sql:223`).
- `sales_goals` added capabilities with a rewrite of the live function body
  (`supabase/migrations/20261213120000_goals_area.sql:46`). This package does the same.
- A direct insert into `user_restaurants` can leave `role_id` NULL
  (`supabase/tests/role_member_counts_test.sql:9`).
- The register side has tax rows with `adjustment_type = 'tax'`
  and sale rows with a tax liability category
  (`supabase/migrations/20260814140000_monthly_sales_metrics_refunds.sql:142`, `:143`).
- Only the Focus check feed stores taxable sales: `focus_orders.taxable_sales`
  (`supabase/migrations/20260701120000_focus_transactions.sql:30`).
  No POS table stores exempt sales.

## 3. Design

### Role

The new builtin role is `collaborator_tax_preparer` ("Tax Preparer").

| Area | Level |
|---|---|
| `tax_package` (new) | manage |
| `transactions`, `chart_of_accounts`, `financial_statements`, `assets`, `settings` | view |

- `view:tax_package` lets a user make and download a package.
- `edit:tax_line_map` lets a user change a tax line.
- Owner, Manager and Accountant also get `tax_package` at manage.
- The role opens only `/tax-package`, `/settings` and `/help`. The page has the
  reports, the ledger and the history. The statements page has buttons that change the
  books (`src/pages/FinancialStatements.tsx:116`).

### One snapshot

`create_tax_package` runs one `INSERT ... SELECT` statement. All report functions
are `STABLE`, so PostgreSQL gives them the snapshot of that statement. The function
stores each section in pages of 1,000 rows. The browser then reads stored pages.
A post during the download cannot change them.

`tax_packages.manifest` holds the page count and the row count of each section. The
browser compares them with the pages that it got. The app keeps the 5 newest
packages of a restaurant. If a newer build deletes a package during a download, the
browser shows an error and makes no file.

The mark is the **count** of `ledger_history` rows, not the maximum id. An entry
gets its id at the insert and can commit after an entry with a higher id. Then the
maximum id does not change. The count has only the entries up to the end of the
period and the tax line changes. An entry of the next year does not make the package old.
The mark covers the ledger and the tax lines. It does not cover POS rows or assets, so
the page also shows the time of the build.

One statement writes both tables: it reads the sections one time, and it writes the
manifest, the mark and the pages from that read. The build asks `get_general_ledger`
for all rows. If the function has a row limit, the build reads the other pages in the
same statement and stops with an error if a row is missing. A ledger of 50,000 lines
takes 1.7 seconds (local check). `create_tax_package` sets `statement_timeout` to 60 seconds.
A user reads a package with `view:tax_package` and `view:financial_statements`.

### Balances of a year

The ledger has no closing entries, so `get_trial_balance` gives an income account with
all earlier years. A tax return needs one year. The adjusted trial balance and the tax
lines use only the movement of the period for an income account. One line, "Retained
earnings from earlier years", has the earlier years, so the columns still balance.

Equipment that the restaurant disposed of before the end has a book value of zero.

### Files

The download is one ZIP file with one Excel file and one PDF file. The Excel file
has one sheet for each section. The PDF file has each section except the lines of
the general ledger. The PDF names the general ledger and says that its lines are in
the Excel file. A web worker makes both files.

### Sales tax worksheet

| Side | Lines |
|---|---|
| Register | gross sales, discounts, refunds, net sales, taxable sales, sales with no tax, tax collected |
| Ledger | tax owed at the start, tax on sales, tax returned, net tax collected, tax paid, tax owed at the end |
| Difference | register tax less ledger tax, tax collected less tax paid |

A credit is tax on sales. A debit of a `pos_sales_day` entry is tax that went back to
customers. Each other debit is tax paid. The net tax collected is the tax on sales less
the tax returned. A reversal subtracts from the side of its original entry. Then:
start + net collected - paid = end. An entry of the kind `opening` is tax owed at the start.

Taxable sales come from Focus. "Sales with no tax" is the net sales less the
taxable sales. The feed does not give the reason, so the name is not "exempt". For each other POS both lines are "not
available". If one POS in the period has no taxable sales, the total is "not
available" too.

If the register has tax and the taxable sales are zero, the feed gave no value. Then
the line is "not available" too.

### Page

`/tax-package` has the tabs Package, Reports, Ledger, Tax lines, Sales tax and History.
The tax year is in the URL. The tabs use Radix `Tabs` with `activationMode="manual"`.

| Part | Rule |
|---|---|
| Access | The page needs `view:tax_package`. It starts no query without it. The chef and the operations manager do not see the item. |
| States | Each tab has a loading, an error and an empty state. |
| Package | States: no package, build, ready, books changed, failed. The build and the download show progress. |
| Tax lines | A draft stays in the page when the user changes the tab. Blur and Enter save it. The same value sends no request. |
| Ledger, History | Server pages. The history uses the last id as the cursor. |

### Sections that other packages supply

`tax_package_loans` calls `get_loans` and `get_loan_activity` of package 8. It has one row
for each loan with the balance at the start, the new borrowing, the payments and the
balance at the end. One row for each loan account shows the difference to the ledger.
Without these functions the section is "not available".
Test: `91_tax_package_loans.test.sql`.

`tax_package_reconciliations` calls the functions of package 6. It has one row for each
completed report with a statement date in the period, then the open items of that
report. The cleared lines are in the general ledger. An account with no completed
report has its own row. Without the tables of package 6 the section is "not available".
Test: `91_tax_package_reconciliations.test.sql`.

## 4. TLA+ check

Spec: `specs/tla/ledger-tax-package/`. Invariants: `FilesAgree`, `FreshIsTrue`.

```text
OK    TaxPackage: pass (expected pass; 630 distinct states found)
OK    TaxPackage_LiveReads: violation (expected violation; 386 distinct states found)
OK    TaxPackage_MaxIdMark: violation (expected violation; 78 distinct states found)
OK    TaxPackage_NoPageCheck: violation (expected violation; 424 distinct states found)
OK    TaxPackage_PerStatement: violation (expected violation; 536 distinct states found)
---- 5/5 configs matched their EXPECT
```

## 5. Red state

The tests fail because the role, the tables, the functions and the files do not exist.

```text
dev-tools/accounting-db.sh test '91*'      0 of 5 files pass
  91_adjusted_trial_balance  ERROR: ... violates check constraint "user_restaurants_role_check"
  91_sales_tax_report        ERROR: function get_sales_tax_report(unknown, date, date) does not exist
  91_tax_line_map            ERROR: ... violates check constraint "user_restaurants_role_check"
  91_tax_package             ERROR: ... violates check constraint "user_restaurants_role_check"
  91_tax_preparer_access     not ok 1 - a membership can have the role collaborator_tax_preparer
dev-tools/accounting-db.sh test 'roles_*'  0 of 3 files pass (the new counts of roles and areas)
npx vitest run (13 files)                  Test Files 8 failed | 5 passed, Tests 12 failed | 274 passed
```

## 6. State on the merged branch (packages 1, 3, 4, 5, 6, 7 and 9)

```text
tlc.sh all specs/tla/ledger-tax-package    5/5 configs matched their EXPECT
dev-tools/accounting-db.sh test            302 of 308 files pass
npx vitest run (4 shards)                  15323 passed, 2 skipped
```

Two of the six files are from this package:

- `91_tax_package_loans` waits for the functions of package 8.
- `91_tax_preparer_access` waits for one access check of package 1.

The other four also fail on the integration branch without this package.
Do not give the tax preparer role to a user before 91_tax_preparer_access passes.
