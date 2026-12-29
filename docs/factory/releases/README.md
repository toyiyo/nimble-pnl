# Release files of the software factory

A release file shows the present step of one feature. The name is
`<feature key>.json`.

| Field | Value |
|-------|-------|
| `feature` | The feature key. |
| `step` | `replay`, `record`, `demo`, `first`, `all` or `done`. |
| `started_at` | The time when the present step started. ISO 8601, or `null`. |
| `restaurants` | The ids of the demo restaurant and of the first restaurant. |
| `history` | The earlier steps: `step`, `started_at`, `ended_at`, `result`. |

Write ids only. The repository is public. Do not write a name or an email.

A step with `result: "passed"` must have the file
`docs/factory/gates/<feature>/<step>.json`.

## The rule for `started_at`

1. The PR that changes the mode writes the new step with `started_at: null`.
   The time of the change is not known before the merge. In the same PR, move
   the earlier step to `history`.
2. After the deploy, read `mode_since` from the report endpoint. A second PR
   writes this value in `started_at`. `null` means that the mode did not change.
   Do not write another time.
3. The gate check reads `started_at` from the base commit. While it is `null`,
   a gate file of the step fails.

The factory gate cannot check that `started_at` is the true time. The reviewer
of the second PR must compare it with `mode_since`.

## The gate window

A gate counts evidence from the start of its step. It does not count the last
24 hours only. `window_start` must be `started_at` or later. The gate check
fails a gate file with an earlier `window_start`. A window has 24 hours or
more. The report endpoint accepts 31 days or less.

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
statement with its id and `ON CONFLICT (feature_key, restaurant_id)`.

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
| `step` | `record`, `demo` or `first`. |
| `window_start`, `window_end` | ISO 8601 with `Z` or an offset. |
| `restaurant_id` | Necessary for `demo` and `first`. Not permitted for `record`. |

Write `+` in an offset as `%2B`. `Z` needs no change.

The response has `mode`, `restaurant_id`, `window_start`, `window_end`,
`records`, `wrong`, `not_known`, `no_channel`, `max_rows_in_run` and
`mode_since`. It has no list of reminders.

`dev-tools/factory-gate-result.mjs --counts` reads this response. Before that,
the session must add two fields:

- `health_percent`: the health metric in Grafana. See
  `ops/grafana/punch-reminders/README.md`.
- `secrets_ok`: `true` only when the owner confirms that each secret of the
  feature is in production. The endpoint does not give this value.

### Set the secret (owner)

The function refuses all requests until the secret has 32 characters or more.

1. Make a random value of 32 characters or more on your computer.
2. In the Supabase dashboard, open Edge Functions, then Secrets. Add
   `FACTORY_REPORT_SECRET` with that value.
3. Give the same value to the environment of the daily session.

Do not write the value in the repository, a PR, a log or a chat.
