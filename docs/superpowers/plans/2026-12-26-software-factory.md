# Software Factory Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the `factory` skill and its controls, then release the punch reminders to all restaurants with them.

**Architecture:** A `factory-gate` check on GitHub decides if Claude can merge a PR without the owner. Release steps are small migrations on `feature_releases`, and each `on` step needs a gate result file. Grafana checks the health endpoint and holds the SLO. The `factory` skill calls the present skills in order and keeps its state on disk.

**Tech Stack:** Node 20 ESM scripts, Vitest, GitHub Actions, Supabase Postgres, Grafana Cloud (Synthetic Monitoring, SLO, Alerting), Claude Code skills.

**Spec:** `docs/superpowers/specs/2026-12-24-punch-reminders-design.md`, sections 6.3, 7, 8 and 9.

## Global Constraints

- Write all text in STE-aligned English (`docs/STE100_STYLE.md`).
- [toyiyo/nimble-pnl#936](https://github.com/toyiyo/nimble-pnl/pull/936) must be in production before any mode change.
- Each new migration has a timestamp later than `20261227120000`.
- Feature key: `punch_reminders`. Modes: `off`, `record`, `on`.
- SLO: 99% of checks pass in 28 days. One alert after 10 minutes of failure. Use the existing contact point.
- Gates for `record` and `first`: a window of 24 hours or more, 5 records or more, health 99% or more, 0 wrong reminders, 20 rows or fewer in one run for one restaurant. A gate counts evidence. It does not wait for a fixed number of days.
- Production access is read-only. A mode change goes through a migration in a PR, never through direct SQL.
- The repository is public. A gate file holds counts, times and ids only. It holds no person, email or restaurant name.
- `dev-tools` scripts use exit codes 0 (pass), 1 (fail), 2 (usage error).
- Do not run code from a PR head in a `pull_request_target` workflow.

## Owner decisions

Claude stops for these items only. Claude asks one time for each item, before the step that needs it.

| Decision | Before |
|---|---|
| The first merge by Claude | Task 4, step 5 |
| Branch rules for `main`: checks become mandatory, `factory-gate` replaces the human review for a PR that obeys the rules | The second merge by Claude |
| A test employee and test shifts on the demo restaurant (`restaurants.demo` in the release file), with the owner's email and phone | Task 7, step 3 |
| Any Grafana or cloud session cost above the present plan | Task 3 or Task 4 |

## Review Focus

1. A migration hides a data change in a comment, a string or a `DO` block. The gate must fail it. (Task 1)
2. A PR changes `factory-gate` or a workflow to make itself pass. The gate must fail it. (Task 1)
3. The health check stops and sends no data. The alert must fire, not stay green. (Task 3)
4. A gate result is old, or belongs to another feature or step. The gate must fail it. (Task 1)
5. A run stops after a commit and before its ledger line. The next run must check the commit and must not build the task again. (Task 6)

## File Structure

| File | Responsibility |
|---|---|
| `dev-tools/lib/sql-statements.mjs` | Divide SQL text into statements |
| `dev-tools/factory-gate.mjs` | Decide pass or fail for one PR diff |
| `.github/workflows/factory-gate.yml` | Run the gate from `main` on each PR |
| `docs/factory/queries/punch-reminders-replay.sql` | Replay of the rules on past data |
| `docs/factory/queries/punch-reminders-gate.sql` | Counts for each release gate |
| `dev-tools/factory-gate-result.mjs` | Make and check a gate result file |
| `docs/factory/gates/punch_reminders/<step>.json` | Gate results, one file for each step |
| `docs/factory/releases/punch_reminders.json` | Current release step and its start time |
| `ops/grafana/punch-reminders/` | Check, SLO and alert definitions |
| `dev-tools/factory-next.mjs` | Print the next open task or release step |
| `.claude/skills/factory/SKILL.md` | The factory: stages, merge rules, stops |
| `.claude/skills/factory/outcome-contract.md` | One-page outcome template |

---

### Task 1: The `factory-gate` check

**Files:**
- Create: `dev-tools/lib/sql-statements.mjs`, `dev-tools/factory-gate.mjs`, `.github/workflows/factory-gate.yml`
- Test: `tests/unit/sqlStatements.test.ts`, `tests/unit/factoryGate.test.ts`, `tests/unit/factoryGateWorkflow.test.ts`

**Interfaces:**
- Consumes: `git`, `mergeBase`, `parseNameStatus`, `runCli` from `dev-tools/lint-git.mjs`.
- Produces: `splitStatements(sql: string): string[]` (throws on text with no end quote); `checkMigration(sql: string): { problems: string[], modeChanges: ModeChange[] }`; `checkGateResult(result: unknown, change: ModeChange, now: Date): string[]`; `evaluate({ files, readBase, readHead, now }): { ok: boolean, problems: string[] }`.
- `ModeChange = { feature: string, restaurantId: string | null, mode: 'off' | 'record' | 'on' }`.
- CLI: `node dev-tools/factory-gate.mjs --base <ref> --head <ref>`.

**Decision:** the gate uses an allow list. A statement that is not on the list fails, and the PR waits for the owner. The list is:
- `CREATE TABLE`, `CREATE [UNIQUE] INDEX`, `CREATE FUNCTION` without `OR REPLACE`, `COMMENT ON`
- `ALTER TABLE … ADD COLUMN`, `ALTER TABLE … ENABLE ROW LEVEL SECURITY`
- `REVOKE …`, `GRANT … TO service_role`, `BEGIN`, `COMMIT`
- The two mode-change statements below, and no other text that names `feature_releases`:

```sql
INSERT INTO public.feature_releases (feature_key, restaurant_id, mode)
VALUES ('punch_reminders', NULL, 'record')
ON CONFLICT (feature_key) WHERE restaurant_id IS NULL
DO UPDATE SET mode = EXCLUDED.mode, updated_at = now();

INSERT INTO public.feature_releases (feature_key, restaurant_id, mode)
VALUES ('punch_reminders', '00000000-0000-0000-0000-000000000000', 'on')
ON CONFLICT (feature_key, restaurant_id)
DO UPDATE SET mode = EXCLUDED.mode, updated_at = now();
```

**Protected paths** (a change to one of them fails):
- `.github/**`, `dev-tools/factory-gate.mjs`, `dev-tools/factory-gate-result.mjs`, `dev-tools/lib/sql-statements.mjs`, `dev-tools/lint-git.mjs`, `.claude/skills/factory/**`, `.claude/settings*.json`
- Money: `supabase/functions/stripe-*/**`, `supabase/functions/process-bank-statement/**`, `supabase/functions/bank-reauth-notices/**`, `src/hooks/useSubscription.ts`, `src/lib/subscriptionPlans.ts`
- Access: `supabase/functions/{accept-invitation,send-team-invitation,signup-with-invitation,validate-invitation}/**`, `supabase/functions/*-oauth/**`, `src/lib/permissions/**`, `**/restaurantPermissions.ts`, `**/usePermissions.ts`, `**/useAssignRole.ts`, `**/useRoles.ts`
- Payroll: `src/utils/payroll*.ts`, `src/lib/payrollImport/**`, `**/compensationCalculations.ts`, `src/hooks/usePayroll*`, `src/utils/tip*.ts`, `src/hooks/use*Tip*`
- The source of the evidence: `supabase/functions/_shared/factoryGateReport.ts`, `supabase/functions/factory-gate-report/**`, `supabase/functions/_shared/cronAuth.ts`, `supabase/functions/punch-reminders-health/**`, `ops/grafana/**`

- [ ] **Step 1: Write the failing tests for `splitStatements`**

| Test name | Input | Expected |
|---|---|---|
| `ignores a semicolon in a string` | `SELECT 'a;b'; SELECT 1;` | 2 statements |
| `ignores a semicolon in a dollar body` | a function with `$fn$ … ; … $fn$` | 1 statement |
| `deletes comments` | `/* a /* b */ c */ DROP TABLE x;` and `-- note` | `DROP TABLE x` |
| `handles an escape string` | `SELECT E'it\'s; ok';` | 1 statement |
| `throws when a quote has no end` | `SELECT 'abc` | throws |

- [ ] **Step 2: Write the failing tests for the gate**

| Test name | Expected |
|---|---|
| `passes an additive migration` (new table, index, RLS) | ok |
| `fails` for each of `DROP TABLE`, `DELETE FROM`, `UPDATE`, `TRUNCATE`, `DO $$ … $$`, `CREATE OR REPLACE FUNCTION`, `CREATE POLICY`, `GRANT … TO authenticated` | the problem names the file and the statement start |
| `fails a changed, renamed or deleted old migration` | fail |
| `passes a mode change to record or off with no gate file` | ok |
| `fails a mode change to on with no gate file` | fail |
| `passes the demo restaurant with no gate file` (the release file at the base commit names it) | ok |
| `fails the demo restaurant when only the PR head names it` | fail |
| `fails a change to the demo or first restaurant in a release file that exists at the base` | fail |
| `fails the first restaurant when the record or the demo result is missing` (one row for each) | fail |
| `fails a mode-change statement in a different form` (for example a subquery) | fail |
| `fails each protected path` (one row for each pattern) | fail |
| `fails when a protected file is renamed` (old path matches) | fail |
| `passes a docs-only PR` | ok |

- [ ] **Step 3: Write the failing tests for `checkGateResult`**

The file is `docs/factory/gates/<feature>/<step>.json` with these exact fields:

```json
{
  "feature": "punch_reminders",
  "step": "record",
  "restaurant_id": null,
  "checked_at": "2027-01-02T15:00:00Z",
  "window_start": "2027-01-01T15:00:00Z",
  "window_end": "2027-01-02T15:00:00Z",
  "records": 7,
  "wrong": 0,
  "not_known": 1,
  "no_channel": 0,
  "sent": 0,
  "max_rows_in_run": 3,
  "health_percent": 99.9,
  "secrets_ok": true
}
```

The release file `docs/factory/releases/<feature>.json` gives the restaurant for the `demo` and `first` steps. The gate reads this file from the base commit, never from the PR head. The gate needs these results before a change to `on`:

| Change to `on` for | Needs the passed result of step |
|---|---|
| The `demo` restaurant | None. The demo runs at the same time as `record` |
| The `first` restaurant | `record` and `demo` |
| The null row | `first` |

Fail when: a field is missing or has the wrong type; `feature` or `step` is different; `checked_at` is more than 48 hours old or later than now; `wrong` is not 0; `max_rows_in_run` is more than 20; `secrets_ok` is not true. For `record` and `first`, also fail when the window is less than 24 hours, `health_percent` is less than 99, or `records` is less than 5. For `demo`, fail when `records` is not 3, `sent` is not 3 or `no_channel` is not 0. `sent` can be missing in the other steps only. Write one test for each condition, plus one test that passes for each step.

- [ ] **Step 4: Run the tests**

Run: `npx vitest run tests/unit/sqlStatements.test.ts tests/unit/factoryGate.test.ts`
Expected: FAIL, the modules do not exist.

- [ ] **Step 5: Implement the two modules**

Read the head files with `git show <head>:<path>`. An error in the script is a fail, never a pass.

- [ ] **Step 6: Run the tests again**

Expected: PASS.

- [ ] **Step 7: Write the failing workflow test, then the workflow**

`factoryGateWorkflow.test.ts` reads the YAML and asserts: the trigger is `pull_request_target` on `main`; `permissions` is `contents: read` only; the checkout has no `ref` and has `persist-credentials: false`; no step runs `npm`, `npx` or a file from the head; `timeout-minutes` is set. The head comes from `git fetch origin refs/pull/<number>/head`. Pass the PR number through `env`, not in the script text. The job name is `factory-gate`.

- [ ] **Step 8: Run the three files, then `npm run lint` and `npm run typecheck`**

Expected: PASS, 0 errors.

- [ ] **Step 9: Commit** `feat(factory): add the factory-gate check`

### Task 2: Replay and gate queries for the punch reminders

**Files:**
- Create: `docs/factory/queries/punch-reminders-replay.sql`, `docs/factory/queries/punch-reminders-gate.sql`, `dev-tools/factory-gate-result.mjs`
- Test: `supabase/tests/81_punch_reminder_gate_queries.test.sql`, `tests/unit/factoryGateResult.test.ts`

**Interfaces:**
- Consumes: `checkGateResult` from Task 1.
- Produces: `buildGateResult({ feature, step, restaurantId, counts, healthPercent, secretsOk, now }): GateResult`. CLI: `node dev-tools/factory-gate-result.mjs --step <step> --counts <file>` writes the JSON file, and exits 1 when `checkGateResult` finds a problem.

**Facts:** the production role can read the tables. It cannot run `punch_reminder_due` or `punch_reminder_health`. So the replay file holds the body of `punch_reminder_due` inline and steps through each 5 minutes of the window.

**"Wrong"** means: a kiosk punch from the offline queue shows that the person had already punched before the reminder. A manager entry or a late punch does not prove it. A manager entry for a punch that the person could not make counts as `not_known`.

- [ ] **Step 1: Find how a late kiosk punch is stored**

Read the kiosk offline queue code and the `time_punches` columns. Write the exact condition in a comment at the top of the replay file. If the table cannot show it, stop this step and record a ruling: list each candidate as `not_known`.

- [ ] **Step 2: Write the failing pgTAP file**

Load each query through `PREPARE`. Seed one restaurant and assert:
- `replay gives the same rows as punch_reminder_due` for 3 times in the window
- `an offline kiosk punch before the reminder counts as wrong`
- `a manager entry does not count as wrong`
- `21 rows in one 5 minute run gives max_rows_in_run 21`
- `no_channel rows are counted`

- [ ] **Step 3: Run it in the test database**

Run: `bash /private/tmp/claude-502/s/355533017185/scratchpad/db.sh`, or make a new test database when the script does not exist.
Expected: FAIL, the query files are empty.

- [ ] **Step 4: Write the two queries.** The gate query uses `date_bin('5 minutes', claimed_at, TIMESTAMPTZ '2000-01-01')` for a run, as in spec section 7.

- [ ] **Step 5: Run pgTAP again.** Expected: PASS.

- [ ] **Step 6: Write the failing test for `buildGateResult`, then the script**

Assert: the output passes `checkGateResult` for good counts; the CLI exits 1 for `wrong: 1`; the output has no field other than the fields of Task 1.

- [ ] **Step 7: Run the replay on production, read-only, for the last 24 days**

Expected: 0 wrong. Save counts only in `docs/factory/gates/punch_reminders/replay.json`. Show the `not_known` list to the owner in chat, not in the repository.

- [ ] **Step 8: Commit** `feat(factory): add the replay and gate queries for punch reminders`

### Task 3: Grafana check, SLO and alert

**Files:**
- Create: `ops/grafana/punch-reminders/check.json`, `slo.yaml`, `alert.yaml`, `README.md`
- Test: `tests/unit/grafanaPunchReminders.test.ts`

**Interfaces:**
- Produces: job label `punch-reminders-health`, which the gate query for `health_percent` uses.

- [ ] **Step 1: Write the failing test**

Assert: the check URL ends with `/functions/v1/punch-reminders-health`; the check passes only for status 200; the frequency is 60 s from 2 probes; the SLO objective is `0.99` and the window is `28d`; the alert waits `10m`; the no-data state of the alert is `Alerting`; no file holds a token.

- [ ] **Step 2: Run it.** Expected: FAIL, the files do not exist.

- [ ] **Step 3: Write the definitions**

SLO ratio: `probe_all_success_sum` divided by `probe_all_success_count`, both with `job="punch-reminders-health"`, on data source `grafanacloud-prom`. Read one real series after step 5 and fix the names if they are different.

- [ ] **Step 4: Check the present monthly allowance for checks.** Two probes at 60 s make about 86,400 runs each month. If this costs money, use 1 probe or ask the owner.

- [ ] **Step 5: Create the check**

Try the plugin API of `grafana-synthetic-monitoring-app`, then the data source `ef5jmhsdpqcqoa`. If both refuse, give the owner the exact values to create this one check by hand. Do not go around a refusal.

- [ ] **Step 6: Push the SLO:** `gcx slo definitions push --dry-run`, then without `--dry-run`. Then create the alert.

- [ ] **Step 7: Prove the alert**

Point a temporary copy of the check at a URL that gives 503. Expected: the alert fires after 10 minutes at the existing contact point. Then delete the temporary copy.

- [ ] **Step 8: Commit** `feat(factory): add the punch reminder check, SLO and alert`

**Decision on the rate limit (spec 9):** add none now. The 30 s cache limits the database load. If the function shows more than 10 calls a second, open a task.

### Task 4: Release control

**Files:**
- Create: `docs/factory/releases/punch_reminders.json`, `docs/factory/releases/README.md`, one migration `supabase/migrations/<timestamp>_punch_reminders_record.sql`
- Test: `tests/unit/factoryRelease.test.ts`

**Interfaces:**
- Consumes: the mode-change form from Task 1 and the gate files from Task 2.
- Produces: the release file `{ feature, step: 'replay'|'record'|'demo'|'first'|'all'|'done', started_at, restaurants: { demo, first }, history: [{ step, started_at, ended_at, result }] }`.

- [ ] **Step 1: Write the failing test:** the release file has the shape above; each step has its gate file when it is in `history` with `result: 'passed'`; the migration passes `checkMigration`.

- [ ] **Step 2: Write the release file, the README and the `record` migration.** The README has the rollback statement: the same upsert with mode `off`.

- [ ] **Step 3: Run the test.** Expected: PASS.

- [ ] **Step 4: Check the access of a cloud session**

Start one cloud session that runs one read-only `SELECT count(*) FROM punch_reminders`. If it has no Supabase access, build the fallback: a report endpoint that needs a secret and returns counts only. Add its tests in this task.

- [ ] **Step 5: Open the PR and ask the owner for the first merge.** After the merge, check that production has the row and that a `recorded` row appears.

- [ ] **Step 6: Create the scheduled cloud session**

It runs each day. It reads the release file, runs the gate query, and writes the gate file. When the gate passes, it opens the next mode-change PR. When a gate fails, it opens a PR that sets the mode to `off` and tells the owner. It merges only under the merge rules of Task 5.

- [ ] **Step 7: Commit** `feat(factory): add the release file and start record mode`

### Task 5: The `factory` skill

**Files:**
- Create: `.claude/skills/factory/SKILL.md`, `.claude/skills/factory/outcome-contract.md`
- Modify: `.claude/skills/development-workflow/SKILL.md` (section 9a.1: link to the merge rules)
- Test: `tests/unit/factorySkill.test.ts`

- [ ] **Step 1: Write the failing test:** the skill has a valid `name: factory` and a `description`; each skill that it names exists in the repository or is a known plugin skill; it has 250 lines or fewer; it names the 7 stages in order; `development-workflow` links to it.

- [ ] **Step 2: Write the skill with these stages**

| Stage | Calls | Ends when |
|---|---|---|
| 1 Outcome contract | `superpowers:brainstorming`, `outcome-contract.md` | The owner approves the page |
| 2 Build | `dev`, `run-tla`, `qa`, plus the business logic and UX check | All checks are green |
| 3 Merge | Merge rules | The code is in production, mode `off` |
| 4 Release control | Release file, mode-change migration | The mode is `record` |
| 5 Proof | Health endpoint, SLO, alert | The alert fired one time in a test |
| 6 Gates | Scheduled cloud session | The null row is `on` |
| 7 Demo and lessons | `/dev` retrospective, demo page | The owner has the page |

- [ ] **Step 3: Write the merge rules exactly**

Claude merges only when all checks are green, all review threads are closed, the migration only adds, and the new behavior is `off`. Claude asks the owner about anything that deletes data, changes money, payroll or access rules, or costs money. Until the owner approves the rules for `main`, Claude asks before each merge. Claude never uses an administrator bypass.

- [ ] **Step 4: Write the business logic and UX check.** Four questions with evidence: Does production data show the problem? What does the person get in the worst case? Can a manager stop it immediately? Does each message or screen say what to do next?

- [ ] **Step 5: Write the outcome template:** who, what changes for them, start value, target, SLO, gates, what must not happen, owner decisions. Maximum one page.

- [ ] **Step 6: Run the test.** Expected: PASS. **Commit** `feat(factory): add the factory skill`

### Task 6: Continue without the owner

**Files:**
- Create: `dev-tools/factory-next.mjs`
- Modify: `.claude/skills/factory/SKILL.md`, `dev-tools/codex-adversarial-review.sh`
- Test: `tests/unit/factoryNext.test.ts`, `tests/unit/codexAdversarialReview.test.ts`

**Interfaces:**
- Produces: `nextStep({ plan, ledger, commits, release }): { kind: 'task'|'check'|'release'|'done', id: string, text: string }`. CLI: `node dev-tools/factory-next.mjs --plan <file> --ledger <file>`.

- [ ] **Step 1: Write the failing tests for `nextStep`**

- `gives the first task with no complete line`
- `gives kind check when commits exist after the last complete line` (Review Focus 5)
- `gives the release step when all tasks are complete`
- `gives done when the release step is done`
- `exits 2 when the ledger names another plan`

- [ ] **Step 2: Run, implement, run.** Expected: FAIL, then PASS.

- [ ] **Step 3: Add the rule to the skill:** after a start, a compaction or a crash, run `factory-next` first and do the step that it prints. Do not ask the owner to continue. Push each fix immediately.

- [ ] **Step 4: Write the failing tests for the Codex script**

Put a stub `codex` first on `PATH`. Assert: when the stub exits 1, the script exits with an error, prints `no review`, and leaves no `codex-review-output.md`; an old output file does not stay; when the stub succeeds, the file holds its output; when the stub gives no output, the result is `no review`.

- [ ] **Step 5: Fix the script:** write to a temporary file and move it only after success. Run the tests. Expected: PASS.

- [ ] **Step 6: Do the live test**

Give a fresh agent a plan with 2 small tasks in a temporary worktree. Stop it in the middle of task 2. Start a new agent with the text "Use the factory skill" and the plan path only. Expected: it completes task 2, does not build task 1 again, and asks nothing. Record the result in the ledger.

- [ ] **Step 7: Commit** `feat(factory): continue a stopped run from disk`

### Task 7: Release the punch reminders and show the result

**Files:**
- Create: one migration for each mode change, one gate file for each step, `docs/factory/demos/punch-reminders.md`
- Modify: `docs/factory/releases/punch_reminders.json`, `memory/lessons.md`

- [ ] **Step 1: Review and PR for Tasks 1 to 6.** Do one review of the full branch with a fresh reviewer. Fix the important findings. Open the PR.

- [ ] **Step 2: Gate for `record`.** Run the replay on the day of the change. When the window is 24 hours or more with 5 records or more, run Task 2 and save the result. Check that the production secrets for email and push exist. Read names only, never values.

- [ ] **Step 3: Demo on the demo restaurant, at the same time as step 2.** Ask the owner for the test employee first. Set `on` for the demo restaurant only. Expected: each of the 3 messages arrives one time with the correct text. Save the `demo` result with `records: 3`.

- [ ] **Step 4: First restaurant.** Set `on` when the `record` and `demo` results pass. When the window is 24 hours or more with 5 records or more, save the `first` result.

- [ ] **Step 5: All restaurants.** Set `on` for the null row. Set the release step to `done` when the mode is on and the health check is green. The daily session continues to check. A failed SLO or a wrong reminder sets the mode to `off`.

- [ ] **Step 6: Write the demo page.** Show the outcome measure: clock-outs entered more than 2 hours late each week. The start value is 15 in the 24 days from 2026-12-01. Show the SLO, the 3 messages and the `not_known` count.

- [ ] **Step 7: Write the lessons, list all rulings and deferred minors, and delete the workspace and the test container.**

---

## Limits of version 1

- The gate reads the gate file, and Claude writes that file. The gate finds a missing, old or failed result. It does not find a false one. The queries are in the repository, so a person can run them again.
- The allow list is strict. A PR that replaces a function or adds a policy waits for the owner.
- The release takes about 2 to 4 days after the code is in production. Production gives about 7 reminders each day. This short time gives less proof of rare cases, for example a late punch from the offline queue. The daily check, the alert and the change to `off` cover these cases.

## Spec coverage

| Spec | Task |
|---|---|
| 6.3 Check, SLO, alert | 3 |
| 6.3 Outcome measure | 7 |
| 7 Replay, gates, storm query | 2 |
| 7 Mode steps, rollback | 1, 4, 7 |
| 8 Skill, merge rules, lessons | 5, 6, 7 |
| 8 `factory-gate` | 1 |
| 8 Cloud access, scheduled session | 4 |
| 8 Continue without the owner | 6 |
| 8 Owner steps | Owner decisions |
| 9 Grafana route, rate limit | 3 |
