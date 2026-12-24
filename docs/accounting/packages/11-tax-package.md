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
| 10 | The adjusted trial balance has the columns before, adjustments and after. Before plus adjustments equals after. After equals `get_trial_balance`. | `91_adjusted_trial_balance.test.sql` |
| 11 | On the worksheet, the tax collected in the ledger equals the credits to the sales tax account, net of reversed entries. | `91_sales_tax_report.test.sql` |
| 12 | The worksheet shows the register side, the ledger side and each difference. | `91_sales_tax_report.test.sql` |
| 13 | If the POS does not give taxable sales, the line is "not available". It is not zero. | `91_sales_tax_report.test.sql` |
| 14 | A tax preparer cannot post. This is proved for each function in `pg_proc` that writes the ledger. | `91_tax_preparer_access.test.sql` |
| 15 | A tax preparer reads the ledger, the reports, the history and the tax lines, and can change only the tax lines. | `91_tax_preparer_access.test.sql` |
| 16 | `collaborator_accountant` keeps `edit:transactions`. | `91_tax_preparer_access.test.sql` |
| 17 | A text cell that starts with `=`, `+`, `-` or `@` is not a formula. | `taxPackageFiles.test.ts` |
| 18 | A general ledger of 50,000 lines does not stop the browser. | The worker in `src/lib/taxPackage/worker.ts`; one page for each request |

## 2. Facts about the current code

- The kernel checks `edit:transactions` in each posting function
  (`supabase/migrations/20261225100000_ledger_kernel.sql:304`, `:407`, `:488`).
- `ledger_history` is readable with `view:transactions` (`20261225100000_ledger_kernel.sql:154`).
- A role maps to areas, and an area level maps to capabilities
  (`supabase/migrations/20260806140000_legacy_role_sensitive_flags.sql:223`).
- `sales_goals` added capabilities with a rewrite of the live function body
  (`supabase/migrations/20261213120000_goals_area.sql:46`). This package does the same.
- A direct insert into `user_restaurants` can leave `role_id` NULL
  (`supabase/tests/role_member_counts_test.sql:9`).
- The register side has tax rows with `adjustment_type = 'tax'`
  (`supabase/migrations/20260814140000_monthly_sales_metrics_refunds.sql`, `monthly_adjustments`).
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
  reports, the ledger and the history. The other accounting pages have edit buttons.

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
maximum id does not change.

### Files

The download is one ZIP file with one Excel file and one PDF file. The Excel file
has one sheet for each section. The PDF file has each section except the lines of
the general ledger. The PDF names the general ledger and says that its lines are in
the Excel file. A web worker makes both files.

### Sales tax worksheet

| Side | Lines |
|---|---|
| Register | gross sales, discounts, refunds, net sales, taxable sales, exempt sales, tax collected |
| Ledger | tax owed at the start, tax collected, tax paid, tax owed at the end |
| Difference | register tax less ledger tax, tax collected less tax paid |

For each entry that is not a reversal, a credit is tax collected and a debit is tax
paid. A reversal subtracts from the side of its original entry. Then: start +
collected - paid = end.

Taxable sales come from Focus. Exempt sales are the net sales less the taxable
sales, and the note on the line says so. For each other POS both lines are "not
available". If one POS in the period has no taxable sales, the total is "not
available" too.

### Sections that other packages supply

`tax_package_loans` and `tax_package_reconciliations` each return a state, a reason
and rows. Now they return "not available". Packages 8 and 6 replace the source.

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
