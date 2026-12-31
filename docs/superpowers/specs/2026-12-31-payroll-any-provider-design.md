# Payroll in the books, from each payroll provider

Goal: "Payroll in the Books" works for each payroll provider when the restaurant has the correct data.
All data in this work is invented.

## The state before this change

- The table accepts one provider (`supabase/migrations/20261226070000_payroll_ledger.sql:13`).
- The import refuses each other provider (`supabase/migrations/20261226070000_payroll_ledger.sql:268`).
- The bank match, the old-line report and the close check look for "gusto"
  (`20261226070000_payroll_ledger.sql:1041`, `:1369`, `:1410`).
- No later migration changed these functions.

## Decisions

| # | Decision | Reason |
|---|---|---|
| 1 | `provider` has a list of keys and `other`. `provider_name` has the name for `other`. The generated column `provider_key` is the identity. | One comparison serves the known and the typed providers. The case and the spaces of a name do not make a second provider. |
| 2 | A known name under `other` becomes the known provider. | "Gusto" in the list and "Gusto" in the text field are one provider. |
| 3 | `source_payroll_id` is text. A Gusto id must be a UUID. A different id has a number and 64 characters or less. The server refuses nine digits, the shape of a social security number and an employee name. | A run number is not a UUID. The books hold no data about a person. |
| 4 | A text id finds a row only when the pay periods overlap or the check date is equal. A regular payroll and a different run are two payrolls. | A provider can use a run number again. Then the id does not prove that two payrolls are one. |
| 5 | The same dates and run type under a different provider need a decision of the person: replace, or a second payroll. | A wrong provider selection must not count a payroll two times. This is an addition to the first design. |
| 6 | The CSV import finds known column names. The person selects the use of the other columns. Columns with the same use add up. The person can type dates. | A report can have many tax columns and no dates. |
| 7 | `get_last_payroll_provider` reads the provider of the last import. | The browser keeps no copy. |
| 8 | "Show all bank lines near this date" in the match dialog. | Without it, a line with an unknown name and a different amount is not in the list. |
| 9 | A match can have a part `fees`. It posts to the role `payroll_fees`, which must be a cost account. | Toast says that its payroll debit includes fees. The match must equal the full line. |
| 10 | The report and the close check look for the known payroll companies and for each provider that the restaurant used. "Homebase" counts only after an import, because the name also sells a different product. | A payment in a cost account counts two times. |

An existing restaurant selects **Set up accounts** again before its first match with a fee. The
error text says so. Existing rows, matches and entries do not change.

## Bank texts

The network policy blocked the help pages of the providers. The texts come from search excerpts of these pages.

| Provider | Text | Source | State |
|---|---|---|---|
| ADP | `ADP TAX`, `ADP TAX/401K`, `ADP WAGE PAY`, `ADP WAGE GARN`, `ADP PAY-BY-PAY` | ADP TotalSource bulletin, 2017 | Published by the provider |
| Toast Payroll | `Toast Payroll TOAST PAYR` (net pay and fees), `Toast Payroll Tax Collect` | support.toasttab.com, "Manage Debit and Withdrawal Schedules" | Published by the provider |
| Patriot Software | `Patriot Software PAYROLL`, `Patriot Software PAYROLLTAX` | patriotsoftware.com, "Bank statement descriptions" | Published by the provider |
| Paychex | `Paychex Tps` (taxes), `Paychex Eib` (invoice) | One sample bank statement | Not confirmed by the provider |
| Square Payroll | The IRS tax debit is `USATAXPYMT`. No text for the payroll debit. | squareup.com help | The app looks only for the name "Square Payroll" |
| Homebase, OnPay, Paycom, Paycor, Paylocity, QuickBooks Payroll, Rippling, SurePayroll | None found | | The app looks only for the name |

For `other`, the search uses the first 16 characters of the name. The company name of an ACH entry has 16 characters.

No provider confirmed a column name of a CSV file.

## TLA+ check

`specs/tla/ledger-payroll` has a fifth user who sends the same payroll with a wrong provider.
`OneActiveEntry` holds with the guard of decision 5. `LedgerPayroll_NoProviderMatch` breaks it.
Result: 8/8 configs matched their EXPECT. The design config has 1,911,395 distinct states.

## Limits

- The app does not read a report in PDF or Excel format. The person types the totals.
- The CSV file must have one row for each employee or check, and its net pay must agree in each row.
- The app does not remember the column selection for the next file.
- With two amount columns that are equal in each row, the import gives a warning. Nobody knows which one is the sum.
- When a person replaces the provider of a payroll, the close check no longer knows the old name.
