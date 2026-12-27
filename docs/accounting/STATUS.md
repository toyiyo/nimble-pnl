# Status of the accounting work

The integration owner updates this table. A package is integrated only after the
integration owner reads the diff and runs its tests and TLC again.

| # | Package | Depends on | Criteria | TLC | Red test | Green test | Integrated |
|---|---|---|---|---|---|---|---|
| 0 | Kernel and contracts | | yes | 6/6 | yes | 38/38 | yes |
| 1 | Ledger | 0 | yes | 10/10 | yes | yes | yes |
| 2 | Sales, tax, tips, gift cards | 1 | yes | 13/13, 14/14, 4/4 | yes | yes | yes; four reviews closed |
| 3 | Reports | 2 | yes | 4/4 | yes | yes | yes |
| 4 | Bank accounts and transfers | 1 | yes | 14/14 | yes | yes | yes |
| 5 | Journal entries and history | 1 | yes | 10/10 | yes | yes | yes |
| 6 | Reconcile and close | 4, 5 | yes | 11/11 | yes | yes | yes |
| 7 | Payroll | 1, 2, 5 | yes | 7/7, 3/3 | yes | yes | yes |
| 8 | Loan and assets | 1, 5 | yes | 6/6 | yes | yes | yes |
| 9 | Brand and franchise export | 3 | yes | 4/4 | yes | yes | yes |
| 10 | AI and rules | 4, 9 | yes | 11/11 | yes | yes | yes |
| 11 | Tax package | 3, 6, 8 | yes | 5/5 | yes | yes | yes |

## Checks on the combined branch

This is the merge of all 11 packages and the access checks for older functions.

| Check | Result |
|---|---|
| pgTAP | 344 of 344 files pass |
| Vitest | 15,682 pass, 2 skipped |
| Typecheck, lint, build | pass |
| TLC | all 14 ledger models and `focus-check-days` give the expected result |
| Race scripts | 3 of 3 pass |
| E2E | 286 pass, 12 skipped, 1 failed |

The E2E failure is `tip-auto-include.spec.ts`, the "Add them" test. The tip review
screen reads the calculated shares again when fresh data arrives, and then a hand
edit is lost. That screen is the same on `main`. This branch does not change it.

In the run before this one, the draft test of `scheduling-url-routes.spec.ts` failed
one time. It then passed 24 of 24 times alone, and it passes in the last run. The
cause is not known.
