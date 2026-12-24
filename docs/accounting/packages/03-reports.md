# Package 3: every report reads the ledger

Goal: the page, the connector and the exports show the same numbers. All numbers
come from the ledger.

## Problems in the code before this package

| Problem | Evidence |
|---|---|
| The page reads raw ledger lines. PostgREST stops at 1,000 rows. | `IncomeStatement.tsx:208`, `BalanceSheet.tsx:75` |
| `toISOString()` moves a Central time month end to the next day. | `IncomeStatement.tsx:219`, `IncomeStatement.tsx:220` |
| Register sales replace the ledger sales. | `IncomeStatement.tsx:428` |
| The page adds a row for COGS from tracking, and a payroll estimate. | `IncomeStatement.tsx:156`, `IncomeStatement.tsx:368` |
| The page adds uncategorized bank lines to the costs. | `IncomeStatement.tsx:543` |
| The balance sheet adds inventory and payroll estimates, and hides signs. | `BalanceSheet.tsx:148`, `BalanceSheet.tsx:199`, `BalanceSheet.tsx:434` |
| Inactive accounts with a balance do not show. | `IncomeStatement.tsx:202` |
| All cash movement shows as operating. | `src/hooks/useCashFlowStatement.tsx` |
| The connector reads `account_balances`. That table does not exist. | `supabase/functions/ai-execute-tool/index.ts:1228` |
| The connector calculates sales, COGS and equity on its own. | `supabase/functions/ai-execute-tool/index.ts:1071`, `:1119`, `:1182` |

## Success criteria

The SQL tests are in `supabase/tests/83_ledger_reports.test.sql`.

| # | Criterion | Proof |
|---|---|---|
| 1 | A month with more than 1,000 lines gives the full total. | pgTAP: "a month with more than 1,000 lines gives the full total" |
| 2 | A split transaction counts once. | pgTAP: "a split transaction counts once" |
| 3 | A transaction on the last evening of the month stays in that month. | pgTAP: "the last evening of the month stays in that month" |
| 4 | Assets equal liabilities plus equity for a ledger with a loss. | pgTAP: "assets equal liabilities plus equity with a loss" |
| 5 | The page and the connector return the same number for each line. | Vitest: `tests/unit/ledgerReportsParity.test.tsx` |
| 6 | The income statement has the sections and totals of the contract, and prime cost. | pgTAP: "the totals are in the contract order" and the amount tests |
| 7 | Retained earnings and this year's net income are separate lines. | pgTAP: the three year-end tests |
| 8 | The cash flow total equals the change in the cash accounts. | pgTAP: "the total equals the change in the cash accounts" |
| 9 | A zero account is hidden. An inactive account with a balance shows. | pgTAP: two tests |
| 10 | The uncategorized notice leaves out split and excluded lines. | pgTAP: "the notice leaves out split, excluded, transfer and void lines" |
| 11 | The page sends local calendar dates. | Vitest: `tests/unit/ledgerReportDates.test.ts` |
| 12 | Each account number opens its general ledger lines. | Vitest: `tests/unit/financialStatementsPage.test.tsx` |
| 13 | An export has each ledger line once, also during a post. | TLC `ExportComplete`; Vitest: `tests/unit/fetchGeneralLedger.test.ts` |
| 14 | The operations view has the label "Estimates, not the books". | Vitest: `tests/unit/financialStatementsPage.test.tsx` |
| 15 | A user of a different restaurant, a staff member and an anonymous caller read nothing. | pgTAP: access tests |

## Design

### One snapshot

`get_financial_statements(p_restaurant_id, p_start, p_end)` returns `jsonb`. It calls the
contract functions and holds all statements, the trial balance totals, the
uncategorized notice and three checks. The page and the connector both call it.

The function is `STABLE`. All queries of a `STABLE` function use the snapshot of
the calling statement. Thus a post cannot come between two statements.

### Section placement

1. `chart_of_accounts.report_section` is the owner override. It is nullable.
2. If it is NULL, `account_type` and `account_subtype` decide.

| Accounts | Income statement section |
|---|---|
| revenue | `sales` |
| cogs | `cogs` |
| expense with subtype `labor`, `payroll` | `labor` |
| expense with subtype `rent`, `insurance`, `depreciation` | `non_controllable` |
| expense with subtype `tax_expense` | `other` |
| other expense | `controllable` |

| Accounts | Cash flow section |
|---|---|
| fixed assets, accumulated depreciation | `investing` |
| loans, long-term liabilities, equity | `financing` |
| all others | `operating` |

Royalties, amortization and interest have no subtype. `suggest_report_section`
reads the account name **one time**: in the migration for old accounts, and in an
insert trigger for new accounts. The reports do not read names.

### Signs

- A `sales` line is credit less debit. A cost line is debit less credit.
- The `other` section is a cost section. Interest income is negative there.
  `net_income = operating_income - total_other`.
- In the cash flow, a positive number is cash in.

### Cash flow

A cash account is an asset with subtype `cash` or `bank`, account `1000`, or an
asset that `connected_banks.ledger_account_id` links. The function reads each entry
that has a cash line. The other lines of that entry show where the cash went.
Depreciation and a card purchase have no cash line, so they do not show.

`net_change` is the sum of the three sections. `closing_cash` and `opening_cash`
come from the cash accounts. `checks.cash_difference` compares the two. It is zero
when each entry balances.

### General ledger

- The balance of a sales or cost account starts at zero on `p_start`. The last
  balance equals the statement line.
- The balance of other accounts includes the lines before `p_start`.
- `p_limit` has a maximum of 1,000, because PostgREST stops there.
- An export starts again if `total_count` changes between two pages. The ledger only
  gets more rows, so the same count means the same rows.

### Fiscal year

`restaurants` has no fiscal year setting. `ledger_fiscal_year_start` returns
January 1. It is the only place to change if a setting comes later.

## TLA+ check

Spec: `specs/tla/ledger-reports/LedgerReports.tla`.
Invariants: `SheetBalances`, `PageAgrees`, `ExportComplete`.

```text
OK    LedgerReports: pass (expected pass; 281 distinct states found)
OK    LedgerReports_NoCountCheck: violation (expected violation)
OK    LedgerReports_SeparateCalls: violation (expected violation)
OK    LedgerReports_VolatileFunction: violation (expected violation)
---- 4/4 configs matched their EXPECT
```

## Red output

```text
FAIL 83_ledger_reports.test.sql
ERROR:  function get_income_statement(unknown, date, date) does not exist
0 of 1 files pass
```

Page and connector tests, before the build:

```text
FAIL 83_ledger_reports.test.sql
ERROR:  function get_ledger_expense_health(unknown, unknown, unknown, text[]) does not exist
FAIL  tests/unit/ledgerReportDates.test.ts    Failed to resolve import "@/lib/reportDates"
FAIL  tests/unit/ledgerReportsParity.test.tsx Failed to resolve import ".../_shared/accounting/ledgerReports"
 Test Files  4 failed (4)
```
