# Sales Posting: a page that an owner can understand

Status: design. Repository: public, so all data here is invented.

## Problem

An owner opened `/banking/sales-posting` and did not know what it does. The facts in the code:

1. The page has one line of explanation, "Put each day of register sales in your books."
   (`src/pages/SalesPosting.tsx:147`). It does not say what changes for the owner.
2. The default start date is the first day of the current month (`src/pages/SalesPosting.tsx:117`).
   Nothing reads the deposits before the start: `get_deposits_categorized_as_sales` joins
   `sales_posting_settings` (`supabase/migrations/20261226020400_card_deposit_posting.sql:705`), which has no row then.
3. The start date cannot move past a posted day
   (`supabase/migrations/20261226020300_sales_day_posting.sql:818-821`). The form does not say so.
4. `get_sales_posting_sources` reads sales from the start date only
   (`supabase/migrations/20261226020300_sales_day_posting.sql:901`). `SourcesPanel` returns nothing for
   fewer than two registers (`src/components/sales-posting/SourcesPanel.tsx:16`).
5. A register category shows its raw value (`src/components/sales-posting/AccountsTab.tsx:56`). Toast sends an object
   with no name (`supabase/functions/_shared/toastOrderProcessor.ts:166`). Focus sends a number
   (`supabase/migrations/20261227010000_focus_late_checks.sql:148`).
6. A payment name with no kind has no mark (`src/components/sales-posting/AccountsTab.tsx:90-132`).

## Facts that shape the design

- A category with no account of its own already goes to the main sales account: `get_ledger_account` uses the empty
  qualifier as the default (`supabase/migrations/20261225100000_ledger_kernel.sql:230-236`).
- `save_sales_posting_account` with a NULL account deletes the choice
  (`supabase/migrations/20261226020300_sales_day_posting.sql:921-925`).
- `save_sales_posting_source` needs a settings row
  (`supabase/migrations/20261226020300_sales_day_posting.sql:868-871`), so an owner cannot choose a register before the start.
- The `fee` qualifier has no default (`supabase/migrations/20261226020300_sales_day_posting.sql:71-88`). A register with
  delivery fees needs that account.
- A day waits for a register choice only when a different register, which is not off, has sales on the same day
  (`supabase/migrations/20261226020300_sales_day_posting.sql:488-492`).
- A kind of NULL means that the owner must choose (`supabase/migrations/20261226020300_sales_day_posting.sql:8`).

## Approaches

| Approach | For | Against |
|---|---|---|
| A. Text only | Small | The double count, the hidden registers and the raw JSON stay |
| **B. Guided setup on the same page, and one status line (selected)** | Fixes all five problems. The tabs stay | One migration |
| C. A wizard in a dialog | Strong guidance | Hides the page behind steps, and is weak on a phone |

## Design

### Before the start

1. **What this page does.** Two short lists, "Without Sales Posting" and "With Sales Posting".
2. **One example day**, with invented numbers from one constant. Sales 1,000.00, sales tax 80.00, tips 120.00.
   The guests pay 1,200.00 by card. The card company keeps 36.00 and sends 1,164.00.
   Without: the books show sales of 1,164.00. With: sales 1,000.00, tax owed 80.00, tips owed 120.00, card fees 36.00.
3. **Four setup steps** in an accordion (Radix, so the keyboard works): start date, accounts, payment names, registers.
   Each header has a "Done" or "Not done" text with an icon. A step does not close on its own, so the focus stays.
   Step 1 is open first when this month has deposits in a sales account, or when their count fails.
   If not, the first other step that is not done is open.
4. **Start.** The button opens one confirm dialog. The dialog gives:
   - The date. It does not change while the dialog is open.
   - The deposits that can count two times, and the steps that are not done.
   - This text: "After a day posts, you cannot move the start date to a later day."

   A step that is not done does not stop the start. Its days wait, as they do now.
   After the start, the status line takes the focus.

| Step | Done when |
|---|---|
| Start date | The date is valid, and no deposit from that date is in a sales account |
| Accounts | Each required account is ready, and each account with a choice is ready. `is_required` and `is_ready` come from the rules of the poster |
| Payment names | No payment name has a NULL kind, and at least one name exists |
| Registers | No register without a choice shares a day with a different register that is not off |

With no register sales, the payment names and the registers are "Not done", with a text that says when the choice appears.

**Start date.** The default is the first day of the current month. If a deposit of this month is in a sales account, the
default is the first day of the next month. For a date that the owner types, the page counts the deposits from that date.
It shows the count, the total, a button for the suggested date, and a link that opens the Banks page in a new tab.
The text is "can count two times", because a deposit of the first days can pay for older sales.

The count reads again when the owner returns. The date input has a delay of 400 ms. While the count loads, or after it
fails, the start is off, with the reason and a "Try again" button. This is also true in the open dialog. A date that the owner typed never changes on its own.
Each step header shows its value, so the date shows also when the step is closed.

**Register choice.** The page keeps the choice in React state until the start. `start_sales_posting` saves the settings
and the choices in one transaction. The confirm dialog stays open while the save runs, and shows the error of a save that fails.

The start needs `edit:chart_of_accounts` and `edit:transactions`. A different person reads the page and cannot change it.
A person without `view:chart_of_accounts` sees the explanation, but not the steps.

### After the start

One status line above the tabs. The first row that is true wins:

1. "The status could not load. Refresh the page.", when a read fails. It never says "All good" without the data.
2. "The page checks your days and deposits.", while a read runs.
3. "3 days and 2 deposits need you.", with a button to each tab. The reads stop at 30 days and 90 deposits, so the line
   says "30 or more" and "90 or more".
4. "Sales posting starts on Jan 1, 2027.", with the setup steps that are not done.
5. "No deposit pays your card sales yet. Set up Deposit Match.", when guests pay by card and no active rule exists.
6. "No day has an entry yet.", when the start date passed and no day posted. The page reads the days each minute until then.
7. "No day after Dec 2, 2026 is in your books.", when the last posted day is more than 3 days ago.
8. "More than 90 deposits wait for their match.", when the list is cut and no row in it needs the owner.
9. "All good.", with the last posted day.

A deposit that pays for days before the start date is correct in a sales account, so it does not count.
A deposit with the reason `next_run` or `checking` needs no person, so it does not count.
The Settings tab also shows the explanation and the deposit warning for a new date.

### Accounts

- The main accounts and the register categories are two sections.
- A category shows its name. A JSON value with a `name` gives that name. JSON with no name, a GUID or a number shows
  "Items such as Pretzel, Lemonade and Combo". The number stays as a second line, "Register code 12".
- One button, "Put all in the main sales account", deletes the choice of each category row (`sort_order` 100).
  A confirm dialog names them first. It never changes service charges, fees or the delivery markup.
- A category with a saved account shows also with no sale in the last 90 days. Its next sale uses that account.
- A register category with the name `fee`, `service_charge` or `delivery_markup` has the key of a main account.
  The main row then shows, and no second row.
  The categories then follow the main account, also after it changes.
- With no choice to delete, the section says that all go there already.
- A sale that a person or a rule put in a category keeps it. The section says so.
- The Days tab message can also hold raw JSON (`supabase/migrations/20261226020300_sales_day_posting.sql:497-502`).
  A function changes it to plain words.

### Payment names

Names with no kind come first, with the mark "Needs your choice". A name keeps its place after the choice, so the
focus does not move. One line gives the count. A register that is off needs no choice.

A list gives the meaning of each kind. Delivery partner: "A company such as DoorDash or Uber Eats. The guest pays that company. It pays you later."

### SQL, one new migration

| Function | Change |
|---|---|
| `suggest_sales_posting_accounts` | New column `example_items text[]`: the 3 items with the most sales in the category, and NULL for a tax preparer, who cannot read `unified_sales`. New columns `is_required` and `is_ready`. A new return type needs DROP and CREATE, and the grants again |
| `get_sales_posting_sources` | Works with no settings row. Reads from the earlier of the start date and 90 days ago, with a maximum of 365 days |
| `_deposits_in_sales_accounts(restaurant, start)` | New, internal. The one definition of "a deposit in a sales account" |
| `get_deposits_categorized_as_sales` | Reads the internal function. Same result |
| `count_deposits_in_sales_accounts(restaurant, start)` | New. `view:transactions`. Counts a split deposit one time. Returns the count and the total |
| `start_sales_posting(restaurant, start, limit, sources jsonb)` | New. Checks access, takes the setup lock, refuses a second start, and then calls the two existing save functions |
| `reset_sales_category_accounts(restaurant, choices jsonb)` | New. `edit:chart_of_accounts`. Deletes all category choices in one transaction. The page sends the confirmed list. A different saved list raises LG043, and nothing changes |

All functions are `SECURITY DEFINER` with a fixed `search_path`. Each public function checks access first. The internal one has
no check, so only `service_role` can call it. No table and no RLS policy changes.

TLA+: not applicable. No new writer and no new state exist. `start_sales_posting` runs the existing steps in one transaction,
under the existing setup lock.

## Tests

- Unit, rules: the example day, the start date, each step, the category name, the message text and the status line.
- Unit, page: the new hooks and the setup components.
- pgTAP: `82_sales_setup.test.sql`. Access checks, no settings row, a future start date, the example items, the count, the start.
- E2E: `sales-posting-setup.spec.ts`. The warning, the setup, the start, and the status line. Also at 390 pixels.

## Decided trade-offs

- The payment names read 35 days and the registers read 90 days. The empty text of the payment names says 35 days.
- The build runs in the main session, not in `dev-build-and-ship.js`. All review and test phases stay.
- A warning does not block the start. An owner can fix the deposits on the Deposits tab after the start.
- The status line needs the two deposit reads on each visit. A read of 1,000 open lines takes 1.8 seconds
  (`docs/accounting/packages/02-sales.md`). The line shows a loading state until then.
- `shared_days` does not name the other register. With 3 registers, the page can ask for one choice that is not necessary.
- The setup reads only the last weeks. For an older start date, step 1 says that an older day can ask for one more choice.
- The new check for a Deposit Match rule needs `view:banking` and `view:pos_sales`. A person without them does not see it.
- A change of restaurant mounts a new page. Each write has the restaurant in its `mutationKey`.
  So a save that waits goes to the restaurant of its click.
