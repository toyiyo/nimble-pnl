# Design: a manager finds and completes each accounting feature

Rules: `docs/accounting/CONTRACTS.md`. All names and amounts here are invented.

## Problem

The accounting features exist, but a manager cannot find them. The product owner looked for a split rule for a
loan payment, and did not know that a loan record exists.

| # | What exists | Where |
|---|---|---|
| 1 | One flat Accounting group with 14 items. | `src/components/AppSidebar.nav.data.ts:94` |
| 2 | Loans, Monthly entries and Review are tabs in `useState`. No link opens them. | `src/pages/Assets.tsx:55`, `src/pages/Assets.tsx:121` |
| 3 | The page header of Assets does not name loans. | `src/pages/Assets.tsx:248` |
| 4 | The Banking tab and the Reconcile and Rules dialogs are in `useState`. | `src/pages/Banking.tsx:49` |
| 5 | `/accounting` is an older copy of the bank list. No menu item opens it. | `src/App.tsx:459`, `src/pages/Accounting.tsx:18` |
| 6 | The setup drawer has 7 steps and no accounting step. | `src/hooks/useOnboardingStatus.ts:272` |
| 7 | No accounting page links to its help article. | `src/lib/helpContent.ts:217` is read only by `src/pages/Help/` |
| 8 | A split rule accepts a percentage or a fixed amount. Neither fits a loan: the interest part changes each month. | `src/components/banking/SplitCategoryInput.tsx:56` |

Item 8 corrects the request, which said that a rule splits only by a percentage.

## Audit

Clicks start at the dashboard of an owner on a computer. The menu groups are closed there
(`src/components/AppSidebar.tsx:196`), so the group is one click. On a phone, add one click to open the menu.

Roles: O owner, M manager, A accountant, T tax preparer, C chef. A custom role sees a page when it holds the area.
The chef sees the Accounting group today (`src/components/AppSidebar.nav.ts:279`), but holds no accounting right
(`src/lib/permissions/definitions.ts:211`).

| Feature | Job in plain words | How a user finds it today | Clicks | Roles | An empty page says | Help article |
|---|---|---|---|---|---|---|
| Chart of accounts | Keep the list of categories for money | Accounting > Chart of Accounts | 2 | O M A C | "Set Up Your Chart of Accounts", with a button | yes |
| Banks | Link the bank, and give each line a category | Accounting > Banks | 2 | O M A C | "No transactions to review. All caught up!", also with no bank | yes |
| Bank transactions | Search all bank lines | Accounting > Transactions | 2 | O M A C | The table is empty | yes, shared |
| Rules | Give repeated bank lines a category automatically | Banks > Rules button | 3 | O M | A list with no rule | yes, shared |
| Deposit match | Check that the card money came to the bank | Banks > Deposit Match button | 3 | O M. The accountant sees the button, but the page refuses | "No deposit-match rule is set up yet." | **no** |
| Sales posting | Put the register sales in the books | Banks > Sales Posting button | 3 | O M A | A full setup guide | **no** |
| Opening balances | Move the balances from the old books | Statements > Opening Balances button | 3 | O M A | The form | yes, shared |
| Journal entries | Record what the bank does not show | Accounting > Journal Entries | 2 | O M A C | "No entries" | **no** |
| Payroll in the books | Post wages, taxes and net pay | Payroll > a link | 3 | O M A | No first step | **no** |
| Loans | Know what you owe. Split each payment in interest and principal | Assets & Equipment > Loans tab. No text says it | 3 | O M A | "No loan yet" | yes, inside the assets article |
| Equipment | List equipment, and spread its cost over its life | Accounting > Assets & Equipment | 2 | O M A C | "No assets yet" | yes |
| Monthly entries | Post the monthly part of long costs | Assets > Monthly entries tab | 3 | O M A | "No schedule yet." | yes, shared |
| Equipment review | Find purchases with the wrong category | Assets > Review tab | 3 | O M A | One line for each list | yes, shared |
| Reconcile | Prove that the books agree with a statement | Banks > Reconcile button | 3 | O M A | "No account is reconciled yet." | yes, shared |
| Month close | Lock a finished month | Banks > Reconciliation tab | 3 | O closes. M A read | The last month, open, also with no entry in the books (`get_close_months`) | yes, shared |
| Statements | See if you make money | Accounting > Statements | 2 | O M A C | Rows of zero | yes |
| Report by brand | Compare two brands in one store | Statements > By Brand tab | 3 | O M A | "This restaurant has no brands" | branch `claude/brand-setup-guide` |
| Tax package | Download the year for the tax preparer | Accounting > Tax Package | 2 | O M A T | A full page | **no** |
| Expenses, checks | Record a bill, print a check | Accounting > Expenses, Print Checks | 2 | O M A C | A first step | yes |
| Invoices, customers | Send an invoice | Accounting > Invoices, Customers | 2 | O M A C | A first step | yes |
| Budget | Know the sales that you need for each day | Accounting > Budget & Run Rate | 2 | O M C | A first step | yes |
| Financial intelligence | See cash flow and spending | Accounting > Financial Intelligence | 2 | O M A C | Charts with no data | yes, shared |
| Stripe account | Receive invoice payments by card | Accounting > Financial Account | 2 | O. The page sends other roles away | A button | yes, inside the invoices article |

Two more facts:

- A manager cannot start sales posting or change the accounts. Both need `edit:chart_of_accounts`, which the owner
  and the accountant hold (`supabase/migrations/20260805120000_page_areas.sql:210`). The checklist says who does the step.
- Payroll import reads only Gusto (`src/components/payroll-ledger/ImportPayrollDialog.tsx:14`). So payroll is an
  **optional** step. Without this change, a store with a different provider can never finish the setup.

## Menu

Three groups replace the Accounting group. **Accounting** (the home page) goes in the first group, which is open on the
dashboard. So each feature is one click away from the home page.

| Group | Entries (path) |
|---|---|
| Main | Dashboard, **Accounting** (`/accounting`), then the entries of today |
| Money In & Out | Banks (`/banking`), Bank Transactions (`/transactions`), Card Deposit Match (`/banking/deposit-match`), Expenses (`/expenses`), Print Checks (`/print-checks`), Customers (`/customers`), Invoices (`/invoices`), Stripe Account (`/stripe-account`) |
| Books | Categories & Accounts (`/chart-of-accounts`), Sales Posting (`/banking/sales-posting`), Payroll in the Books (`/payroll/books`), Loans (`/loans`), Assets & Equipment (`/assets`), Journal Entries (`/journal-entries`), Reconcile (`/banking/reconcile`), Month Close (`/banking/month-close`) |
| Reports & Taxes | Profit & Loss (`/financial-statements`), Budget & Run Rate (`/budget`), Cash & Spending (`/financial-intelligence`), Tax Package (`/tax-package`) |

- Each old URL stays. `/accounting/banks` opens `/banking`.
- The role editor builds its groups from this data (`src/lib/permissions/areas.ts:411`), so it gets the same groups.
- `AREA_PRIORITY` picks the landing page of a custom role. It now comes from `PAGE_AREAS`, so no role gets a different landing page.
- The item with the longest matching path is active. Today `/banking/sales-posting` also marks Banks (`src/components/AppSidebar.tsx:108`).

### URLs for the hidden views

| View | URL |
|---|---|
| Loans | `/loans`. `/assets?tab=loans` shows the same panel |
| Monthly entries, Review | `/assets?tab=monthly`, `/assets?tab=review` |
| Banking tabs | `/banking?tab=categorized`, `excluded`, `reconciliation`, `upload_statement`, `deleted` |
| Rules | `/banking?open=rules` |
| Reconcile, Month close | `/banking/reconcile`, `/banking/month-close`. The Reconciliation tab stays |
| Opening balances | `/journal-entries?tab=opening` (exists) |

### Who sees what

A page can need more than one area. `AreaRoute` gets `alsoNeeds`. The menu shows an entry only when the role holds all of them.

| Path | Areas |
|---|---|
| `/accounting` | transactions |
| `/loans` | assets, transactions |
| `/banking/sales-posting`, `/banking/reconcile`, `/banking/month-close` | banking, transactions |
| `/banking/deposit-match` | banking, sales |
| `/payroll/books` | payroll, transactions |

- Each path is already open today by its parent page, so no role gets a new page, except `/loans` and `/accounting`.
- The accountant holds no sales area, so the accountant gets no Card Deposit Match entry.
- The tax preparer keeps one page. The home page and its functions refuse the tax preparer.
- The chef keeps Budget & Run Rate, because each member can read the operating costs (`supabase/migrations/20260126013845_*.sql:49`).
  The chef loses the other accounting pages. The chef holds no capability for them.
- The two operations manager roles see no accounting page, as before. The menu filters on the groups and on the path of the home page, not on one label.
- The accountant menu comes from the same data. `COLLABORATOR_ROUTES` gets the same paths, and the landing page stays `/transactions`.
- A role can type a URL that its menu does not show. So `/accounting`, `/loans`, `/banking/reconcile` and `/banking/month-close` check the capabilities and show "You cannot open ...".
- The preview in the role editor shows the same pages as the menu.
- Only the owner sees Stripe Account, because the page sends each other role away (`src/pages/StripeAccountManagement.tsx:38`).
- The plan limits stay. `/loans` uses the gate `assets`. The reconcile and month close pages use the gate `banking`.
  The checklist shows a locked step with the plan name and a link to the plans.

## The accounting home page

`/accounting` becomes the home page. The bank list of the old page is on `/banking`, which has all its functions.

1. **Set up your books.** One row for each step: what it does, why it matters, the time, the state and one button.
2. **This month.** What needs attention now. It goes above the checklist when something waits, or when the setup is complete.
3. **All accounting pages.** One line in plain words for each page that the role can open.

| # | Step | State "done" | Optional |
|---|---|---|---|
| 1 | Create your categories | An active account exists (the owner or the accountant does it) | |
| 2 | Link your bank accounts | A bank is linked, or a bank line exists | |
| 3 | Make rules for repeated bank lines | An active rule for bank lines exists | |
| 4 | Enter your opening balances | An active opening entry exists | |
| 5 | Start sales posting | The settings row exists | |
| 6 | Put payroll in the books | A posted payroll exists | yes |
| 7 | Add your loans | A loan exists | yes |
| 8 | List your equipment | An asset exists | yes |
| 9 | Compare your brands | Two active brands exist | yes |
| 10 | Reconcile a bank account | A completed reconciliation exists | |
| 11 | Close a month | A closed month exists | |

No step has a manual check mark. A step that the role cannot open does not show.
Step 5 is optional while the store has no register sale. A step that the plan locks does not count.
When each needed step of the user is done, the list closes to one line.

Each section has its own loading, error and empty state. An error never shows as "Not done".
Each visit to the page reads the state again, because the user finishes the steps on other pages.

## Data

Two functions. One round trip each, and no query for each step.

`get_accounting_setup(p_restaurant_id)` returns `jsonb` with one boolean for each step. Each value is an `EXISTS`
that stops at the first row. `has_payroll` is NULL without `view:payroll`, and `has_equipment` is NULL without `view:assets`.

`get_accounting_attention(p_restaurant_id)` returns `jsonb`:

| Key | Meaning | Source |
|---|---|---|
| `lines_to_review` | Bank lines with no category, counted up to 100 | the filter of `count_bank_transactions_for_review` |
| `loan_payments` | Bank lines that wait for a split. A line that fits two loans counts one time | `get_loan_payment_candidates` |
| `sales_days` | Register days that wait for a person | `pos_sales_days`, status `waiting%` or `error` |
| `monthly_entries` | Months of depreciation or other schedules to post | `get_monthly_entry_summary`, only months with `due_count > 0`. NULL without `view:assets` |
| `statement_banks` | Linked accounts with no completed statement for the last month | `reconciliation_banks`: open banks with a line before this month, each account one time, and `reconciliation_covers` is `no` |
| `open_month` | The oldest complete month that is not closed, in the last 60 months | `get_close_months`. NULL when the store has no journal entry |

Both are `STABLE SECURITY DEFINER` with a fixed `search_path`. Both call `ledger_assert_access(..., 'view:transactions')`
first, call `refuse_tax_preparer`, and are closed to `PUBLIC` and `anon`. They read only. Migration `20261230010000`.
The migration also moves the rows of `area_catalog` to the new groups, so the catalog and the menu agree.

With 40,000 bank lines, 40,000 entries and 200 open loan payments, the first function takes 5 ms and the second takes 140 ms.

TLA+: not applicable. The functions only read, and there is no new writer.

## Help at the moment of need

`bankLineHint()` is a pure function. It reads the bank line and the chosen category, and gives one kind or none.

| Kind | When | Text and button |
|---|---|---|
| `loan` | Money out, and a loan word or a category of subtype `loan` | "Add the loan" (or "Split this payment", when a loan exists) opens `/loans` |
| `payroll` | Money out, and a payroll company or word | "Open Payroll in the Books" |
| `equipment` | Money out, and a category of subtype `fixed_assets` | "Add the equipment" opens `/assets` |
| `card_deposit` | Money in, and a card company or register name | "Open Sales Posting" |

- The hint shows in the transaction sheet next to the category, and in the split dialog.
- The split part of the rule dialog always says: "A rule splits each payment with the same percentages or amounts. The
  interest part of a loan payment changes each month." with a link to Loans.
- The hint shows only when the role can open the target. It changes no data. It is one line of text, not a pop-up.
- The button opens `/loans?line=<id>`. The page reads the line, then:
  - with no loan, it opens the form with the lender and the amount;
  - with a line that fits a loan, it opens the split;
  - with a line that fits no loan, it says which field of the loan to fill in.
- `line` and `add` leave the URL after the use, so a refresh does not open the form again. `open=rules` leaves it when the dialog closes.

## "What is this page for?"

`PagePurpose` is one shared component below each page header. The text for each page is data in `src/lib/accounting/pagePurpose.ts`:
the purpose, one example with invented numbers, the accounting words of the page with a plain meaning, and the help article.
A test checks that each accounting page has a text and that each article exists. The user can close the box. The
browser keeps this choice for each page. It holds no business data.

Six topics get a new help article: accounting home, loans, sales posting and card deposits, payroll in the books, journal entries, tax package.

### URL rules

- An unknown tab, or a tab that the role cannot open, shows the first tab.
- A change of the tab keeps the other parameters and replaces the history entry.
- A dashboard link that sends `location.state` to Banking still sets the tab.

### Menu behavior

- A group trigger is a real button, so the keyboard opens it. Its name is "Books pages", because a group and a page can have the same name.
- A group opens when a link opens one of its pages.

## Decided trade-offs

- **The hint opens the page in the same tab.** A category that the user selected but did not save is lost. The split of the loan
  sets the categories, so this choice has no use after it. A new tab does not work well in the phone app.

- **The report by brand uses the page URL without the tab.** Branch `claude/brand-setup-guide` changes the tabs of
  `FinancialStatements.tsx`. This branch adds only the purpose box to that file.
- **The setup drawer gets one accounting step, not eleven.** The step is done when the store has its accounts and one
  more step after the bank. So the drawer does not open again for a store that already uses the books.
- **The page title "Chart of Accounts" stays.** The accountant needs this name. The purpose box explains it.
- **Reconcile and Month close also stay on the Banking tab.** Bookmarks and habits continue to work.

## Tests

- pgTAP `92_accounting_guide.test.sql`: each step in both states, the attention counts, the roles, a second restaurant.
- Vitest: each step in both states, roles, plans, menu, active item, hints, texts, page states.
- Playwright `accounting-guide.spec.ts`: a new manager starts at the dashboard, adds a loan, starts sales posting and opens
  the P&L with the menu and the page text only. Then the phone width, the keyboard, old links and the roles.
