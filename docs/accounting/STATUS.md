# Status of the accounting work

The integration owner updates this table. A package is integrated only after the
integration owner reads the diff and runs its tests and TLC again.

| # | Package | Depends on | Criteria | TLC | Red test | Green test | Integrated |
|---|---|---|---|---|---|---|---|
| 0 | Kernel and contracts | | yes | 4/4 | yes | 35/35 | yes |
| 1 | Ledger | 0 | started | | | | |
| 2 | Sales, tax, tips, gift cards | 1 | started | | | | |
| 3 | Reports | 2 | started | | | | |
| 4 | Bank accounts and transfers | 1 | started | | | | |
| 5 | Journal entries and history | 1 | started | | | | |
| 6 | Reconcile and close | 4, 5 | started | | | | |
| 7 | Payroll | 1, 2, 5 | started | | | | |
| 8 | Loan and assets | 1, 5 | started | | | | |
| 9 | Brand and franchise export | 3 | started | | | | |
| 10 | AI and rules | 4, 9 | started | | | | |
| 11 | Tax package | 3, 6, 8 | started | | | | |
