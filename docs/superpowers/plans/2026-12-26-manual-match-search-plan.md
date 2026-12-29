# Plan: The manual match finds each bank line that can match

Design: `docs/superpowers/specs/2026-12-26-manual-match-search-design.md`

1. Write `supabase/tests/93_expense_match_search.test.sql`. See it fail.
2. Write `supabase/migrations/20261228000000_expense_match_search.sql`. Update the two type files.
3. Write unit tests for `useExpenseMatchLines`. Write the hook.
4. Change the dialog tests. Change `ManualMatchDialog` and `PendingOutflowCard`.
5. Write unit tests for `MatchSuggestionCard`. Change the card.
6. Delete `useBankTransactionsWithRelations`.
7. Extend `tests/e2e/pending-outflow-match.spec.ts`.
8. Do the UI review, the simplify pass, the code review, all suites and QA.
9. Open the pull request. List the callers of the old hook.
