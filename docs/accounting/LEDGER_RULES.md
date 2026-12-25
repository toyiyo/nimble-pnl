# Ledger rules

These rules apply to all code that reads or writes the books.

1. The ledger (`journal_entries` and `journal_entry_lines`) is the only source for financial statements.
2. One SQL function posts all entries: `post_journal_entry`. No other code inserts into the ledger tables.
3. The lines of each entry balance at commit.
4. Do not change or delete a posted entry. Reverse it and post a new one.
5. An entry uses the restaurant's local date. A closed month refuses new entries.
6. Each posting function checks that the caller has access to the restaurant.
7. Transfers, loan principal, owner money, sales tax, tips and gift cards sold never go on the P&L.
8. Calculate totals in SQL. Never add up rows that the browser fetched.
9. This repository is public. Do not put real financial figures, vendor names or account numbers in code, tests, commits or pull requests. Use invented test data.
10. To change production data, first ship a read-only report. Run the change only after the owner reads the report and says yes.

The functions that apply these rules are in [CONTRACTS.md](CONTRACTS.md).
