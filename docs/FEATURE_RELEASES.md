# How we release a feature

A new feature that can do harm does not go to all restaurants at once. We put it
behind a mode, start small, and measure each step. This page explains the flow.
The process has the name "factory".

Use this flow for a feature that acts without a person. Examples: it sends messages, or
it records money. A small fix or a new screen uses the usual pull request only.

## The three modes

The table `feature_releases` holds the mode of each feature.

| Mode | What the feature does |
|------|-----------------------|
| `off` | Nothing. No row in the table also means `off`. |
| `record` | It writes what it would do. It sends nothing and changes no books. |
| `on` | It does the work. |

A row can be for one restaurant or for all restaurants. The row of one restaurant
wins. The SQL function `feature_release_mode(key, restaurant_id)` gives the result.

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
    G -->|"Yes, owner merges"| F["6. FIRST restaurant ON"]
    F --> H{"Gate 2<br/>Is the FIRST<br/>result good?"}
    H -->|"Yes, owner merges"| I["7. ALL restaurants ON"]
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
| Health check in Grafana | 99% or more | Not measured | 99% or more |
| Age of the result at the merge | 48 hours or less | 48 hours or less | 48 hours or less |

The counts come from the production database, through the endpoint
`factory-gate-report`. The health value comes from Grafana. A person does not type
a count. The results are files in `docs/factory/gates/`.

## The `factory-gate` check on a pull request

This check answers one question: **can this pull request merge without a review by
the owner?** A failure does not always mean that the code is bad. Read the message
of the check to see the reason.

| Pull request | Result |
|--------------|--------|
| It has no protected path, and its migrations only add: a table, a column, an index or a function with a new name | Pass |
| It sets a mode to `off` or `record`, with a correct release file | Pass |
| It sets a mode to `on`, with the good gate files that the step needs | Pass |
| It sets a mode to `on`, and a gate file is missing, bad or too old | **Fail. Do not merge.** |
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
2. **By mode:** merge a pull request that sets the mode to `off`. Do not change the
   mode with direct SQL.

## Where to find the state

| Question | Place |
|----------|-------|
| In which step is a feature? | `docs/factory/releases/<feature>.json` |
| What did a gate measure? | `docs/factory/gates/<feature>/` |
| Is the feature healthy now? | Grafana, the check `<feature>-health` |
| What are the exact rules? | [Release file rules](factory/releases/README.md) |
| How does Claude run the flow? | [The factory skill](../.claude/skills/factory/SKILL.md) |
