# Design: a setup guide for the report by brand

Package rules: `docs/accounting/packages/09-brand.md`. All names and amounts here are invented.

## Problem

An owner opened **Financial Statements > By Brand** and could not say what it does, why it exists or how to set it up.

| # | What exists | Where |
|---|---|---|
| 1 | The empty state says only "This restaurant has no brands". | `src/components/ledger-segments/SegmentStatement.tsx:174` |
| 2 | Each restaurant gets the tab, always with the name "By Brand". | `src/pages/FinancialStatements.tsx:181` |
| 3 | The settings dialog has 6 tabs with accountant words and no order. | `src/components/ledger-segments/SegmentSettingsDialog.tsx:28` |
| 4 | The app reads and writes only rows for all registers (`pos_system = ''`). No row covers a full register. | `src/hooks/useLedgerSegments.ts:187`, `supabase/migrations/20261226090000_ledger_segment_assignment.sql:418` |
| 5 | A Toast category without a name shows as JSON with a GUID, because the list shows the raw text. | `supabase/functions/_shared/toastOrderProcessor.ts:166`, `src/components/ledger-segments/SegmentSourcePanels.tsx:127` |
| 6 | A bank account cannot have a brand. A rule can test a bank account, but a rule counts only for the category that it sets. | `supabase/migrations/20261226090000_ledger_segment_assignment.sql:131` |
| 7 | "Past entries" changes only bank entries. Past register days need a different page, with a limit of 32 days for each call. | `supabase/migrations/20261226090000_ledger_segment_assignment.sql:341`, `supabase/migrations/20261226020300_sales_day_posting.sql:680` |

Number 7 is new. Without it, an owner finishes the setup and still sees all past sales as Shared.

## Who sees what

- A restaurant with no names gets 5 tabs. Below the income statement, one line of text gives the way in:
  "Do you have more than one brand, location or department? See a profit and loss for each."
- The line opens the setup dialog on its first screen. It needs only `view:financial_statements`.
  A user without `edit:chart_of_accounts` reads the explanation, and who can do the setup.
- A restaurant with one or more names gets the tab: `By brand`, `By location` or `By department`.
- While the names load, the page shows neither the tab nor the line. If the read fails, the page shows a short error with a **Try again** button.
- The active tab falls back to the income statement when the restaurant changes to one with no names.

## First screen

It answers four questions in this order: what you get, who needs it, who does not, and an example.
The example has two invented brands. Sales are $60,000 and $40,000. The rent of $10,000 divides into $6,000 and $4,000.
The dialog and the empty state of the tab use the same component.

## The guide

One dialog, one question for each step, with "Step 2 of 5" and a progress bar.

| Step | Question | What it saves |
|---|---|---|
| 1 Names | What do you want to compare? Brand, location or department, and two or more names. | `ledger_segments` |
| 2 Registers | For each register: which brand does it sell? "All of it is X" or "It sells more than one". Then the exceptions. | `ledger_segment_items` |
| 3 Bank accounts | For each bank account: is it for one brand? It shows only when the restaurant has two or more accounts. | `ledger_segment_bank_sources` |
| 4 Costs | Which suppliers and fees belong to one brand? The app suggests names. All other costs divide by sales. | `ledger_segment_bank_sources`, `categorization_rules` |
| 5 Check | The result for one month, before and after, and the count of past entries. | Nothing before the confirm |

- Each answer saves at once. It applies to new entries only, so a save changes no posted entry.
- `ledger_segment_setup` keeps the step. The owner can close the dialog and continue on a different device.
- The tab shows "The setup is not complete" with **Continue the setup** until the owner finishes.
- A co-brand with two registers makes 6 choices: the kind, two names, two registers and the confirm. Two bank accounts add 2.
- A register that is not in the books: step 2 says that the sales are not in the ledger and links to Sales Posting.
- The settings dialog stays as **All settings**. It gets plain words and the new lists. The two dialogs use the same lists.

### Words

"Shared" is the name of a report column and of the Excel file, so it stays. Each screen that uses it also says what it is:
the choice in a list is "Shared by all brands", and the report has the sentence
"Shared holds the amounts for all brands, such as rent."
No screen says "segment", "retag" or "account default".

## Data

### A full register

`ledger_segment_items.match_type` gets the value `register`. The row has `pos_system` = the register and `match_value = '*'`.
`segment_id` NULL is the answer "It sells more than one": an item with no choice is Shared by all brands.
So "answered" and "not answered" need no extra column.

Exceptions from the guide have the register in `pos_system`. The base already prefers them to a row for all registers
(`supabase/migrations/20261226090000_ledger_segment_assignment.sql:160`).

A row for all registers still counts, and it wins over the answer for the full register. The list marks it "Set for all registers".
"Same as the register" on such a row stores the brand of the register for this register only. A different register does not change.

### A bank account or a payee

New table `ledger_segment_bank_sources`:

| Column | Meaning |
|---|---|
| `connected_bank_id` or `payee` | Exactly one is set. `payee` is the result of `bank_vendor_key` (`supabase/migrations/20261226100000_ai_proposals.sql:198`). |
| `money_in_only` | Only for a bank account. The account gets the deposits of one brand, but it also pays costs for all brands. |
| `segment_id` | NULL is "Shared by all brands". For example, the landlord, paid from the account of one brand. |

Why a table and not a categorization rule: a rule also sets a category, and `resolve_segment` uses its brand only for that category.
The owner wants to say "this account is for this brand", with no category.

### The order in `resolve_segment`

1. The choice of the user.
2. A rule.
3. The source of the line:
   - for a sale: the item, then the category, then the full register;
   - for a bank line: the payee, then the bank account.
4. The setting of the ledger account.
5. Shared.

- The source wins over the ledger account. The owner says "all of this register is X", and an older setting of an account must not silently change that.
- The payee wins over the bank account, because it says more about the line.
- Query count for a sale: no change. The register row comes from the same `SELECT` as the item and the category.
- Query count for a bank line: one more `SELECT`, only when no user and no rule gave the brand.

### Lines that did not get a brand

- The Square refunds of a day have no item, and the function gives them NULL
  (`supabase/migrations/20261226020300_sales_day_posting.sql:179`). They now ask `resolve_segment` with the register.
- The difference between payments and sales asks with no register (`:366`). It now gives the register.
- The fee of a card deposit asks with no transaction (`supabase/migrations/20261226020400_card_deposit_posting.sql:323`).
  So the first post ignores the choice of the user, and the change of past entries then sets it. It now gives the transaction.
  `_post_card_deposit` holds the row lock before this read (`:439`).

### Past entries

| Function | What it does |
|---|---|
| `ledger_segment_changes(restaurant, start, end)` | Closed to clients. The bank entries that change, each `open`, `closed` or `blocked`. `retag_ledger_segments` now uses it, so the preview and the change agree. |
| `sales_day_segment_changes(restaurant, start, end)` | Closed to clients. The same for posted register days. |
| `retag_sales_days(restaurant, start, end, confirm, limit)` | The same contract as `retag_ledger_segments`: a preview by default, and a write only with `p_confirm => true`. It needs `edit:transactions`. |
| `preview_ledger_segments(restaurant, start, end)` | Reads only. For one month: the counts, and the sales and the costs of each column, now and after. It needs `view:financial_statements`. |

A register day is `open` only when the brand is the only difference: the total of each P&L account is the same as in the posted entry.
If other parts also changed, the cron job posts the day with the new brands. The function counts such a day as `blocked` and does not touch it.
A day in a closed month is `closed`. A day that a finished bank reconciliation uses is `blocked`.
This matters: a direct call of `_post_pos_sales_day` for such a day changes its status to `waiting_closed_month` or `waiting_reconciled`.

The preview shows one month, because SQL makes all totals (`docs/accounting/LEDGER_RULES.md:12`). The browser adds only counts.

### Lists

| Function | Capability |
|---|---|
| `get_segment_registers(restaurant)` | `edit:chart_of_accounts` |
| `get_segment_register_items(restaurant, register, search, limit)`. It replaces `get_segment_pos_candidates` and adds example items. | `edit:chart_of_accounts` |
| `get_segment_bank_accounts(restaurant)` | `edit:chart_of_accounts` and `view:transactions` |
| `get_segment_cost_candidates(restaurant, search, limit)` | `edit:chart_of_accounts` and `view:transactions` |

The suggestion is a brand name inside the payee name or the rule name. It counts only when exactly one brand fits.
The app never saves a suggestion without a click.

`categoryTitle` (`src/lib/salesPostingSetup.ts:114`) already gives "Items such as Pretzel" for a category with no name. The lists use it.

### Access

The two new tables have RLS like `ledger_segment_items`: a read needs `view:transactions` or `view:financial_statements`, and a write needs `edit:chart_of_accounts`.
Both get the restrictive tax preparer policies (`supabase/migrations/20261226110500_tax_preparer_limits.sql:36`). Anonymous callers have no rights.
Each link uses the pair `(id, restaurant_id)`, so a bank account or a brand of a different restaurant cannot enter.

## TLA+ check

`LedgerBrand.tla` does not change. The new settings are more inputs of `Resolve(r)`. The variable `rule` stands for each setting that a user can change at any time without a lock.
The order of the settings is not a race. The spec has the same actors, locks and writers.

`retag_sales_days` is a second caller of `_post_pos_sales_day`. It uses the protocol of `post_pos_sales_days`
(`supabase/migrations/20261226020300_sales_day_posting.sql:699`): lock all day rows in the order of the date and the register, then post.
`_post_pos_sales_day` reads the sales, the settings and the brands again after the lock. So an old plan can only cause an extra read.
The spec `specs/tla/ledger-sales-day` already has two callers of this function.

## Decided trade-offs

- **A dialog, not a page.** The owner stays on the report. The dialog fills a phone screen.
- **Save each answer at once, not one save at the end.** A stop then keeps all answers. A setting changes no posted entry, so this is safe. Step 5 is the only step that changes the books.
- **Old choices for all registers stay.** A migration cannot know which register the owner meant.
- **The word "Shared" stays in the report.** The connector, the Excel file and the franchise layouts use it.
- **Card fees do not read the register.** A posted bank entry does not store the register of each line, so a later change of past entries could not give the same brand.

## Tests

- pgTAP `89_segment_sources.test.sql`: the order, the register row, the bank account, the payee, the refunds, the past days, the preview, the access.
- Vitest: the step logic, the hooks, the first screen, the tabs, each step.
- Playwright `brand-setup.spec.ts`: the full setup, no raw code, fewer than 10 choices, and columns that add up to the income statement.
