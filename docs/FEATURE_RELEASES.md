# How we release a feature

A new feature that can do harm does not go to all restaurants at once. We put it
behind a mode, start small, and measure each step. This page explains the flow.
The process has the name "factory".

Use this flow for a feature that acts without a person. Examples: it sends messages, or
it records money. A small fix or a new screen uses the usual pull request only.

## The three modes

The table `feature_releases` holds the mode of each feature. This product is open source, and each
install has its own database. Thus each install has its own modes and its own trial restaurants. The
repository holds none of them.

| Mode | What the feature does |
|------|-----------------------|
| `off` | Nothing. No row in the table also means `off`. |
| `record` | It writes what it would do. It sends nothing and changes no books. |
| `on` | It does the work. |

A row can be for one restaurant or for all restaurants (`restaurant_id` is null). The row of one
restaurant wins. The SQL function `feature_release_mode(key, restaurant_id)` gives the result.

This mode is not the plan of a subscription and not a setting of a manager. A
feature can also have a setting, so that a manager can stop it.

## The flow

```mermaid
flowchart TD
    A["1. Outcome page<br/>What gets better for people?"] -->|"Owner approves"| B["2. Build and test"]
    B --> C["3. Merge with the mode OFF<br/>No restaurant sees a change"]
    C --> D["4. RECORD<br/>The feature writes what it would do"]
    D --> E["5. DEMO restaurant ON<br/>3 invented cases"]
    D --> G{"Gate 1<br/>Are the RECORD and<br/>DEMO results good?"}
    E --> G
    G -->|"Yes, operator sets on"| F["6. FIRST restaurant ON"]
    F --> H{"Gate 2<br/>Is the FIRST<br/>result good?"}
    H -->|"Yes, operator sets on"| I["7. ALL restaurants ON<br/>in this install"]
    I --> M["8. One migration<br/>ON for each other install"]
    I --> J["Daily check"]
    G -->|"Wrong result"| X["Mode OFF<br/>Fix the cause, start the step again"]
    H -->|"Wrong result"| X
    J -->|"Wrong result"| X
```

`record` and the demo run at the same time. If a gate has too few cases, we wait and
measure again. We do not turn the feature off for that.

## What a gate measures

| Measure | `record` | Demo | First restaurant |
|---------|----------|------|------------------|
| Time | 24 hours or more | No minimum | 24 hours or more |
| Cases | 5 or more | Exactly 3 | 5 or more |
| Wrong cases | 0 | 0 | 0 |
| Cases in one run | 20 or fewer | 20 or fewer | 20 or fewer |
| Health check in the monitor | 99% or more | Not measured | 99% or more |

The database reads the counts at the time of the change. The counts start at the time of the mode change
(`updated_at`). The same mode again does not change this time. A person does not type a count or a start time.

A change from `on` to `off` ends a step. The old proof does not count after it, also not for a new first
restaurant. A stop of the demo makes only the demo result old. A new record or a new demo makes the result of
the first restaurant old.

## The operator

The operator is the person who controls the database of the install. These functions need the service role.
Run them in the SQL editor.

```sql
-- 1. Choose the two trial restaurants, one time for each feature.
SELECT set_feature_trial('<feature>', 'demo', '<restaurant id>');
SELECT set_feature_trial('<feature>', 'first', '<restaurant id>');

-- 2. Start the record, and turn the demo on.
SELECT set_feature_mode('<feature>', '<first restaurant id>', 'record', '<reason>');
SELECT set_feature_mode('<feature>', '<demo restaurant id>', 'on', '<reason>');

-- 3. Read the gates. This changes nothing.
SELECT feature_gate('<feature>', 'record', '{"health_percent": 100, "secrets_ok": true}');
SELECT feature_gate('<feature>', 'demo', '{"secrets_ok": true}');

-- 4. Turn the first restaurant on, then all restaurants (null).
SELECT set_feature_mode('<feature>', '<first restaurant id>', 'on', '<reason>', '{"health_percent": 100, "secrets_ok": true}');
SELECT set_feature_mode('<feature>', NULL, 'on', '<reason>', '{"health_percent": 100, "secrets_ok": true}');
```

**Warning:** the demo gets the feature with no earlier proof. Use a restaurant with invented data only.

`set_feature_mode` checks the gate and changes the mode in one transaction. If the gate does not pass, it
gives the reasons and changes nothing.

| Change | Condition |
|--------|-----------|
| `off`, for one or for all restaurants | None. A stop needs no gate and no reason |
| `record` | The first restaurant, or all restaurants |
| `on`, demo restaurant | None |
| `on`, first restaurant | The gates of `record` and of the demo pass |
| `on`, all restaurants | The gate of the first restaurant passes. For a released feature in an install with no trial: none |
| `on`, one restaurant, while the feature is `on` for all | None. The restaurant ends its own stop |
| `on` or `record`, a different restaurant | Not possible |

- `health_percent` is the value of the monitor for the time of the step. `secrets_ok` comes from the report
  endpoint. The database cannot read these two values, so the operator gives them. Do not write a value
  that you did not read.
- `on` for all also gives `on` to each restaurant with `record`. A restaurant with `off` keeps `off`.
- When a restaurant ends its own stop, it follows the row for all again. A later `off` for all stops it too.
  A trial restaurant always keeps its own row, so stop it with its own call.
- `off` for all does not change a restaurant with its own row. The result gives the number of rows that are
  not off (`rows_not_off`).
- Each change makes one row in `feature_mode_log`: the modes, the time, the reason and the counts of the
  gate. Write no person and no restaurant name in the reason.
- A direct write to `feature_releases` is possible for a person with the service role. It also makes a log
  row with the reason `Direct write`, but no gate checks it. Do not use it for `on`.

## A self-hosted install

You do not need a trial. A feature that passed its trial comes with a migration that sets `on` for all
restaurants. Update your install, and the feature starts.

| You want | Do this |
|----------|---------|
| The released features | Nothing. An update sets them to `on` |
| To stop a feature | `SELECT set_feature_mode('<feature>', NULL, 'off', '<reason>');` Your `off` stays after each update. If `rows_not_off` in the result is not 0, a trial restaurant still has the feature: do the same call with its id |
| To start it again | The same call with `on`. If this install did a trial of its own, the call gives an error: [start the trial again](#how-to-stop-a-feature) |
| To stop a feature in one restaurant | The same call with the id of the restaurant. `on` ends this stop |
| A feature before its release | Do the trial of "The operator". It needs a demo restaurant and a first restaurant |
| A trial, but you have one restaurant only | Make a second restaurant with invented data. It is the demo, and your restaurant is the first one |

You can also wait for the release. A small install loses nothing with this.

## The release migration

**The default of a released feature is `on`.** The trial is there to check the feature. When a feature passed
its trial, one migration gives it to all installs:

```sql migration
SELECT public.release_feature_to_all('<feature>');
```

| The install has | After the migration |
|-----------------|---------------------|
| No row for all, or `record` for all | `on` for all. Each restaurant with `record` also gets `on` |
| `on` for all | No change |
| `off` for all | No change. The operator chose it |
| `off` for one restaurant | This restaurant keeps `off` |
| `off` from a stop of the product (see below) | `on` |

A migration can also stop a feature in each restaurant of all installs, for example after a severe error:

```sql migration
SELECT public.stop_feature_for_all('<feature>');
```

After this stop, an operator cannot turn the feature on without a trial of their own. The next release migration
ends the stop. An `off` of an operator stays, from before the stop or after it.

## The `factory-gate` check on a pull request

This check answers one question: **can this pull request merge without a review by
the owner?** A failure does not always mean that the code is bad. Read the message
of the check to see the reason.

| Pull request | Result |
|--------------|--------|
| It has no protected path, and its migrations only add: a table, a column, an index or a function with a new name | Pass |
| It calls `stop_feature_for_all` | Pass |
| It calls `release_feature_to_all` | **Fail, always. The owner reads the gate results in the pull request and decides.** |
| Its migration has a UUID, also in a comment | **Fail, always.** A UUID is a row of one install. If a real constant needs one, the owner decides. The check refuses a string with an escape, and it cannot find a UUID that SQL joins from parts |
| Its migration names another part of the release control, for example the log or a `_gate_report` function | **Fail, always.** The proof comes from there |
| It changes a protected path | **Fail, always. The owner reads it and decides.** |
| Its migration has another statement. Examples: it deletes or changes a column, replaces an old function, or changes old data | **Fail, always. The owner reads it and decides.** |

A protected path is a file that controls money, access, payroll, the deploy, the
health check, or the gate itself. If the gate could approve a change of its own
rules, it would protect nothing. The list is `PROTECTED_PATHS` in
[factory-gate.mjs](../dev-tools/factory-gate.mjs). The same file has the list of the
permitted migration statements.

All other checks (unit, database and E2E tests) must pass in each case.

## How to stop a feature

1. **One restaurant, immediately:** the manager turns off the setting of the feature.
2. **One install, immediately:** the operator calls `set_feature_mode` with `off`.
3. **All installs:** merge the migration with `stop_feature_for_all`.

During a trial, the old results do not count after a stop. To try again:

1. Set the first restaurant and the demo to `off`. A demo that stays `on` keeps its old start.
2. Fix the cause.
3. Set the first restaurant to `record`.
4. Set the demo to `on`, and make its three cases again.

## Where to find the state

| Question | Place |
|----------|-------|
| Which mode has a feature? | The table `feature_releases` |
| What did a gate measure, and when? | The table `feature_mode_log` |
| Which restaurants try a feature? | The table `feature_trials` |
| Is the feature healthy now? | Grafana, the check `<feature>-health` |
| What are the exact rules? | [The report endpoint and the gates](factory/README.md) |
| How does Claude run the flow? | [The factory skill](../.claude/skills/factory/SKILL.md) |
