# Design: a setup guide for the report by brand

Package rules: `docs/accounting/packages/09-brand.md`. All names and amounts here are invented.

## Problem

An owner opened **Financial Statements > By Brand** and could not say what it does, why it exists or how to set it up.

| # | What exists | Where |
|---|---|---|
| 1 | The empty state says "This restaurant has no brands" and who can add them. It does not say what the report gives. | `src/components/ledger-segments/SegmentStatement.tsx:174` |
| 2 | Each restaurant gets the tab, always with the name "By Brand". | `src/pages/FinancialStatements.tsx:161` |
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
- One setup dialog mounts in `FinancialStatements.tsx`, outside the tabs. The first saved name hides the line and adds the tab, and the dialog stays open.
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
| 2 Registers | For each register: which brand uses it? "Only X" or "More than one brand". Then the exceptions. | `ledger_segment_items` |
| 3 Bank accounts | For each bank account: is it for one brand? It shows only when the restaurant has two or more accounts. | `ledger_segment_bank_sources` |
| 4 Costs | Which suppliers and fees belong to one brand? The app suggests names. All other costs divide by sales. | `ledger_segment_bank_sources`, `categorization_rules` |
| 5 Check | The result for one month, before and after, and the count of past entries. | Nothing before the confirm |

- Each answer saves at once. It applies to new entries only, so a save changes no posted entry.
- `ledger_segment_setup` keeps the step. The owner can close the dialog and continue on a different device.
- The tab shows "The setup is not complete" with **Continue the setup** until the owner finishes.
  A restaurant that has names but no saved step gets a different text: "A guide helps you to check the setup." Both have a **Hide** button.
  Only a user with `edit:chart_of_accounts` sees them.
- Step 3 does not count when the restaurant has fewer than two bank accounts. Then the guide says "Step 2 of 4".
- Each step change puts the focus on the title of the step. A closed dialog gives the focus back to the control that opened it, or to the active tab.
- Each list has a loading, an error and an empty state, and says "Saved" after an answer.
- On a phone the dialog fills the screen, and the buttons stay in view.
- A co-brand with two registers makes 6 choices: the kind, two names, two registers and the confirm. Two bank accounts add 2.
- A register that is not in the books: step 2 says that the sales are not in the ledger and links to Sales Posting.
- The settings dialog stays as **All settings**. It gets plain words and the new lists. The two dialogs use the same lists.

### Words

"Shared" is the name of a report column and of the Excel file, so it stays. Each screen that uses it also says what it is:
the choice in a list is "Shared by all brands", and the report has the sentence
"Shared holds the amounts for all brands, such as rent."
No screen says "segment", "retag" or "account default".

### A month that is not divided

The old text was "Not divided, because net sales are not positive". An owner read it as an error. There are two causes, and the page separates them (`undividedCauses`).

| Cause | What the page shows |
|---|---|
| The month has sales, but no sale has a brand | A note with no warning color: when the names started, that the total is correct, and a button to the next action. For a month from before the names, the button opens the check of the past entries. For a later month, or with no answer for a register, it opens the registers. |
| The sales of the brands are zero or less | A warning with the plain reason |

- The day comes from the first `ledger_segments.created_at`, in the time zone of the restaurant.
- The page and the Excel file show the name of the month.
- Known limit: a sales account can give all its shared sales to one brand (`shared_segment_id`). Then the column shows the sales, and the note still says that they have no brand.
- The check step says from which day the names count.
- The check step warns when bank entries get a new brand and the period starts before Sales Posting. Bank deposits can stand for sales there, and a deposit follows its bank account.

## Data

### A full register

`ledger_segment_items.match_type` gets the value `register`. The row has `pos_system` = the register and `match_value = '*'`.
`segment_id` NULL is the answer "More than one brand". It gives no brand, so an item with no choice uses the setting of the ledger account, as before.
With no such setting the item is Shared. So "answered" and "not answered" need no extra column.

Exceptions from the guide have the register in `pos_system`. For the same item, or for the same category, the base already prefers them to a row for all registers.
An item row for all registers still wins over a category row for one register (`supabase/migrations/20261226090000_ledger_segment_assignment.sql:165`).

A row for all registers still counts, and it wins over the answer for the full register. The list marks it "Set for all registers".
"Same as the register" on such a row stores the brand of the register for this register only. A different register does not change. This is a copy, so a later answer for the full register does not change it. The row then shows as an exception.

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
| `preview_ledger_segments(restaurant, start, end)` | Reads only. For one month: the counts, and the sales and the costs of each column, now and after. It needs `view:financial_statements` and `edit:chart_of_accounts`. |

A register day is `open` only when the brand is the only difference. The function compares all lines by kind and account.
If something else also changed, the day is `blocked`. Sales Posting posts such a day from its queue, or **Post now** posts it. Both use the new brands.
A day in a closed month is `closed`. These days are also `blocked`: a finished bank reconciliation uses the entry, a second register waits for a choice,
a difference is above the limit, or a person must accept added sales.

`_post_pos_sales_day` changes the status of a day that it cannot post, for example to `waiting_closed_month`
(`supabase/migrations/20261226020300_sales_day_posting.sql:512`). The month can close after the list. So each day has its own block.
If the day does not post, the block rolls back, and the day keeps its status, its entry and its queue rows.

The API stops after 8 seconds. `retag_sales_days` takes a maximum of 32 days and stops after 4 seconds. The app calls it for one week at a time, and again while `remaining` is more than 0.
With 62 register days of 500 sales and 500 item and category pairs, the preview took 8.9 seconds.
`sales_role_account` ran for each item. `pos_sales_day_facts` now reads it one time for each category. The result is the same.

The preview shows one month, because SQL makes all totals (`docs/accounting/LEDGER_RULES.md:12`). The browser adds only counts.

### Lists

| Function | Capability |
|---|---|
| `get_segment_registers(restaurant)` | `edit:chart_of_accounts` |
| `get_segment_register_items(restaurant, register, search, limit)`. It takes over from `get_segment_pos_candidates` and adds example items. The old function stays for one release, because an open browser calls it. | `edit:chart_of_accounts` |
| `get_segment_bank_accounts(restaurant)` | `edit:chart_of_accounts` and `view:transactions` |
| `get_segment_cost_candidates(restaurant, search, limit)` | `edit:chart_of_accounts` and `view:transactions` |

The suggestion is a brand name inside the payee name or the rule name. It counts only when exactly one brand fits.
The app never saves a suggestion without a click.
Only an owner or a manager can change a rule (the policy of `categorization_rules`). An accountant sees a rule with a brand, but cannot change it, and gets suggestions only for payees.

`categoryTitle` (`src/lib/salesPostingSetup.ts:114`) already gives "Items such as Pretzel" for a category with no name. The lists use it.

### Access

The two new tables have RLS. A payee comes from the bank lines, so `ledger_segment_bank_sources` needs `view:transactions` for a read, and also `edit:chart_of_accounts` for a write.
`ledger_segment_setup` needs `view:financial_statements` for a read and `edit:chart_of_accounts` for a write.
The tax preparer cannot read or write them, and cannot call the preview (`supabase/migrations/20261226110500_tax_preparer_limits.sql:36`). Anonymous callers have no rights.
Each link uses the pair `(id, restaurant_id)`, so a bank account or a brand of a different restaurant cannot enter.

## TLA+ check

`LedgerBrand.tla` does not change. The new settings are more inputs of `Resolve(r)`. The variable `rule` stands for each setting that a user can change at any time without a lock.
The order of the settings is not a race. The spec has the same actors, locks and writers.

`retag_sales_days` is a new writer. It starts with no queue row, so `specs/tla/ledger-sales-day` does not cover it. The new model is `specs/tla/ledger-brand/SalesDayRetag.tla`.

- `RetagNeverWaits`: a brand change never makes a posted day wait for a person.
- `NoLostSale`: the books never miss a sale that nothing posts later.
- `SalesDayRetag_NoRollback`: without the rollback, `RetagNeverWaits` breaks.
- `SalesDayRetag_OldRead`: with the sales of the list, `NoLostSale` breaks.
- `SalesDayRetag_AnyChange`: without the check of the account totals, `RetagKeepsSales` breaks. A sync can add a sale between the list and the lock. The function then rolls back that day, and Sales Posting posts the sale.

```text
OK    SalesDayRetag: pass (expected pass; 92 distinct states found)
OK    SalesDayRetag_NoRollback: violation (expected violation; 73 distinct states found)
OK    SalesDayRetag_OldRead: violation (expected violation; 87 distinct states found)
```

## Decided trade-offs

- **A dialog, not a page.** The owner stays on the report. The dialog fills a phone screen.
- **Save each answer at once, not one save at the end.** A stop then keeps all answers. A setting changes no posted entry, so this is safe. Step 5 is the only step that changes the books.
- **Old choices for all registers stay.** A migration cannot know which register the owner meant.
- **The word "Shared" stays in the report.** The report function returns this column name (`supabase/migrations/20261226091000_income_statement_by_segment.sql:106`), and the Excel file has it in a text (`src/lib/accounting/segmentWorkbook.ts:70`).
- **Card fees do not read the register.** A posted bank entry does not store the register of each line, so a later change of past entries could not give the same brand.

- **A day with half cents can stay blocked.** The daily entry rounds each brand. Two items of $5.005 are $10.01 together, but $5.01 + $5.01 with two brands.
  The total then differs by a cent, so the function does not change the day. A register row almost always has whole cents.
- **The assistant button hides behind a dialog on a phone.** It covered the main button of the guide, and a modal dialog already takes its clicks. This changes `AiChatBubble.tsx` for each dialog.

## Tests

- pgTAP `89_segment_sources.test.sql`: the order, the register row, the bank account, the payee, the refunds, the past days, the preview, the access.
- Vitest: the step logic, the hooks, the first screen, the tabs, each step.
- Playwright `brand-setup.spec.ts`: the full setup, no raw code, fewer than 10 choices, and columns that add up to the income statement.
