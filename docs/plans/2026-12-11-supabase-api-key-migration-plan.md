# Plan: Migrate from legacy Supabase API keys to publishable and secret keys

Date: 2026-12-11
Status: Draft for review. No code is changed yet.
Writing standard: STE-aligned (see `docs/STE100_STYLE.md`).

## 1. Summary

Supabase deprecates the legacy `anon` and `service_role` keys in early 2027.
The replacements are the publishable key (`sb_publishable_...`) and the secret key (`sb_secret_...`).
Both key systems work at the same time, so we can change each caller one at a time.
The legacy keys stay valid until we disable them in the Dashboard. That step is reversible.

The frontend change is small. The large changes are in Edge Functions and in Postgres cron jobs.
The new keys are not JWTs. Every caller that sends the `service_role` key as
`Authorization: Bearer` must change to the `apikey` header. Every receiver that compares that
header to `SUPABASE_SERVICE_ROLE_KEY` must change too.

The deadline is close. Supabase gives no exact day. Plan to finish the cutover by 2027-01-31.

## 2. Facts from the Supabase documentation

Sources (read on 2026-12-11):

- API keys: https://supabase.com/docs/guides/api/api-keys
- Migration guide: https://supabase.com/docs/guides/getting-started/migrating-to-new-api-keys
- Securing Edge Functions: https://supabase.com/docs/guides/functions/auth
- Edge Function environment variables: https://supabase.com/docs/guides/functions/secrets
- Scheduling Edge Functions: https://supabase.com/docs/guides/functions/schedule-functions
- JWT signing keys: https://supabase.com/docs/guides/auth/signing-keys
- Announcement: https://github.com/orgs/supabase/discussions/29260

### 2.1 Timeline

- Docs: "Supabase is deprecating the anon and service_role keys in early 2027."
- The GitHub announcement says "Late 2026, TBC" for the delete of the legacy keys.
- Projects restored after 2025-11-01 do not get legacy keys again. Do not pause and restore the project.

### 2.2 Key mapping and roles

| Legacy key | Replace with | Postgres role |
|---|---|---|
| `anon` | Publishable key | `anon`, or `authenticated` when a user is signed in |
| `service_role` | Secret key | `service_role` (has `BYPASSRLS`) |

- RLS policies do not change. The publishable key has the same privileges as the `anon` key.
- User sign-in does not change. Users still get their own JWT from Supabase Auth.
- The API gateway checks the `apikey` header. Then it mints a short-lived JWT for the request.
  So `auth.role()` and the `role` claim keep the same values in Postgres.

### 2.3 Behavior changes that affect us

1. The new keys are short strings, not JWTs. Anything that verifies a key as a JWT fails.
2. Send the new keys on the `apikey` header. Do not send them as `Authorization: Bearer`.
   The migration guide says a key on the Bearer header can fail with `Invalid JWT`.
3. The `verify_jwt` platform check "only understands the legacy JWT-based keys". For a function
   that a service calls with a secret key, set `verify_jwt = false` and check the key in code.
4. Passing the `verify_jwt` check does not authenticate a caller that sends only an API key.
5. A secret key used from a browser gets HTTP 401. Supabase matches on the `User-Agent` header.
6. A project can have many secret keys, each with a name. Each key rotates on its own.
7. Public Realtime connections (no signed-in user) last a maximum of 24 hours.
8. `GET /rest/v1/` (the OpenAPI root) accepts only secret keys.
9. There is no automatic usage report for each caller. The Dashboard shows a "last used"
   indicator for the legacy keys.

### 2.4 Edge Function environment

| Variable | Content |
|---|---|
| `SUPABASE_PUBLISHABLE_KEYS` | JSON object of publishable keys, by name (`default`, ...) |
| `SUPABASE_SECRET_KEYS` | JSON object of secret keys, by name |
| `SUPABASE_JWKS` | JSON Web Key Set to verify user JWTs |
| `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` | Legacy keys. Still injected. |

Local development with the CLI uses a single key. `@supabase/server` also accepts
`SUPABASE_PUBLISHABLE_KEY` and `SUPABASE_SECRET_KEY` as a fallback.
`supabase start` and `supabase status` print the local publishable and secret keys.

Supabase recommends the `@supabase/server` SDK (`withSupabase({ auth: 'user' | 'secret' | ... })`).
Option 1 in the migration guide is a smaller change: read the key from `SUPABASE_SECRET_KEYS`.

### 2.5 Postgres callers (pg_cron, pg_net)

- Store the project URL and the secret key in Vault. Read them at call time.
- Send the secret key on the `apikey` header. Do not hard-code a key in SQL.
- Warning from the docs: pg_net writes the decrypted key to `net.http_request_queue` until it sends
  the request. Any role that can log in can read it there. Use a dedicated named key for cron.

### 2.6 Rollback

- Step 6 of the migration guide: "You can re-activate them if you find a client you missed,
  so this step is reversible."

### 2.7 JWT signing keys (separate, later)

- The JWT signing keys migration is separate and independent. It moves user access tokens off the
  shared JWT secret (to ES256 or RS256).
- To revoke the legacy JWT secret, you must disable `anon` and `service_role` first.
- Our code does not verify JWTs against the JWT secret (no `jose`, no `SUPABASE_JWT_SECRET`).
  So this step has low risk for us. Do it after the API key migration.

## 3. Inventory of legacy key use in this repository

Counts come from `grep` on branch `claude/exciting-wozniak-d5acv6` on 2026-12-11.

### 3.1 Frontend and native apps

| Location | Use |
|---|---|
| `src/integrations/supabase/client.ts:9-19` | Hard-coded production `anon` JWT as a fallback. Reads `VITE_SUPABASE_ANON_KEY`. |
| `src/lib/oauthConsentApi.ts:89` | Sends `apikey: SUPABASE_ANON_KEY`. |
| `.env` | `VITE_SUPABASE_PUBLISHABLE_KEY` holds the legacy `anon` JWT. `client.ts` does not read it. |
| Vercel project env | `VITE_SUPABASE_ANON_KEY` (per `.env.test` comment). |
| `ios/`, `android/`, `capacitor.config.ts` | Capacitor bundles `dist`. Each installed app version contains the `anon` key. |
| Realtime | 3 files call `.channel(`. Check that each runs with a signed-in user. |

### 3.2 Edge Functions (102 functions)

| Pattern | Count |
|---|---|
| `Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')` | 95 reads |
| `Deno.env.get('SUPABASE_ANON_KEY')` | 36 reads (37 files) |
| Receiver compares `Authorization` to `Bearer ${serviceRoleKey}` | `_shared/cronAuth.ts` (used by `shift-trade-reminders`), `trial-expiry-emails`, `bank-reauth-notices`, `send-push-notification`, `stripe-sync-transactions` |
| Caller sends `Authorization: Bearer <service_role>` with `fetch` | `send-time-off-notification`, `revel-connect`, `notify-pin-changed`, `send-shift-trade-notification`, `notify-schedule-unpublished`, `stripe-financial-connections-webhook` (4 calls) |
| Caller uses an admin client `functions.invoke` | `stripe-verify-connection-session` (2), `square-periodic-sync`, `clover-webhooks`, `square-oauth` (2), `clover-oauth`, `_shared/mcpShiftBatchTools.ts`, `_shared/mcpScheduleWriteTools.ts` |

Functions that a service calls today and that have `verify_jwt = true` (explicit or default).
Each one must change to `verify_jwt = false` and check the caller in code:

`square-sync-data`, `stripe-sync-transactions`, `stripe-refresh-balance`, `send-push-notification`,
`send-time-off-notification`, `notify-pin-changed`, `send-shift-trade-notification`,
`notify-schedule-unpublished`, `notify-shift-changed`, `clover-sync-data`,
`square-webhook-register`, `clover-webhook-register`, `revel-sync-data`,
`generate-weekly-brief-worker`.

Warning: when `verify_jwt` goes to `false`, the function loses the platform check for user calls.
Each of these functions must then check the user JWT in code (`auth.getUser` or `getClaims`).

### 3.3 Postgres (migrations)

| Pattern | Where |
|---|---|
| Cron job sends `Bearer ' \|\| current_setting('app.settings.service_role_key')` | `toast-bulk-sync`, `shift4-bulk-sync`, `sling-bulk-sync`, `trial-expiry-emails`, `focus-bulk-sync`, `focus-backfill-sync`, `revel-bulk-sync`, (`generate-weekly-briefs`, now unscheduled) |
| SQL function reads Vault secret `supabase_service_role_key` and sends Bearer | `process_weekly_brief_queue` (`20260217031454_*`), shift trade reminders (`20260925120000_*`), bank reauth notices (`20260926130000_*`), and the `20260217*` brief functions |
| Hard-coded production `anon` JWT in SQL | `trigger_square_periodic_sync` (`20251011012229_*`), `process_weekly_brief_queue` fallback (`20260217031454_*`) |
| Database Webhooks (`supabase_functions.http_request`) | None found in migrations. Check the Dashboard. |

Warning: migrations show intent, not the live state. Production cron jobs and Vault secrets can
differ. Section 4, Phase 0 has the production checks.

### 3.4 Tests, CI, local tools, docs

| Location | Use |
|---|---|
| `.github/workflows/unit-tests.yml:287,294` | Hard-coded local demo `anon` and `service_role` JWTs. |
| CLI versions | `unit-tests.yml` pins 2.65.5. `deploy-supabase.yml` pins 2.75.0. |
| `tests/helpers/supabase.ts`, `tests/helpers/e2e-service-role.ts` | Read `SUPABASE_ANON_KEY` and `SUPABASE_SERVICE_ROLE_KEY`. |
| 8 unit tests and 3 E2E specs | Use the legacy variable names. |
| `.env.test` | Local demo `anon` JWT. |
| `CLAUDE.md`, `.github/copilot-instructions.md`, `docs/` | Examples with `SUPABASE_SERVICE_ROLE_KEY`. |
| `supabase-js` | `^2.57.4` in `package.json`. Edge Functions import `@2`, `@2.57.4` and one `@2.45.0`. |

## 4. Migration phases

Each phase ships on its own and keeps the legacy keys working.
Phases 1 to 5 add a fallback to the legacy key. Phase 6 disables the legacy keys.
Phase 7 deletes the fallbacks. Every code phase goes through the `/dev` workflow.

### Phase 0: Prepare (no code change)

1. Create the new keys in Settings > API Keys. Keep the names `default`.
2. Create one more named secret key, `pg_cron`, for Postgres callers. Then a leak from
   `net.http_request_queue` forces only one rotation.
3. Check that `SUPABASE_PUBLISHABLE_KEYS` and `SUPABASE_SECRET_KEYS` show in Edge Functions > Secrets.
4. Run read-only checks on production (needs the `supabase-prod` MCP server):
   - `select jobname, schedule, command from cron.job;` Find each job that sends a key.
   - `select name from vault.secrets;` Confirm the name `supabase_service_role_key`.
   - `select current_setting('app.settings.service_role_key', true) is not null;`
   - `select * from supabase_functions.hooks;` Find Database Webhooks made in the Dashboard.
5. List each external system that holds a Supabase key: Vercel, GitHub Actions secrets,
   Zapier or other automations, partner scripts, and local scripts of team members.
6. Check how `supabase-js` 2.57.4 sends a publishable key. The migration guide warns that many
   clients also put the key on `Authorization: Bearer`. Upgrade to the latest 2.x if needed.
7. Check that CLI 2.65.5 and 2.75.0 print the new local keys in `supabase status -o env`.

### Phase 1: Shared key helpers in Edge Functions

1. Add `supabase/functions/_shared/supabaseKeys.ts` with no Deno imports (like `cronAuth.ts`),
   so the unit tests run it in Node:
   - `getSecretKey(name = 'default')` reads `SUPABASE_SECRET_KEYS[name]`. Then it falls back to
     `SUPABASE_SECRET_KEY`, then to `SUPABASE_SERVICE_ROLE_KEY`.
   - `getPublishableKey(name = 'default')`, the same pattern with the publishable variables.
   - Bad JSON or a missing key returns an empty string. It never logs a key value.
2. Add unit tests in `tests/unit/supabaseKeys.test.ts`.
3. Change the 95 secret reads and 36 publishable reads to the helpers. This is a mechanical change.
   Split it into batches by feature area (POS sync, Stripe, notifications, AI, MCP).

### Phase 2: Service-to-service auth in Edge Functions

This phase has the highest risk. A mistake here opens a function or breaks a sync.

1. Add `supabase/functions/_shared/serviceAuth.ts`:
   - `isServiceCaller(req)` returns true when the `apikey` header matches any secret key
     (timing-safe compare, like `cronAuth.ts`).
   - During the transition it also accepts `Authorization: Bearer <SUPABASE_SERVICE_ROLE_KEY>`.
   - Delete `isServiceRoleBearer` after Phase 7.
2. Change the 5 receivers in section 3.2 to use `isServiceCaller`.
3. Change each caller in section 3.2 to send `apikey: <secret key>` and no service Bearer.
   For `functions.invoke` on an admin client, check the headers that `supabase-js` sends.
4. For the 14 functions in section 3.2 with `verify_jwt = true`: set `verify_jwt = false`.
   Then add an explicit check: accept a valid user JWT or `isServiceCaller(req)`. Reject all else.
5. Add a unit test for each changed receiver: no header gives 401, a user JWT works,
   a secret key on `apikey` works, the publishable key gives 401.
6. Run the `security-reviewer` agent on this phase. Each `verify_jwt` change is an auth change.

Decision: use our own small helpers (Option 1), not `@supabase/server`, for this migration.
The helpers keep the diff small across 102 functions and keep the current handler shape.
Try `withSupabase` on one new function later, and adopt it for new work if it fits.

### Phase 3: Postgres callers

1. Add Vault secrets `project_url` and `pg_cron_secret_key` (the `pg_cron` key from Phase 0).
   Do this in the Dashboard or with SQL. Do not put the key value in a migration file.
2. Write one migration that schedules again each cron job in section 3.3 with the same job name.
   Each job sends `apikey` from Vault, with no `Authorization` header.
3. Change the SQL functions that read `supabase_service_role_key` to send `apikey` from
   `pg_cron_secret_key`.
4. Delete the hard-coded `anon` JWT from `trigger_square_periodic_sync` and from
   `process_weekly_brief_queue`.
5. Phase 2 must be live first. The receivers must accept `apikey` before the cron jobs send it.
6. Add pgTAP tests in `supabase/tests/`:
   - No `cron.job.command` contains `eyJ` or `service_role_key`.
   - The changed SQL functions build an `apikey` header.
7. After deploy, check `net._http_response` for status codes other than 2xx for each job.

### Phase 4: Frontend and native apps

1. Change `src/integrations/supabase/client.ts` to read `VITE_SUPABASE_PUBLISHABLE_KEY`.
   Keep `VITE_SUPABASE_ANON_KEY` as a fallback until Phase 7.
2. Change the hard-coded production fallback to the new publishable key.
   A publishable key is safe in source code.
3. Rename `SUPABASE_ANON_KEY` in `src/lib/oauthConsentApi.ts` to `SUPABASE_PUBLISHABLE_KEY`.
4. Set `VITE_SUPABASE_PUBLISHABLE_KEY` in Vercel for production and preview environments.
5. Release new iOS and Android builds with the publishable key.
   Warning: old app versions keep the `anon` key. They stop working when Phase 6 disables it.
   Plan a forced update, or keep the legacy keys on until old versions age out.
6. Check the 3 Realtime channel users. Each must run with a signed-in session, or it hits the
   24-hour limit for public connections. Check the kiosk mode in particular.

### Phase 5: Tests, CI, local development, docs

1. In `.github/workflows/unit-tests.yml`, delete the hard-coded demo JWTs. Read the keys from
   `supabase status -o env` after `supabase start`.
2. Change `tests/helpers/supabase.ts` and `tests/helpers/e2e-service-role.ts` to read
   `SUPABASE_PUBLISHABLE_KEY` and `SUPABASE_SECRET_KEY`, with the legacy names as a fallback.
3. Change `.env.example`, `.env.test`, `CLAUDE.md`, `.github/copilot-instructions.md`,
   and `docs/` to use the new names and the `apikey` header.
4. Upgrade the CLI pins in CI if Phase 0, step 7 shows that they do not print the new keys.

### Phase 6: Cutover

1. Wait until the Dashboard "last used" indicators show no use of `anon` and `service_role`
   for 7 days. Also confirm the native app adoption target from Phase 4.
2. Disable the legacy keys in Settings > API Keys at a low-traffic time.
3. Monitor for 48 hours:
   - Edge Function logs: 401 responses and `Invalid JWT` errors.
   - `net._http_response`: status codes for each cron job.
   - Sync freshness: `last_sync_time` on POS connections, `rollup_source_watermark` on
     `toast_connections`.
   - PostHog errors and support tickets.
4. Rollback: re-activate the legacy keys in the Dashboard. All fallbacks from Phases 1 to 5
   are still in the code, so the old paths work again at once.

### Phase 7: Clean up

1. Delete the legacy fallbacks from `supabaseKeys.ts`, `serviceAuth.ts`, `client.ts`, and the test
   helpers.
2. Delete `isServiceRoleBearer` from `_shared/cronAuth.ts`.
3. Delete the Vault secret `supabase_service_role_key` and the `app.settings.service_role_key` setting.
4. Add a lint or CI check that fails on `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_ANON_KEY`,
   or `eyJhbGci` in `src/`, `supabase/functions/`, and new migrations.

### Phase 8 (later, optional): JWT signing keys

Move to asymmetric JWT signing keys (ES256) after Phase 7. Follow
https://supabase.com/docs/guides/auth/signing-keys. Our code does not verify JWTs with the shared
secret, so the expected code change is small.

## 5. Proposed schedule

| Week of | Work |
|---|---|
| 2026-12-14 | Phase 0. Phase 1. |
| 2026-12-21 | Phase 2 (with security review). |
| 2026-12-28 | Phase 3. Phase 4 web. Submit native app builds. |
| 2027-01-04 | Phase 5. Monitor "last used" indicators. |
| 2027-01-18 | Phase 6 cutover, if the indicators show no use and the app adoption is enough. |
| 2027-02-01 | Phase 7. |

## 6. Risks

| Risk | Effect | Control |
|---|---|---|
| A cron job sends a key that its receiver does not accept | POS syncs or emails stop without an alert | Phase 2 before Phase 3. Check `net._http_response` after each deploy. |
| A function changes to `verify_jwt = false` without an in-code check | Anyone can call it | Unit test per function. Security review in Phase 2. |
| Old native app versions keep the `anon` key | App stops working after Phase 6 | Forced update, or hold Phase 6. |
| An external system holds a legacy key | Integration fails after Phase 6 | Phase 0, step 5. "Last used" indicators. Rollback in Phase 6. |
| Supabase deletes legacy keys before our cutover | Outage | Start now. Phases 1 to 4 already make most callers independent of legacy keys. |
| A secret key leaks from `net.http_request_queue` or logs | Full data access | Dedicated `pg_cron` key. Never log key values. |

## 7. Open questions

1. Which external systems hold a Supabase `anon` or `service_role` key today?
2. Can we force an update of the iOS and Android apps? What adoption is enough for Phase 6?
3. Can someone with `supabase-prod` access run the Phase 0 production checks?
4. Do you accept Option 1 (own helpers) instead of `@supabase/server` for this migration?
