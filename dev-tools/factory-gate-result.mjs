#!/usr/bin/env node
/**
 * factory-gate-result — write the gate file of a release step.
 *
 * Usage: node dev-tools/factory-gate-result.mjs --step <step> --counts <file> [--feature <key>]
 *   <step> is replay, record, demo or first. <key> defaults to punch_reminders.
 *   <file> is a JSON object with:
 *     - The columns of one row of a query in docs/factory/queries. The tool
 *       does not copy the column "candidates" or another field.
 *       The columns mode and restaurant_id show which rows the query read. The
 *       tool compares them with the step:
 *         replay  mode "replay"  restaurant_id null
 *         record  mode "record"  restaurant_id null, or the id when the record
 *                                runs in one restaurant
 *         demo    mode "on"      restaurant_id is an id
 *         first   mode "on"      restaurant_id is an id
 *     - health_percent: the value of the health metric in Grafana, 0 to 100.
 *     - secrets_ok: true when each secret of the feature is in production.
 *
 * When mode or restaurant_id is missing or not correct, the counts are of
 * another step. The tool then writes no file.
 *
 * In all other conditions, the tool writes docs/factory/gates/<key>/<step>.json,
 * also when a check fails. The file then shows the result, and the factory gate
 * rejects it. The file does not have the mode.
 *
 * A replay reads data of the past, so it has no health metric. The tool writes
 * health_percent 0 and secrets_ok false in its file, and checks only the other
 * values. A replay file cannot turn a feature on.
 *
 * Exit code: 0 when the result passes, 1 when it fails, 2 on a usage error or a
 * tool error.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { checkGateResult } from './factory-gate.mjs';
import { chdirToRepoRoot, runCli } from './lint-git.mjs';

const USAGE = 'Usage: node dev-tools/factory-gate-result.mjs --step <replay|record|demo|first> --counts <file> [--feature <key>]';
/** The mode of the counts of each step, and if they are of one restaurant. A record permits both. */
const SOURCES = {
  replay: { mode: 'replay', hasRestaurant: false },
  record: { mode: 'record', hasRestaurant: null },
  demo: { mode: 'on', hasRestaurant: true },
  first: { mode: 'on', hasRestaurant: true },
};
const STEPS = Object.keys(SOURCES);
const FEATURE_KEY = /^[a-z0-9_]+$/;

/**
 * @typedef {object} GateResult
 * @property {string} feature
 * @property {string} step
 * @property {string | null} restaurant_id
 * @property {string} checked_at
 * @property {string} window_start
 * @property {string} window_end
 * @property {number} records
 * @property {number} wrong
 * @property {number} not_known
 * @property {number} no_channel
 * @property {number} [sent] a replay has no `sent`
 * @property {number} max_rows_in_run
 * @property {number} health_percent
 * @property {boolean} secrets_ok
 */

/**
 * Make a gate result. It has only the fields that the gate permits. A count
 * that is missing stays undefined, so the gate check finds it.
 * @param {{ feature: string, step: string, restaurantId: string | null, counts: Record<string, any>, healthPercent: number, secretsOk: boolean, now: Date }} input
 * @returns {GateResult}
 */
export function buildGateResult({ feature, step, restaurantId, counts, healthPercent, secretsOk, now }) {
  return {
    feature,
    step,
    restaurant_id: restaurantId,
    checked_at: now.toISOString(),
    window_start: counts.window_start,
    window_end: counts.window_end,
    records: counts.records,
    wrong: counts.wrong,
    not_known: counts.not_known,
    no_channel: counts.no_channel,
    ...(step !== 'replay' && { sent: counts.sent }),
    max_rows_in_run: counts.max_rows_in_run,
    health_percent: healthPercent,
    secrets_ok: secretsOk,
  };
}

/** Find counts that are of another step. A missing value is also a problem. */
function findSourceProblems(step, counts) {
  const { mode, hasRestaurant } = SOURCES[step];
  const problems = [];
  if (counts.mode !== mode) {
    problems.push(`mode must be "${mode}" for step ${step}, not ${JSON.stringify(counts.mode)}`);
  }
  const { restaurant_id: id } = counts;
  const isId = typeof id === 'string' && id !== '';
  if (hasRestaurant === true && !isId) problems.push(`restaurant_id must be an id for step ${step}`);
  if (hasRestaurant === false && id !== null) problems.push(`restaurant_id must be null for step ${step}`);
  if (hasRestaurant === null && id !== null && !isId) {
    problems.push(`restaurant_id must be null or an id for step ${step}`);
  }
  return problems;
}

/**
 * Check the result as the factory gate does for the change that uses it. No
 * change uses a replay, so the tool checks its counts with the record rules.
 */
function findProblems(result, now) {
  const { feature, step } = result;
  const judged = step === 'replay' ? { ...result, step: 'record', health_percent: 100, secrets_ok: true } : result;
  // The gate needs the step `first` to turn on all restaurants (null). It needs
  // `record` and `demo` to turn on one restaurant, and does not read its id here.
  const change = { feature, restaurantId: step === 'first' ? null : 'one restaurant', mode: /** @type {const} */ ('on') };
  return checkGateResult(judged, change, now);
}

function readOptions(argv) {
  const options = {
    step: { type: 'string' },
    counts: { type: 'string' },
    feature: { type: 'string', default: 'punch_reminders' },
  };
  const { step, counts: file, feature } = parseArgs({ args: argv, options, strict: true }).values;
  if (!STEPS.includes(step)) throw new Error(`--step must be one of ${STEPS.join(', ')}`);
  if (!FEATURE_KEY.test(feature)) throw new Error('--feature must have only a-z, 0-9 and _');
  if (!file) throw new Error('--counts is missing');
  const counts = JSON.parse(readFileSync(file, 'utf8'));
  if (typeof counts !== 'object' || counts === null || Array.isArray(counts)) {
    throw new Error('the counts file must hold one JSON object');
  }
  return { step, feature, counts };
}

export function main(argv) {
  let options;
  try {
    options = readOptions(argv);
  } catch (error) {
    console.error(`${error.message}\n${USAGE}`);
    return 2;
  }
  const { step, feature, counts } = options;
  const sourceProblems = findSourceProblems(step, counts);
  if (sourceProblems.length > 0) {
    for (const problem of sourceProblems) console.error(problem);
    console.log(`step ${step}: fail, no file written`);
    return 1;
  }

  const now = new Date();
  const isReplay = step === 'replay';
  const result = buildGateResult({
    feature,
    step,
    restaurantId: counts.restaurant_id,
    counts,
    healthPercent: isReplay ? 0 : counts.health_percent,
    secretsOk: isReplay ? false : counts.secrets_ok,
    now,
  });

  chdirToRepoRoot();
  const directory = `docs/factory/gates/${feature}`;
  const output = `${directory}/${step}.json`;
  mkdirSync(directory, { recursive: true });
  writeFileSync(output, `${JSON.stringify(result, null, 2)}\n`);

  const problems = findProblems(result, now);
  for (const problem of problems) console.error(problem);
  console.log(`${output}: ${problems.length === 0 ? 'pass' : 'fail'}`);
  return problems.length === 0 ? 0 : 1;
}

runCli(import.meta.url, main, 'factory-gate-result');
