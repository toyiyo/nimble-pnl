# Status of the accounting work

The integration owner updates this table. A package is integrated only after the
integration owner reads the diff and runs its tests and TLC again.

| # | Package | Depends on | Criteria | TLC | Red test | Green test | Integrated |
|---|---|---|---|---|---|---|---|
| 0 | Kernel and contracts | | yes | 6/6 | yes | 38/38 | yes |
| 1 | Ledger | 0 | yes | 10/10 | yes | yes | yes |
| 2 | Sales, tax, tips, gift cards | 1 | yes | 9/9, 14/14, 4/4 | yes | yes | yes; four reviews closed |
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

This is the merge of all 11 packages with the review fixes.

| Check | Result |
|---|---|
| pgTAP | 343 of 343 files pass |
| Vitest | 15,682 pass, 2 skipped |
| Typecheck, lint, build | pass |
| TLC | all 14 ledger models and `focus-check-days` give the expected result |
| Race scripts | 3 of 3 pass |
| E2E | 283 pass, 12 skipped, 2 failed in the full run |

The two E2E failures:

- `inventory-scan-session.spec.ts`: a random product name matched the counter
  text. The test now looks for the exact text. It passes 12 of 12 times.
- `scheduling-url-routes.spec.ts`, the draft test: it failed one time in the full
  run. It passes 24 of 24 times alone. The cause is not known. This branch does not
  change that test or that screen.
