# The gates and the report endpoint

The [guide](../FEATURE_RELEASES.md) explains the release of a feature. This page has the exact rules for a
person or a session that reads the gates.

## The gate window

`feature_gate(feature, step, evidence)` finds the restaurant and the start of the step in the database.

| Step | Row that gives the start | Counts |
|---|---|---|
| `record` | The first restaurant, or all when it has no row of its own | The same scope, mode `record` |
| `demo` | The demo restaurant | The demo restaurant, mode `on` |
| `first` | The first restaurant | The first restaurant, mode `on` |
| `all` | All restaurants | All restaurants, mode `on`, the last 48 hours |

- The start is `updated_at` of the row, up to the next whole second. The result gives it as `mode_since`.
- The step `all` counts the last 48 hours at most. Each other step counts the last 31 days at most.
- The mode of the step `record` is `record`. The mode of each other step is `on`. When the row has a different mode,
  `mode_since` is null and the gate does not pass.
- `records` counts each case, also one that did not go out. `sent` counts the cases that went out.
- `ok` is true when `problems` is empty. A count that is missing or not a whole number is a problem.
- The report must be of the mode and the restaurant of the step.
- `on` for the first restaurant also needs a demo that started after the record. Each new record needs a new demo.
- `record` and `first` must not start before the last stop of the feature. A stop of the demo does not count.
- `first` must start after the last start of a demo and of a record for all restaurants.

A feature needs one function in the database: `<feature>_gate_report(window_start, window_end, restaurant_id, mode)`.
It gives `mode`, `restaurant_id`, `records`, `wrong`, `not_known`, `no_channel`, `sent` and `max_rows_in_run`. Copy the form of
`auto_bank_transfers_gate_report`. The owner reviews each new one, because it makes the proof.

## The report endpoint

A session with no access to the database reads the gate from the edge function `factory-gate-report`. The
function reads data only.

```
GET <SUPABASE_URL>/functions/v1/factory-gate-report?feature=<feature>&step=record&health_percent=99.8
Authorization: Bearer <FACTORY_REPORT_SECRET>
```

| Parameter | Value |
|-----------|-------|
| `feature` | `punch_reminders` or `auto_bank_transfers`. |
| `step` | `record`, `demo`, `first` or `all`. |
| `health_percent` | 0 to 100, from the monitor. Without it, the gate gives a problem. Not necessary for `demo`. |

The response has `step`, `ok`, `problems`, `mode_since`, `window_start`, `window_end`, `records`, `wrong`,
`not_known`, `no_channel`, `sent`, `max_rows_in_run`, `health_percent` and `secrets_ok`. It has no restaurant
id, no name and no bank text.

`secrets_ok` is `true` when each variable that the feature needs is present and not empty in the function
environment. The endpoint does not give a value. It does not test that a value is correct. The list is
`FEATURES` in [factoryGateReport.ts](../../supabase/functions/_shared/factoryGateReport.ts).

Take `health_percent` from the README of the feature in `ops/grafana/`. No data is not 100.

### Set the secret (operator)

The function refuses all requests until the secret has 32 characters or more.

1. Make a random value of 32 characters or more on your computer.
2. In the Supabase dashboard, open Edge Functions, then Secrets. Add
   `FACTORY_REPORT_SECRET` with that value.
3. Give the same value to the environment of the daily session.

Do not write the value in the repository, a PR, a log or a chat.

## Let the gate run on GitHub (owner)

The workflow `.github/workflows/factory-gate.yml` starts on `pull_request_target`. GitHub blocks this event in a public repository by default. A blocked run ends with `startup_failure`, and the check does not appear on the PR.

An owner adds one Actions policy in Settings, Actions, Policies. The policy names the workflow file and the events that it can use. The gate reads the PR as data only. It does not run code from the PR.
