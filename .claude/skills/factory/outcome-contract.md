# Outcome contract: <feature>

<!-- One page maximum. Delete each comment. Write no person or restaurant name. -->

Feature key: `<feature_key>`. Status: draft, or approved by the owner on <date>.

## Who

<!-- The people who get the change, and the count. Example: hourly employees. -->

## What changes for them

<!-- Two sentences maximum. Before: ... After: ... No technical words. -->

## Start value

<!-- One number from production, its period, and the query that gives it. -->

## Target

<!-- The same number after the release, and the period to measure it. -->

## SLO

<!-- Change the default only with a reason. -->

99% of health checks pass in 28 days. One alert fires after 10 minutes of failure.

## Gates

<!-- Evidence, not days. Change the default only with a reason. -->

| Step | Passes when |
|---|---|
| `record` | 24 hours or more, 5 records or more, health 99% or more, 0 wrong |
| `demo` | Each message arrives one time with the correct text |
| `first` | The same limits as `record`, in one real restaurant |

## What must not happen

<!-- The worst cases for a person, and what prevents each one. -->

- <worst case>: <what prevents it>

A manager stops it immediately with: <setting>.

## Owner decisions

<!-- Only the decisions that Claude cannot make. Ask one time for each one. -->

| Decision | Necessary before |
|---|---|
| <decision> | <stage or step> |
