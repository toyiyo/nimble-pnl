# Release files of the software factory

A release file shows the present step of one feature. The name is
`<feature key>.json`.

| Field | Value |
|-------|-------|
| `feature` | The feature key. |
| `step` | `replay`, `record`, `demo`, `first`, `all` or `done`. |
| `started_at` | The time when the present step started. ISO 8601, or `null`. |
| `restaurants` | The ids of the demo restaurant and of the first restaurant. |
| `record_restaurant` | Where the record runs: the id of the first restaurant, or `null` for all restaurants. Not necessary for all restaurants. |
| `history` | The earlier steps: `step`, `started_at`, `ended_at`, `result`. |

Write ids only. The repository is public. Do not write a name or an email.

A step with `result: "passed"` must have the file
`docs/factory/gates/<feature>/<step>.json`. The step `all` is the exception: it
has no gate file. The `result` of `all` is `passed` when the PR for `done`
records it after a daily check that passed. It is `rolled_back` after a rollback.

The step `done` changes no mode. Thus its `started_at` is `null`. The mode stays
`on`, and the daily check of the step `all` continues.

A step can go to `history` before its gate file passes. For example, `record`
goes there when `demo` starts. Until the file passes, `result` is `running` and
`ended_at` is the time of the move.

`history` is in the order in which the steps started. The present step comes
after it. The gate check reads this order: when an earlier step starts again, the
results of the later steps are old. Add each new entry at the end.

The gate check compares `history` with the base in each PR, also when `step` does
not change:

- Each old entry stays at the same place, with the same `step` and the same
  `started_at`. Its `ended_at` cannot become earlier. Its `result` can change.
- A new `started_at` must not be before the start of an earlier entry. It must be
  later than the start of an earlier entry of the same step.
- A new entry must not start later than a present step that does not change.
- Each `step` must be in the list above. Each `ended_at` must be a time that is
  not later than now.
- A PR can correct a bad value of the base: a `step` that is not in the list, or a
  time that is `null`, is not a time or is later than now.
- A bad value of the base does not stop a PR that sets the mode to `off`. Correct
  the value in that PR or in the next one.

A PR that changes `step` must add the old step at the end of `history`, with the
`started_at` that it has in the base. The gate check refuses a PR that does not. `done` is the exception, because `all` is in
`history` already.

`ended_at` of the last `all` must be a time that is not later than now. A later
PR cannot make it earlier. A PR can correct a value that is not a time or is
later than now.

## The statement for one restaurant

Use this form for each mode of one restaurant. The gate check refuses each other
form.

```sql
INSERT INTO public.feature_releases (feature_key, restaurant_id, mode)
SELECT 'punch_reminders', id, 'record' FROM public.restaurants WHERE id = '<restaurant id>'
ON CONFLICT (feature_key, restaurant_id)
DO UPDATE SET mode = EXCLUDED.mode, updated_at = now();
```

Do not use `VALUES` with an id. The row has a foreign key, and a new database (CI,
a preview, a local one) has no restaurants. The migration then fails there, and
each later migration with it. The form above writes no row there. It also writes no
row for a wrong id, so always read `mode_since` after the deploy.

For `on`, the id must be `demo` or `first` of the release file in the base.

For `record`, the id must be `first`. The same PR writes `step: "record"`,
`started_at: null` and the id in `record_restaurant`. It can add the release file.
A PR that changes `record_restaurant` later must start the step `record` again, and
add the old record at the end of `history`. For a change from all restaurants to one,
set the null row to `off` in the same PR. The gate cannot read the database, so the
reviewer must check this.

A change to `on` accepts a `record.json` only when its `restaurant_id` is the
`record_restaurant` of the base. Thus a good result of one restaurant cannot hide a
wrong record of another one.

## The rule for `started_at`

1. The PR that changes the mode writes the new step with `started_at: null`.
   The time of the change is not known before the merge. In the same PR, move
   the earlier step to `history`. For all restaurants, the gate check refuses `on`
   without `step: "all"` and `started_at: null` in that PR.
2. After the deploy, read `mode_since` from the report endpoint. A second PR
   writes this value in `started_at`. `null` means that the mode did not change.
   Do not write another time.
3. The gate check reads `started_at` from the base commit. While it is `null`,
   a gate file of the step fails.

The factory gate cannot check that `started_at` is the true time. The reviewer
of the second PR must compare it with `mode_since`.

## The gate window

A gate counts evidence from the start of its step. It does not count the last
24 hours only. `window_start` must be the same instant as `started_at` of the
step. A later start can leave out a wrong reminder. A window for `record` and
`first` has 24 hours or more. The report endpoint accepts 31 days or less.

One exception applies. When `window_end` is more than 31 days after
`started_at`, `window_start` can be later. The window must then have 30 days or
more.

The gate check fails a gate file that does not obey these rules. A replay gate
has no start of a step.

## Rollback

Add a migration with the same statement and the mode `off`, and merge it. Do
not change the mode with direct SQL.

```sql
INSERT INTO public.feature_releases (feature_key, restaurant_id, mode)
VALUES ('punch_reminders', NULL, 'off')
ON CONFLICT (feature_key) WHERE restaurant_id IS NULL
DO UPDATE SET mode = EXCLUDED.mode, updated_at = now();
```

A restaurant with its own row keeps its mode. For that restaurant, use the
statement for one restaurant.

The rollback PR also sets `started_at` to `null` in the release file. A gate
then cannot count evidence from before the rollback.

To roll back to a step in `history`, make it the present `step` again. Add the
step that was present at the end of `history`, and keep the old entries. The gate
check then refuses the old gate files of the steps after the new present step.
Do those steps again.

### Rollback from `all` or after `done`

Go back to an earlier step. `factory-gate` refuses a rollback that keeps `all` or
`done`. In the same PR as the mode `off`, write this in the release file:

1. Set `step` to `first`. If a reminder was wrong, set it to `record`.
2. Set `started_at` to `null`.
3. Make `all` the last entry of `history`. Set its `ended_at` to the time of the
   rollback, not later than now. After `done`, `all` is there already: change its
   `ended_at` to this later time. The gate check refuses the old value. Keep this
   entry in each later PR.

If `started_at` of `all` was `null`, read `mode_since` before the rollback, and
write it in the entry. If `mode_since` is `null` also, the mode did not start.
Then keep `started_at: null` in the entry, and do not write another time.
`ended_at` must always be a time.

The gate then refuses the old `first.json`. After a rollback to `record`, it also
refuses the old `record.json` and `demo.json`. Do each step again.

After a rollback to `first`, the starts of `record` and `demo` stay good. Make
their gate files again if they are more than 48 hours old. Their `mode_since` is
`null` when their rows are `off`. Thus compare their `started_at` with the release
file from before the rollback. If one of the two gates does not pass again, for
example with too few records, set `step` to `record` in a new PR.

## The report endpoint

The daily session has no access to the database. It reads the counts from the
edge function `factory-gate-report`. The function reads data only.

```
GET <SUPABASE_URL>/functions/v1/factory-gate-report
    ?step=record&window_start=<ISO time>&window_end=<ISO time>
Authorization: Bearer <FACTORY_REPORT_SECRET>
```

| Parameter | Value |
|-----------|-------|
| `feature` | `punch_reminders` or `auto_bank_transfers`. With no value, it is `punch_reminders`. |
| `step` | `record`, `demo`, `first` or `all`. |
| `window_start`, `window_end` | ISO 8601 with `Z` or an offset. |
| `restaurant_id` | Necessary for `demo` and `first`. Not permitted for `all`. For `record`, give it when the record runs in one restaurant. |

For `record` with no `restaurant_id`, `mode_since` is the time of the row for all
restaurants. The counts are of all restaurants with a record. If `mode_since` is
`null`, do not use the counts. With an id, the counts and `mode_since` are of that
restaurant only. `mode_since` is `null` when the restaurant has no row of its own.

The step `all` counts the reminders of all restaurants in the mode `on`. Its
`mode_since` is the time of the row for all restaurants. The daily check uses this
step in `all` and after `done`. It writes no gate file.

Write `+` in an offset as `%2B`. `Z` needs no change.

The response has `mode`, `restaurant_id`, `window_start`, `window_end`,
`records`, `wrong`, `not_known`, `no_channel`, `sent`, `max_rows_in_run`,
`mode_since` and `secrets_ok`. It has no list of reminders.

`records` counts each reminder, also one that did not go out. `sent` counts the
reminders that went out on one channel or more. A demo needs `records` 3, `sent`
3 and `no_channel` 0. In the step `record`, `sent` is 0. A replay file has no
`sent`.

For `auto_bank_transfers`, `records` counts the pairs that the job recorded, and `sent` counts the posted transfers.
`no_channel` is always 0. `secrets_ok` tests `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` only.
Take `health_percent` from
[ops/grafana/auto-bank-transfers/README.md](../../../ops/grafana/auto-bank-transfers/README.md#read-health_percent-for-the-factory-gate).

For `punch_reminders`, `secrets_ok` is `true` when each of these variables is present and not empty in
the function environment: `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`,
`RESEND_API_KEY`, `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` and `VAPID_SUBJECT`.
The endpoint does not give a value. It does not test that a value is correct.
The owner does not confirm `secrets_ok` by hand.

`dev-tools/factory-gate-result.mjs --counts` reads this response. Before that,
the session must add one field, `health_percent`. Take it from the health
metric of the same feature in Grafana. See the README of the feature in
`ops/grafana/`.

### Set the secret (owner)

The function refuses all requests until the secret has 32 characters or more.

1. Make a random value of 32 characters or more on your computer.
2. In the Supabase dashboard, open Edge Functions, then Secrets. Add
   `FACTORY_REPORT_SECRET` with that value.
3. Give the same value to the environment of the daily session.

Do not write the value in the repository, a PR, a log or a chat.

## Let the gate run on GitHub (owner)

The workflow `.github/workflows/factory-gate.yml` starts on `pull_request_target`. GitHub blocks this event in a public repository by default. A blocked run ends with `startup_failure`, and the check does not appear on the PR.

An owner adds one Actions policy in Settings, Actions, Policies. The policy names the workflow file and the events that it can use. The gate reads the PR as data only. It does not run code from the PR.
