# Design: The manual match finds each bank line that can match

Date: 2026-12-26

## Problem

A person opens the manual match dialog for an expense. The dialog does not show an older bank line. It gives no message.

## Current behavior

- The dialog reads the lines with `useBankTransactionsWithRelations` (`src/components/pending-outflows/ManualMatchDialog.tsx:124`). The query reads the newest 1,000 lines (`src/hooks/useBankTransactions.tsx:406-408`).
- The search filters only these lines in the browser (`ManualMatchDialog.tsx:128-161`). The filter does not read `linked_outflows`, so a line that already has an expense shows.
- Each expense card mounts the dialog, also when it is closed (`src/components/pending-outflows/PendingOutflowCard.tsx:341`). Thus the page starts the query before a person opens the dialog.
- The suggestions read only lines with `is_categorized = false` (`supabase/migrations/20260830100400_suggest_matches_per_transaction_rank.sql:89`). They do not leave out transfers, excluded lines, split lines or lines with an expense.
- `MatchSuggestionCard` finds the bank line in the full "For review" list (`src/components/pending-outflows/MatchSuggestionCard.tsx:19-23`). That list holds only lines with no category (`src/hooks/useBankTransactions.tsx:164-170`). A line with a category shows nothing.
- `BankTransactionList` also calls the suggestion function, for the full restaurant, on the "For review" tab only (`src/components/banking/BankTransactionList.tsx:126`).
- `confirm_pending_outflow_match` refuses a deposit, a transfer, a split line, an excluded line and a line that has an expense (`supabase/migrations/20261226040300_bank_review.sql:186-192`). It accepts a line with a category. The category of the expense replaces the category of the line when the expense has one (`20261226040300_bank_review.sql:208-215`).
- `confirm_pending_outflow_match` also refuses a reconciled line with no category when the expense has a category (`20261226040300_bank_review.sql:213-215`).
- A different category ends the loan payment of a line (`supabase/migrations/20261226080000_loans_and_purchases.sql:211-213`). The same is true for an asset purchase.
- `search_bank_lines` is an existing server search for the asset and loan screens (`supabase/migrations/20261226080000_loans_and_purchases.sql:880`). It leaves out reconciled lines and most lines with a category. It gives no total. Thus it does not fit this dialog, but its search rule does.

## Decision

### 1. A new function: `search_expense_match_lines`

`search_expense_match_lines(p_pending_outflow_id uuid, p_search text DEFAULT NULL, p_limit integer DEFAULT 50)`

- It is `STABLE SECURITY DEFINER`. The restaurant comes from the expense. The caller needs `view:pending_outflows` and `view:transactions`. The two RLS read policies ask for the same rights. `anon` cannot call it.
- It returns the line id, the entry day, the amount, the payee, the description, the bank name, the category id, the category name, `has_loan_or_asset` and `total_count`.
- It leaves out the same lines that `confirm_pending_outflow_match` refuses. This includes the reconciled lines above.
- Each word of the search must be in the payee, the description, the amount or the day. The search accepts 5 forms of the day. Examples: `2026-01-15`, `Jan 15 2026`, `January 15 2026`, `01/15/2026`, `1/15/2026`. `$` and `,` have no effect. `%` and `_` are normal characters.
- The day comes from `bank_txn_entry_day`. The dialog shows that same day, so the search and the screen agree.
- Order:
  1. Lines that contain the full search text as whole words.
  2. Lines with the exact amount of the expense.
  3. The smallest distance. The distance is the amount difference in percent of the expense, plus the number of days. One percent has the same weight as one day.
  4. The number of days, then the id.
- `p_limit` stays between 1 and 500. `total_count` counts all the lines that match.

### 2. The dialog

- A new hook, `useExpenseMatchLines`, calls the function. It waits 300 ms after the last key. The query key starts with `bank-transactions`, so each existing change of a bank line refreshes it.
- The text below the search says "Showing 50 of 1,240 lines". A "Show more" button adds 50 lines, up to 500. After 500 lines, the text tells the person to search.
- The dialog has a loading state, an error state with "Try again", and an empty state.
- The dialog mounts only when it opens.
- The list keeps the previous lines during a new read, but only for the same expense. The confirm button waits for the new lines.
- The dialog cannot match a selected line that is not in the results.
- The dialog and the card read the day with `parseLocalDate`, so the day does not change in a US time zone.
- The list takes the free height, so the texts below it do not push the buttons off a small screen.

### 3. The suggestions include lines with a category

Yes. A rule often gives the line a category before the person adds the expense. A suggestion changes nothing until a person confirms it.

- With `p_pending_outflow_id`, the function also reads lines with a category.
- With no `p_pending_outflow_id`, the function reads only lines with no category, as before. That call serves the "For review" tab, which holds no other lines. More rows there use up the 1,000-row limit for no result.
- Both calls leave out the lines that the match function refuses.
- The function also returns the day, the amount, the description and the category of the line. The card then needs no second query.
- The score does not change. For an equal score and an equal amount difference, a line with no category comes first.
- The caller needs `view:pending_outflows` and `view:transactions`. A member with fewer rights gets no rows. The expense page calls the function for each expense, so an error is not correct there.
- A line of a loan payment or an asset purchase is not a suggestion. The dialog shows it.
- The new columns need `DROP FUNCTION`. The migration keeps `refuse_tax_preparer` and sets the rights again. `anon` had the right to call the function, and loses it.
- Each change of a category now also refreshes `pending-outflow-matches`.
- `auto_link_pending_outflows_internal` does not call this function. It does not change.

### 4. The two categories

When the expense has a category, the line has a category, and the two differ, the dialog and the suggestion card show both: "The bank line is in Supplies. The match changes it to Repairs." The text shows before the person confirms. For a line of a loan payment or an asset purchase, the dialog also says that the match ends that record.

### 5. `useBankTransactionsWithRelations`

The dialog is the only caller. The hook goes away with the limit.

## Decided trade-offs

- `confirm_pending_outflow_match` does not change. A rule can give the line a category between the search and the confirm. The person then does not see that category. A new answer from the function, such as `category_differs`, would show as a success in an old browser tab. The risk is small, because the search is at most 30 seconds old and reads again on focus.
- A custom role can have the rights of the two functions, but not the right to read the bank accounts or the chart of accounts. That member sees the bank name and the category name of a line. The person needs the category name before the match. The data stays in the restaurant.
- A second person can add a loan payment or an asset purchase to a line after the search and before the confirm. The match then ends that record with no warning. A fix needs a new answer from `confirm_pending_outflow_match`, so it is a separate change.
- `has_loan_or_asset` tells a member with no `view:assets` right that a line has a loan payment or an asset purchase. It gives no name and no amount. The member needs the warning, because the match ends that record.
- The search gives a different error for an unknown expense id and for an expense of a different restaurant. The ids are random, and the error gives no data of the expense.
- The rule for the lines is in three functions. One pgTAP test compares the search with the match function for each kind of line.
- The search reads all outgoing lines of one restaurant. An index on the text is not necessary. With 20,000 lines on a local database, a search takes 0.1 to 0.3 seconds.
- TLA+: not applicable (no new concurrent writers). The new code only reads.

## A failed refresh

The dialog keeps the lines and says that they can be old. The match stays off until a refresh succeeds, because the category on the screen can be wrong.

## Tests

- pgTAP: rights, tenant isolation, each excluded kind of line, each search field, the order, the total, and one old line behind more than 1,000 newer lines.
- Unit: the hook, the dialog states, the "more results" text, and the two categories.
- E2E: an old line behind more than 1,000 newer lines, with two different categories.
