# Outcome contract: automatic bank transfers

Feature key: `auto_bank_transfers`. Status: approved by the owner on 2026-12-31.

## Who

Owners, managers and accountants who review bank lines. On 2026-12-30, 14 restaurants have a bank account in the app.

## What changes for them

Before: a person clicks each transfer between two accounts of the same restaurant, also when only one match exists.
After: the app records each clear transfer after the bank sync, and the person sees only the lines that need a decision.

## Start value

120 lines (60 clear pairs) waited for a click in one restaurant after two days of bank data, 2026-12-28 to 2026-12-29.
All 60 pairs had one possible match and the same date. A person approved them on 2026-12-30.
Query: `suggest_bank_transfers(<restaurant>, 500)`, with `other_choices = 0` and `days_apart = 0`.

## Target

0 clear pairs wait for a click 24 hours after the sync that brings the second line. Measure for 7 days after `all`.

## SLO

99% of health checks pass in 28 days. One alert fires after 10 minutes of failure.

## Gates

| Step | Passes when |
|---|---|
| `record` | 24 hours or more, 5 records or more, health 99% or more, 0 wrong |
| `demo` | Each clear pair gets one entry. Each unclear pair stays in the list |
| `first` | The same limits as `record`, in one real restaurant |

A record is wrong when the app picks a pair that is not a transfer, or when a line gets two entries.

## What must not happen

- The app joins two lines that are not a transfer: it needs the same amount, the same date, two linked accounts of the
  restaurant, one possible match, and a bank text on both lines that names a transfer.
- The app changes the work of a person: it does not change a line with a category, a split, a match or a reconciliation.
  It does not record a pair again after a person undoes it.
- A closed month changes: the app does not write in a closed month.
- A person cannot find what the app did: each automatic transfer shows "Recorded automatically", with Undo.
- Profit changes: a transfer moves money between two bank accounts only.

An owner or a manager stops it immediately with: Banks, Rules, "Record clear transfers automatically".

## Owner decisions

The owner approved this page and the build on 2026-12-31. The feature stays `off` until the owner approves each next step.

| Decision | Necessary before |
|---|---|
| Each change of the mode (`record`, `demo`, `first`, `all`) | The change |
| The merge of each PR with a protected path | The merge |
| Two test bank accounts with invented lines in the demo restaurant | The step `demo` |
| The Grafana check for the health endpoint | Stage 5 |
