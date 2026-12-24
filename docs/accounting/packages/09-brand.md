# Package 9: a P&L for each brand, and the franchise export

Goal: one set of books gives a P&L for each brand. The dimension is general. A
restaurant can use it for a brand, a location or a department.

Database tests: `supabase/tests/89_ledger_segments.test.sql` (T89) and
`supabase/tests/89_segment_reports.test.sql` (R89).

## Success criteria

| # | Criterion | Proof |
|---|---|---|
| 1 | The order for the brand of a line is: user, rule, register item, account default, Shared. | T89 "order" |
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
| 15 | A user of a different restaurant, a staff member and an anonymous caller get no data and change nothing. | T89 and R89 "access" |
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
| Register item | `ledger_segment_items`: an item name or a register category. An item wins over a category. A row for one register wins over a row for all registers. |
| Account default | `chart_of_accounts.default_segment_id`. |

`resolve_segment(p_restaurant_id, p_account_id, p_transaction_id, p_rule_id,
p_pos_system, p_item_name, p_pos_category)` applies the order. The posting functions
of packages 1, 2 and 10 call it. With no `p_rule_id` it finds the rule itself. A
bank rule counts only if its category, or a split category, is the account of the
line. A repeated call then gives the same brand.

An inactive brand still counts. A retired brand keeps its history. The app only
hides it from the lists for a new choice.

### Decided trade-offs

- One bank transaction has one brand for each account. Two split lines on one
  account cannot have two brands. The owner can keep the line Shared.
- A rule change applies to new entries. The owner runs the retag for old entries.
- The retag covers `bank_transaction` entries. Package 2 posts a sales day again
  from its own source, with the new brand.

### Writers

`set_transaction_segment(p_transaction_id, p_account_id, p_segment_id, p_clear)`
stores the choice and posts the entry again. `retag_ledger_segments(p_restaurant_id,
p_start, p_end, p_confirm, p_limit)` does the same for a batch. Both use one private
function, `ledger_repost_segments`. It reads the brands after the row lock.

The retag locks all bank rows of the batch first, in `id` order. Only then does it
call the kernel. A row lock after the period lock can deadlock with a close.

The amounts of each account do not change. The functions skip the balance refresh.

### Report

`get_income_statement_by_segment(p_restaurant_id, p_start, p_end)` returns one row
for each line and column. The columns are each brand, `shared` and `total`.

- `direct_amount` is the amount before the division.
- `shared_amount` is the part of the Shared lines. It is negative in the `shared` column.
- `amount` is always `direct_amount + shared_amount`.
- `line_type` is `account`, `total` or `share`. A `share` row has the key
  `share:YYYY-MM`. Its `amount` is a fraction, and its `direct_amount` is the net sales.
- The `shared` column of a `share` row is 1 when the month is not divided.

The share uses the net sales of the whole calendar month. A report for a part of a
month uses the same share as the full month. Shared sales are not in the base. A
brand with negative net sales has a share of zero.

One SQL statement makes all rows, in one snapshot. The page does not ask for the
shares in a second request.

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
an amount that no row holds goes to the end, in rows of the type `not_in_layout`.

The owner edits a layout in the app. The owner can also load a layout file (JSON)
or a spreadsheet. The browser reads the labels of the spreadsheet and proposes a
line for each label. The spreadsheet does not go to the repository or to the server.

### Screens

- A tab `By brand` on the Financial Statements page. A switch shows the amounts
  before or after the division. The percentages show below the column titles.
- A dialog with tabs: Brands, Register items, Accounts, Rules, Past entries, Export layout.
- A brand field in the detail sheet of a bank transaction.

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

Two rules for the code follow from it:

1. Call `resolve_segment` after the row lock on the bank transaction. Packages 1 and 10 must obey this.
2. Lock all bank rows of a batch before the first kernel call.
