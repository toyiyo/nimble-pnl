# Package 9: a P&L for each brand, and the franchise export

Goal: one set of books gives a P&L for each brand. The dimension is general. A
restaurant can use it for a brand, a location or a department.

Database tests: `supabase/tests/89_ledger_segments.test.sql` (T89),
`supabase/tests/89_segment_reports.test.sql` (R89) and `supabase/tests/89_segment_sources.test.sql` (S89).
The setup guide: `docs/superpowers/specs/2026-12-28-brand-setup-guide-design.md`.

## Success criteria

| # | Criterion | Proof |
|---|---|---|
| 1 | The order for the brand of a line is: user, rule, source of the line, account default, Shared. | T89 "order", S89 "register", "bank", "payee" |
| 2 | An asset, liability or equity line is always Shared. | T89 "balance sheet account" |
| 3 | The user can choose Shared. This choice also wins. | T89 "user picks Shared" |
| 4 | A change of the brand reverses the entry and posts a new one. The old entry does not change. | T89 "set" |
| 5 | A closed month refuses the change. The choice also rolls back. | T89 "closed month" |
| 6 | The retag function shows a preview. It writes only with `p_confirm => true`. A second run changes nothing. | T89 "retag" |
| 7 | A retag keeps the choice of the user. | T89 "retag", TLA+ `UserChoiceWins` |
| 8 | On each line the brands, Shared and nothing else add up to the total. | R89 "columns add up" |
| 9 | The rest of the rounding goes to the brand with the largest share. | R89 "rounding" |
| 10 | A month with zero or negative net sales keeps its amounts in Shared. No division by zero. | R89 "no sales" |
| 11 | A period of several months uses the share of each month. | R89 "two months" |
| 12 | The total column equals `get_income_statement` to the cent. | R89 "parity" (needs package 3) |
| 13 | The export has the same rows and totals as the report. | R89 "export", `tests/unit/segmentStatementExport.test.ts` |
| 14 | An account that the layout does not hold shows at the end of the export. No amount disappears. | R89 "not in the layout" |
| 17 | One bill, two split lines, one account: the ledger has two brands. A retag keeps them. | T89 "split", `supabase/tests/89_split_brand.test.sql` (needs package 1) |
| 18 | One account has a different line for each brand. The result ties to the net income in the books, for each layout and column. | R89 "brand layout", "reconciliation", "franchise export" |
| 19 | The owner can give the Shared amounts of one account to one brand. | R89 "direct" |
| 20 | The owner sets the statement section of an account. Automatic uses the account type. A user without `edit:chart_of_accounts` changes nothing. | `supabase/tests/89_account_section.test.sql`, `tests/unit/segmentAccountsPanel.test.tsx` |
| 15 | A user of a different restaurant, a staff member and an anonymous caller get no data and change nothing. | T89 and R89 "access" |
| 21 | One answer covers a full register or a full bank account. | S89 "register", "bank" |
| 22 | The change of past entries covers register days too. A day that cannot post keeps its status and its entry. | S89 "days", TLA+ `RetagNeverWaits` |
| 23 | The preview of a month writes nothing, and it counts the same entries as the change. | S89 "preview" |
| 24 | A restaurant with no names has no tab, and the income statement gives the way in. | `tests/unit/financialStatementsTabs.test.tsx`, `tests/e2e/brand-setup.spec.ts` |
| 25 | A co-brand with two registers finishes the setup with fewer than 10 choices, plus the exceptions. No raw code shows. | `tests/e2e/brand-setup.spec.ts` |
| 16 | The connector gives the brand on the income statement and on bank transactions. | `tests/unit/accountingSegmentsTool.test.ts` |

## What exists now

- `ledger_segments` and `journal_entry_lines.segment_id` exist. NULL is Shared
  (`supabase/migrations/20261225100000_ledger_kernel.sql:23`, `:37`).
- Only a user with `edit:chart_of_accounts` can write `ledger_segments` (`:127` in the same file).
- `replace_journal_entry` compares the segment of each line. A new brand is a
  change, so it reverses and posts again (`:438`, `:471` in the same file).
- `post_journal_entry` refuses an inactive account (`:312` in the same file).
- `find_matching_rules_for_bank_transaction` returns the first rule that matches
  (`supabase/migrations/20260703090000_categorization_background_and_supplier_assign.sql:30`, `:100`).
- `find_matching_rules_for_pos_sale` does the same for a sale
  (`supabase/migrations/20251121143327_update_apply_rules_for_splits.sql:67`, `:115`).
- `src/pages/FinancialStatements.tsx:181` holds the statement tabs.
- The app already uses `xlsx` to read a file (`src/components/BankCSVUpload.tsx:4`).

## Design

### Where a brand comes from

| Level | Source |
|---|---|
| User | `ledger_segment_choices`: one row for each bank transaction and account. `account_id` NULL means all accounts of the transaction. `segment_id` NULL means Shared. |
| Rule | `categorization_rules.segment_id`. NULL means that the rule has no brand. |
| Register item | `ledger_segment_items`: an item name or a register category. An item wins over a category. For the same item or category, a row for one register wins over a row for all registers. |
| Full register | `ledger_segment_items` with `match_type` `register`. NULL means that the register sells more than one brand, so the next level counts. |
| Payee, bank account | `ledger_segment_bank_sources`. The payee wins over the bank account. `money_in_only` keeps the costs of the account Shared. |
| Account default | `chart_of_accounts.default_segment_id`. |

`resolve_segment(p_restaurant_id, p_account_id, p_transaction_id, p_rule_id,
p_pos_system, p_item_name, p_pos_category)` applies the order. The posting functions
of packages 1, 2 and 10 call it. With no `p_rule_id` it finds the rule itself. A
bank rule counts only if its category, or a split category, is the account of the
line. The retag always finds the first rule again, with the rules of today. It does not
use the `p_rule_id` of the first post.

An inactive brand still counts. A retired brand keeps its history. The app only
hides it from the lists for a new choice.

### Tables, keys and access

- Each segment link uses the pair `(segment_id, restaurant_id)`. A brand of a
  different restaurant cannot enter. A brand with links cannot be deleted. The owner
  makes it inactive.
- `ledger_segment_choices` is `UNIQUE NULLS NOT DISTINCT (transaction_id, account_id)`.
  A row for one account wins over the row with `account_id` NULL. Only
  `set_transaction_segment` writes this table.
- `ledger_segment_items`, `ledger_segment_bank_sources`, `ledger_segment_setup` and `ledger_export_layouts` have RLS. A read needs
  `view:transactions` or `view:financial_statements`. A write needs `edit:chart_of_accounts`.

| Function | Capability |
|---|---|
| `set_transaction_segment`, `retag_ledger_segments`, `retag_sales_days` | `edit:transactions` |
| `get_transaction_segments` | `view:transactions` |
| `get_segment_registers`, `get_segment_register_items`, `get_segment_bank_accounts`, `get_segment_cost_candidates` | `edit:chart_of_accounts` |
| `get_income_statement_by_segment`, `get_segment_export`, `preview_ledger_segments` | `view:financial_statements` |
| `resolve_segment`, `ledger_repost_segments`, `ledger_segment_changes`, `sales_day_segment_changes` | closed to clients |

### Decided trade-offs

- A register rule with an amount range does not count, because the caller sends no
  amount. The caller can send `p_rule_id`.
- The retag skips these entries and counts them: an entry in a closed month
  (`closed`), and an entry that the kernel refuses or that has an old
  `reclassification` entry, or that does not agree with its split rows (`blocked`).
  The batch limit counts only entries that change. The app calls the retag one month at a time.
- `categorization_rules` keeps its own write policy (owner and manager). An accountant
  gets an error on the Rules tab. Package 10 owns the rules.
- `bank_transaction_splits.segment_id` is an explicit brand of one split line. It wins
  over all other sources. One bill can hold two brands on one account. NULL means that
  the order below decides, so a split line cannot name Shared explicitly.
- A choice for an account, or for the full transaction, replaces the brands of its split lines.
  A clear deletes the choice and keeps the brands of the split lines.
- The share of a brand counts only sales that have that brand in the ledger. Sales that
  `shared_segment_id` gives to a brand are not in the base.
- A rule change applies to new entries. The owner runs the retag for old entries.
- `retag_ledger_segments` covers `bank_transaction` entries. `retag_sales_days` covers register days.
  Package 2 also posts a sales day again from its own source, with the new brand.

### Writers

`set_transaction_segment(p_transaction_id, p_account_id, p_segment_id, p_clear)`
stores the choice and posts the entry again. `retag_ledger_segments(p_restaurant_id,
p_start, p_end, p_confirm, p_limit)` does the same for a batch. Both use one private
function, `ledger_repost_segments`. It reads the brands after the row lock.

The retag locks all bank rows of the batch first, in `id` order. Only then does it
call the kernel. A row lock after the period lock can deadlock with a close.

The new entry keeps the source of the entry that it replaces. An old entry with the
source `rule` or `ai` can hold an account that needs a person. Package 10 refuses that
(`LG008`), so the new entry gets the source `system`. No account changes.

The amounts of each account do not change. The functions skip the balance refresh.

### Report

`get_income_statement_by_segment(p_restaurant_id, p_start, p_end)` returns one row
for each line and column. The columns are each brand, `shared` and `total`.

- `direct_amount` is the amount before the division.
- `shared_amount` is the part of the Shared lines. It is negative in the `shared` column.
- `amount` is `direct_amount + shared_amount` on each `account` and `total` row.
- `line_type` is `account`, `total` or `share`. A `share` row has the key
  `share:YYYY-MM`. Its `amount` is a fraction, and its `direct_amount` is the net sales.
- The `shared` column of a `share` row is 1 when the month is not divided.

The share uses the net sales of the whole calendar month. A report for a part of a
month uses the same share as the full month. Shared sales are not in the base. A
brand with negative net sales has a share of zero.

One SQL statement makes all rows, in one snapshot. The page does not ask for the
shares in a second request.

`chart_of_accounts.shared_segment_id` gives all Shared amounts of one account to one
brand in the report. NULL divides them by net sales. The ledger does not change. This
also covers lines that no rule can reach, for example payroll and depreciation.

The section and the sign of each account come from
`get_income_statement_accounts` of package 3. This package has no copy of them.

### Export

`ledger_export_layouts` holds the layouts of the owner. A layout is a JSON document:

```json
{"version": 1, "rows": [
  {"type": "heading",  "label": "Sales"},
  {"type": "section",  "section": "sales"},
  {"type": "accounts", "label": "Food", "code": "10", "account_ids": ["..."]},
  {"type": "total",    "label": "Net sales", "line_key": "net_sales"},
  {"type": "shares",   "label": "Share of net sales"},
  {"type": "blank"}
]}
```

`get_segment_export(p_restaurant_id, p_start, p_end, p_layout_id)` fills the layout
in SQL, because no caller adds up lines (LEDGER_RULES.md, rule 8). With no layout it
uses `ledger_default_export_layout()`: the same rows as the page. An account with
an amount that no row and no section total holds goes to the end, in rows of the type
`not_in_layout`.

A franchise can use a different chart of lines for each brand. A layout with a
`segment_id` holds the chart of one brand, so one account can go to a different line
for each brand. The key `not_captured` lists the accounts that the franchise file has
no line for. Two more row types exist: `subtotal` adds the account rows since the last
title or subtotal, and `result` adds the effect of all accounts in the layout.

Each stored layout ends with a reconciliation: the net income in the books, one row for
each account that the layout leaves out, and the result. `get_franchise_export` returns
all brand layouts and one summary for the restaurant, in one snapshot. The Excel file
has one sheet for each brand and one sheet with the summary.

A total in a layout does not hold an account that the layout leaves out: an account in
`not_captured`, or an account with no row when its section has other rows. The section
total is then equal to its rows. The reconciliation starts from the net income in the books.

The owner edits a layout in the app. The owner can also load a layout file (JSON)
or a spreadsheet. The browser reads the labels of the spreadsheet and proposes a
line for each label. The spreadsheet does not go to the repository or to the server.

### Screens

- A tab `By brand`, `By location` or `By department` on the Financial Statements page. A restaurant with no names has no tab.
  One line below its income statement opens the setup guide. A labelled switch shows the amounts
  before or after the division. The percentages show below the column titles. The
  table scrolls horizontally, and its first column stays in view. The tab has the export button.
- The setup guide: names, registers, bank accounts, suppliers, and the check of the past entries. Each answer saves at once.
- All settings: a dialog with the lists of the guide, and Ledger accounts, Rules, Past entries, Excel layout.
  Only a user with `edit:chart_of_accounts` sees it. The lists have a search field and a limit.
- A brand field in the detail sheet of a bank transaction, one for each account. It
  shows after the categorization and saves at once, separately from the category. It
  offers `Automatic`, `Shared` and each brand. An error shows next to the field. A
  user without `edit:transactions` sees the brand but cannot change it.

## TLA+ check

Spec: `specs/tla/ledger-brand/LedgerBrand.tla`. It has a user, two posts of
package 1, the retag, a rule change, a close and a report.

- `UserChoiceWins`: no later post replaces the brand that the user chose.
- `ReportAddsUp`: the columns add up to the total.
- No deadlock.

```text
OK    LedgerBrand: pass (expected pass; 16463 distinct states found)
OK    LedgerBrand_EarlyResolve: violation (expected violation)   Invariant UserChoiceWins is violated.
OK    LedgerBrand_LockPerEntry: violation (expected violation)   Deadlock reached.
OK    LedgerBrand_TwoSnapshots: violation (expected violation)   Invariant ReportAddsUp is violated.
---- 4/4 configs matched their EXPECT
```

The settings of a register, a bank account and a payee are more inputs of `Resolve(r)`. The variable `rule` stands for each of them.
So this spec does not change. `retag_sales_days` has its own spec, `specs/tla/ledger-brand/SalesDayRetag.tla`.

Two rules for the code follow from it:

1. Call `resolve_segment` after the row lock on the bank transaction. Packages 1 and 10 must obey this.
2. Lock all bank rows of a batch before the first kernel call.

## Red state

`dev-tools/accounting-db.sh test '89_*'`, before the build:

```text
FAIL 89_ledger_segments.test.sql
 not ok 1 - resolve_segment exists
 not ok 2 - set_transaction_segment exists
 not ok 3 - retag_ledger_segments exists
ERROR:  function resolve_segment(uuid, uuid, p_pos_system => unknown, p_item_name => unknown) does not exist
FAIL 89_segment_reports.test.sql
 not ok 1 - get_income_statement_by_segment exists
 not ok 2 - get_segment_export exists
 not ok 3 - package 3 gives the section and the sign of each account
ERROR:  function get_income_statement_by_segment(uuid, date, date) does not exist
0 of 2 files pass
```

`npx vitest run` on the two new unit files: `Test Files  2 failed (2)`, because the
modules do not exist.

## Green state

With packages 1 (`ef2fe25`) and 3 (`7a504d3`) merged, all migrations apply to an empty
database. `dev-tools/accounting-db.sh test`: `284 of 284 files pass`. The parity test
uses the real functions of package 3. The split test uses the real function of package 1.

Size check with 20,000 bank entries, 150 accounts and 6 brands: the report takes 0.2
seconds for one year. The retag preview takes 1.1 seconds for one month, and a batch of
200 changes takes 3 seconds.

Known limits, accepted:

- Shared amounts round in each report. For one brand, two half months can differ from the
  month by one or two cents. The page and the Excel file say this.
- The section control needs `edit:chart_of_accounts`. The owner and the accountant have it. The manager role does not.
- A split line cannot name Shared explicitly.
- Two split lines with the same account and amount can exchange their descriptions in the
  ledger. The amounts of each brand are correct.
- A layout for an inactive brand with no activity shows only its titles.
