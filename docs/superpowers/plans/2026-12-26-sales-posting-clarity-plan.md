# Plan: Sales Posting clarity

Design: `docs/superpowers/specs/2026-12-26-sales-posting-clarity-design.md`. Write the test first in each task.

1. **SQL.** Write `supabase/tests/82_sales_setup.test.sql`. Then write the migration
   `20261227020000_sales_posting_setup.sql`. Add the new read to the list in `91_tax_preparer_tables.test.sql`.
   Change both generated type files.
2. **Rules.** Write tests in `tests/unit/salesPostingSetup.test.ts`. Then write `src/lib/salesPostingSetup.ts`: the example day,
   the start date suggestion, the step states, the category title, the message text and the status line.
3. **Hooks.** Test and add `useSalesDepositCount`, `startPosting`, and a NULL account in `saveAccounts`.
4. **Shared sections.** Split `AccountsTab` into `MainAccountsSection`, `CategoriesSection` and `PaymentNamesSection`.
   Change `SourcesPanel`: empty state, one register, and the 90 days.
5. **Before the start.** Add `HowItWorks`, `StartDateNotice`, `SetupSteps` and the confirm dialog.
6. **After the start.** Add `PostingStatusLine`. Change `SettingsForm` and the page.
7. **E2E.** Add `tests/e2e/sales-posting-setup.spec.ts`.
8. **Review and checks.** UI review, simplify, reviewers, all suites, QA in Chromium.
