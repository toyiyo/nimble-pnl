# Release modes that belong to each install - design

Date: 2026-12-31. The owner approved the content.

## Problem

The product is open source, and each person can install it. The first release tools kept the trial
restaurants in the repository: in migrations, in release files and in the gate. These ids are rows of one
install. A new install got rows, times and modes that are not its own.

## Decision

| Before | After |
|---|---|
| A migration sets the mode of one restaurant | The operator of the install calls `set_feature_mode` |
| A release file names the trial restaurants and the start times | `feature_trials` and `feature_releases.updated_at` |
| A gate file holds the counts, up to 48 hours old | The database reads the counts at the time of the change, and `feature_mode_log` keeps them |
| `factory-gate` checks the proof in the pull request | `feature_gate` checks it in the transaction of the mode change |
| `factory-gate` permits a restaurant id in a mode migration | `factory-gate` refuses each UUID in a new migration |

The numbers of the gates do not change. The [guide](../../FEATURE_RELEASES.md) has the rules for the operator.

## Rules that are easy to miss

- **The same mode again keeps the start.** A trigger keeps `updated_at`. A second call or a direct write cannot
  start the 24 hours again.
- **A release does not go over a stop.** `release_feature_to_all` changes `record` and "no row" to `on`. An install with `off`
  for all keeps each mode. A restaurant with `off` keeps `off`. An `off` of `stop_feature_for_all` is not a choice of the
  operator, so the next release ends it. The column `stopped_by_product` shows it. A call with `off` by the operator clears it.
- **A restaurant row wins.** Thus the release also ends each restaurant row with `record`. A trial restaurant gets `on`, because the
  gates read its row. Each other row goes away, so that a later `off` for all stops the restaurant too.
- **An old proof does not count after a stop.** The log shows each change from `on`. The record and the first restaurant must
  not start before the last one. The log has the trial role, because a stop of the demo does not make the record old.
- **A released feature needs no second proof.** `feature_status` holds what the migrations say. An install with no trial of its
  own can stop a released feature and start it again. An install with a trial needs its own proof.
- **A new record or a new demo makes the result of the first restaurant old.** The gate reads the log, so an `off` does not hide it.
- **The demo counts one time.** The change of the first restaurant to `on` keeps the demo result in the log. The change for all
  does not read the demo again, so the demo data can go away.
- **Each write has a log row.** The log is a trigger. A direct write has the reason `Direct write`, also when the client sets a
  different reason.

## Limits

- A person with the service role can write `feature_releases` directly, as before. The log shows it.
- The operator chooses the demo restaurant. No list in the code checks that it is not a real one.
- The operator gives `health_percent` and `secrets_ok`, because the database cannot read them. The log keeps the values.
- The job can write a record between the gate and the change. The daily check finds a wrong one.

## punch_reminders

The owner turned it on for all in the first install on 2026-12-31. The owner then approved it for all installs: the
trial is there to check a feature, and a feature that passed it is on by default. The repository has only the result of
the step `replay`, and no gate file for `record`, `demo` or `first`. The migration changes a new install from `record`
to `on`. An install that has `on` or `off` does not change.

## Migration 20261231040000

`supabase db push` compares the numbers of the migrations and not their text. A test with the CLI version of the deploy
(2.75.0) showed this. The file keeps its number, and its body has no effect.

## TLA+ check

Spec: `specs/tla/feature-modes/FeatureModes.tla`. Two operators, the job, stops, a record for all, and a new first restaurant.

| Config | Result |
|---|---|
| `FeatureModes.cfg` | Pass, 36,070 distinct states |
| `FeatureModes_NoLock.cfg` | Violation: an `off` between the gate and the write is lost |
| `FeatureModes_NoKeepStart.cfg` | Violation: the same mode starts the 24 hours again |
| `FeatureModes_NoStopCheck.cfg` | Violation: the old proof turns the feature on again after a stop |
| `FeatureModes_NoNewRecordCheck.cfg` | Violation: the old result counts after a new record started |
