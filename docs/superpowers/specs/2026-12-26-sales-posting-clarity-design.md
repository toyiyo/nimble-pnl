# Sales Posting: a page that an owner can understand

Status: design. Repository: public, so all data here is invented.

## Problem

An owner opened `/banking/sales-posting` and did not know what it does. The facts in the code:

1. The page has one line of explanation, "Put each day of register sales in your books."
   (`src/pages/SalesPosting.tsx:140`). It does not say what changes for the owner.
2. The default start date is the first day of the current month (`src/pages/SalesPosting.tsx:111`).
   Nothing reads the deposits before the start: `get_deposits_categorized_as_sales` joins
   `sales_posting_settings` (`supabase/migrations/20261226020400_card_deposit_posting.sql:705`), which has no row then.
3. The start date cannot move past a posted day
   (`supabase/migrations/20261226020300_sales_day_posting.sql:818-821`). The form does not say so.
4. `get_sales_posting_sources` reads sales from the start date only
   (`supabase/migrations/20261226020300_sales_day_posting.sql:901`). `SourcesPanel` returns nothing for
   fewer than two registers (`src/components/sales-posting/SourcesPanel.tsx:16`).
5. A register category shows its raw value (`src/components/sales-posting/AccountsTab.tsx:62`). Toast sends an object
   with no name (`supabase/functions/_shared/toastOrderProcessor.ts:166`). Focus sends a number
   (`supabase/migrations/20261227010000_focus_late_checks.sql:148`).
6. A payment name with no kind has no mark (`src/components/sales-posting/AccountsTab.tsx:113-151`).

## Facts that shape the design

- A category with no account of its own already goes to the main sales account: `get_ledger_account` uses the empty
  qualifier as the default (`supabase/migrations/20261225100000_ledger_kernel.sql:230-236`).
- `save_sales_posting_account` with a NULL account deletes the choice
  (`supabase/migrations/20261226020300_sales_day_posting.sql:921-925`).
- `save_sales_posting_source` needs a settings row
  (`supabase/migrations/20261226020300_sales_day_posting.sql:870-873`), so an owner cannot choose a register before the start.
- A day waits for a register choice only when a different register has sales on the same day
  (`supabase/migrations/20261226020300_sales_day_posting.sql:479-484`).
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
   Each header has a "Done" or "Not done" text with an icon. The first step that is not done is open at the start.
   A step does not close on its own, so the focus stays.
4. **Start.** The button opens one confirm dialog. The dialog gives the date, the deposits that count two times, the
   steps that are not done, and this text: "After a day posts, you cannot move the start date to a later day."
   A step that is not done does not stop the start. Its days wait, as they do now.

| Step | Done when |
|---|---|
| Start date | The date is valid, and no deposit from that date is in a sales account |
| Accounts | Each main account (empty qualifier) has an account |
| Payment names | No payment name has a NULL kind, and at least one name exists |
| Registers | No register that shares a day with a different register is without a choice |

With no register sales in 90 days, the payment names and the registers are "Not done", with a text that says when the choice appears.

**Start date.** The default is the first day of the current month. If a deposit of this month is in a sales account, the
default is the first day of the next month. For a date that the owner types, the page counts the deposits from that date.
It shows the count, the total and a button for the suggested date. While the count loads, or after it fails, the start is off.

**Register choice.** The page keeps the choice in React state until the start. `start_sales_posting` saves the settings
and the choices in one transaction.

### After the start

One status line above the tabs:

- "All good" when no day and no deposit needs the owner, and at least one day posted.
- "3 days and 2 deposits need you", with a button to each tab.
- "Sales posting starts on Jan 1, 2027", with the setup steps that are not done.
- "No day has an entry yet", when the start date passed and no day posted.
- "The check failed", when a read fails. It never says "All good" without the data.

A deposit with the reason `next_run` or `checking` needs no person, so it does not count.
The Settings tab also shows the explanation and the deposit warning for a new date.

### Accounts

- The main accounts and the register categories are two sections.
- A category shows its name. A JSON value with a `name` gives that name. JSON with no name, a GUID or a number shows
  "Items such as Pretzel, Lemonade and Combo". The number stays as a second line, "Register code 12".
- One button, "Put all in the main sales account", deletes the choice of each category. The categories then follow the
  main account, also after it changes. With no choice to delete, the section says that all go there already.
- The Days tab message can also hold raw JSON (`supabase/migrations/20261226020300_sales_day_posting.sql:489-493`).
  A function changes it to plain words.

### Payment names

Names with no kind come first, under "Needs your choice". The others are under "Already set". A list gives the meaning of
each kind. Delivery partner: "A company such as DoorDash or Uber Eats. The guest pays that company. It pays you later."

### SQL, one new migration

| Function | Change |
|---|---|
| `suggest_sales_posting_accounts` | New column `example_items text[]`: the 3 items with the most sales in the category. A new return type needs DROP and CREATE, and the grants again |
| `get_sales_posting_sources` | Works with no settings row. Reads from the earlier of the start date and 90 days ago, with a maximum of 365 days |
| `_deposits_in_sales_accounts(restaurant, start)` | New, internal. The one definition of "a deposit in a sales account" |
| `get_deposits_categorized_as_sales` | Reads the internal function. Same result |
| `count_deposits_in_sales_accounts(restaurant, start)` | New. `view:transactions`. Returns the count and the total |
| `start_sales_posting(restaurant, start, limit, sources jsonb)` | New. Refuses a second start. Calls the two existing save functions, which do the access checks |

All functions are `SECURITY DEFINER` with a fixed `search_path`, and check access first. No table and no RLS policy changes.

TLA+: not applicable. No new writer and no new state exist. `start_sales_posting` runs the existing steps in one transaction,
under the existing setup lock.

## Tests

- Unit: the example day balances, the start date suggestion, the state of each step, the category name, the message text,
  the status line, the new hooks and the setup components.
- pgTAP: `82_sales_setup.test.sql`. Access checks, no settings row, a future start date, the example items, the count, the start.
- E2E: `sales-posting-setup.spec.ts`. The warning, the setup, the start, and the status line. Also at 390 pixels.

## Decided trade-offs

- The start is not blocked by a warning. An owner can fix the deposits on the Deposits tab after the start.
- The status line needs the two deposit reads on each visit. A read of 1,000 open lines takes 1.8 seconds
  (`docs/accounting/packages/02-sales.md`). The line shows a loading state until then.
