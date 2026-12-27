#!/usr/bin/env node
/**
 * factory-gate — decide if the software factory can merge a PR without the
 * owner.
 *
 * The check fails when a PR:
 *
 *   1. Adds a migration with a statement that is not on the allow list, or
 *      changes an old migration.
 *   2. Changes a protected path: this gate, money, access or payroll.
 *   3. Turns a feature on without the gate results that the step needs.
 *   4. Changes the demo or the first restaurant of a release.
 *   5. Uses a demo restaurant that is not on the demo list of this file.
 *
 * The tool reads the PR head as data only. It does not run code from it.
 *
 * Usage: node dev-tools/factory-gate.mjs --base <ref> --head <ref>
 *   The tool checks the changes from the merge base to <head>. It reads the
 *   release files from <base>, because the PR can change its own copy.
 * Exit code: 0 when the PR passes, 1 when it fails, 2 on a usage error or a
 * tool error.
 */
import { parseArgs } from 'node:util';
import { splitStatements, tokenize } from './lib/sql-statements.mjs';
import { chdirToRepoRoot, git, parseNameStatus, runCli } from './lint-git.mjs';

/**
 * @typedef {{ feature: string, restaurantId: string | null, mode: 'off' | 'record' | 'on' }} ModeChange
 * @typedef {{ status: string, path: string, from?: string }} ChangedFile
 */

const USAGE = 'Usage: node dev-tools/factory-gate.mjs --base <ref> --head <ref>';

const MIGRATIONS = 'supabase/migrations/';
const RELEASES = 'docs/factory/releases/';
const GATES = 'docs/factory/gates/';

/**
 * The restaurants that a release can use as its demo. The demo step needs no
 * gate result, so a real restaurant must not be on this list. This file is a
 * protected path: the owner decides each change.
 */
const DEMO_RESTAURANTS = ['0a1812a5-33f8-4861-a9d1-801048712875'];

/** `**` matches directories, `*` matches in one path part. */
const PROTECTED_PATHS = [
  // The gate itself
  '.github/**',
  'dev-tools/factory-gate.mjs',
  'dev-tools/factory-gate-result.mjs',
  'dev-tools/lib/sql-statements.mjs',
  'dev-tools/lint-git.mjs',
  '.claude/skills/factory/**',
  '.claude/settings*.json',
  // Money
  'supabase/functions/stripe-*/**',
  'supabase/functions/process-bank-statement/**',
  'supabase/functions/bank-reauth-notices/**',
  'src/hooks/useSubscription.ts',
  'src/lib/subscriptionPlans.ts',
  // Access
  'supabase/functions/accept-invitation/**',
  'supabase/functions/send-team-invitation/**',
  'supabase/functions/signup-with-invitation/**',
  'supabase/functions/validate-invitation/**',
  'supabase/functions/*-oauth/**',
  'src/lib/permissions/**',
  '**/restaurantPermissions.ts',
  '**/usePermissions.ts',
  '**/useAssignRole.ts',
  '**/useRoles.ts',
  // Payroll
  'src/utils/payroll*.ts',
  'src/lib/payrollImport/**',
  '**/compensationCalculations.ts',
  'src/hooks/usePayroll*',
  'src/utils/tip*.ts',
  'src/hooks/use*Tip*',
].map((pattern) => ({ pattern, regex: globToRegex(pattern) }));

/** `a/**` also matches `a`, because a file or a link can replace a directory. */
function globToRegex(pattern) {
  const source = pattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\/\*\*$/, '<END>')
    .replace(/^\*\*\//, '<START>')
    .replaceAll('*', '[^/]*')
    .replace('<END>', '(?:/.*)?')
    .replace('<START>', '(?:.*/)?');
  return new RegExp(`^${source}$`, 's');
}

// ---------------------------------------------------------------------------
// Migrations
// ---------------------------------------------------------------------------

/**
 * The words that can come before `(` in an index or in a new column. Postgres
 * runs these expressions on the rows that exist. Thus a call of any other
 * function can change data.
 */
const WORDS_BEFORE_PARENTHESIS = new Set(
  `ALL AND ANY ARRAY AS CASE CHECK DEFAULT ELSE IN INCLUDE IS KEY LIKE NOT OR THEN UNIQUE WHEN WHERE
   BIT CHAR CHARACTER DECIMAL IDENTITY NUMERIC TIME TIMESTAMP TIMESTAMPTZ VARCHAR VARYING
   BRIN BTREE GIN GIST HASH
   ABS CHAR_LENGTH COALESCE GEN_RANDOM_UUID LENGTH LOWER NOW NULLIF TRIM UPPER`.split(/\s+/),
);

const MODE_CHANGE_START =
  "insert into public . feature_releases ( feature_key , restaurant_id , mode ) values ( '([a-z0-9_]+)' , ";
const MODE_CHANGE_END = ' do update set mode = excluded . mode , updated_at = now ( )';
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const ALL_RESTAURANTS_CHANGE = modeChangeRegex(
  "null , '(off|record|on)' ) on conflict ( feature_key ) where restaurant_id is null",
);
const ONE_RESTAURANT_CHANGE = modeChangeRegex(
  `'(${UUID})' , '(off|record|on)' ) on conflict ( feature_key , restaurant_id )`,
);

/** In the template, a parenthesis with a space at each side is SQL text. */
function modeChangeRegex(middle) {
  const source = `${MODE_CHANGE_START}${middle}${MODE_CHANGE_END}`
    .replace(/(?<= |^)([().])(?= |$)/g, '\\$1');
  return new RegExp(`^${source}$`);
}

/**
 * The tokens of one statement. An ASCII word is in upper case. A word with
 * other letters stays as it is, because JavaScript changes some of them to
 * ASCII letters and Postgres does not.
 */
function statementTokens(statement) {
  return tokenize(statement)
    .filter(({ type }) => type !== 'space')
    .map(({ type, text }) => ({ type, text: type === 'word' && /^[\w$]+$/.test(text) ? text.toUpperCase() : text }));
}

function isWord(token, word) {
  return token?.type === 'word' && token.text === word;
}

function isMark(token, mark) {
  return token?.type === 'punctuation' && token.text === mark;
}

function startsWithWords(tokens, words, start = 0) {
  return words.split(' ').every((word, i) => isWord(tokens[start + i], word));
}

/** The index after the optional words, for example `IF NOT EXISTS`. */
function skipWords(tokens, words, start) {
  return startsWithWords(tokens, words, start) ? start + words.split(' ').length : start;
}

/** The index after `name` or `schema.name`. Return -1 when there is no name. */
function skipName(tokens, start) {
  const isName = (token) => token?.type === 'word' || token?.type === 'quoted';
  if (!isName(tokens[start])) return -1;
  if (!isMark(tokens[start + 1], '.')) return start + 1;
  return isName(tokens[start + 2]) ? start + 3 : -1;
}

/** The index after the bracket pair that opens at `start`. Return -1 when there is no pair. */
function skipBrackets(tokens, start) {
  if (!isMark(tokens[start], '(')) return -1;
  let depth = 0;
  for (let i = start; i < tokens.length; i += 1) {
    if (isMark(tokens[i], '(')) depth += 1;
    if (isMark(tokens[i], ')')) depth -= 1;
    if (depth === 0) return i + 1;
  }
  return -1;
}

/** Split the tokens at each comma that is not in brackets. */
function splitAtCommas(tokens) {
  const parts = [[]];
  let depth = 0;
  for (const token of tokens) {
    if (isMark(token, '(') || isMark(token, '[')) depth += 1;
    if (isMark(token, ')') || isMark(token, ']')) depth -= 1;
    if (depth === 0 && isMark(token, ',')) parts.push([]);
    else parts.at(-1).push(token);
  }
  return parts;
}

/** Remove each `REFERENCES table (columns)`. It has the form of a call, but it is not a call. */
function withoutReferences(tokens) {
  const result = [];
  let i = 0;
  while (i < tokens.length) {
    const end = isWord(tokens[i], 'REFERENCES') ? skipName(tokens, i + 1) : -1;
    if (end === -1) {
      result.push(tokens[i]);
      i += 1;
    } else {
      i = Math.max(end, skipBrackets(tokens, end));
    }
  }
  return result;
}

/**
 * True when the expressions can call a function that is not on the safe list.
 * `row.name` can also call the function `name`, thus only `public.name` passes.
 */
function canCallFunction(tokens) {
  return withoutReferences(tokens).some((token, i, all) => {
    if (isMark(token, '.')) return !isWord(all[i - 1], 'PUBLIC') || isMark(all[i + 2], '(');
    if (!isMark(all[i + 1], '(')) return false;
    if (token.type === 'quoted') return true;
    return token.type === 'word' && !WORDS_BEFORE_PARENTHESIS.has(token.text);
  });
}

/** `CREATE TABLE name (…)` only. Other text at the end can run a query or change another table. */
function isCreateTable(tokens) {
  if (!startsWithWords(tokens, 'CREATE TABLE')) return false;
  const columns = skipName(tokens, skipWords(tokens, 'IF NOT EXISTS', 2));
  return columns !== -1 && skipBrackets(tokens, columns) === tokens.length;
}

function isCreateIndex(tokens) {
  const start = skipWords(tokens, 'UNIQUE', 1);
  if (!isWord(tokens[0], 'CREATE') || !isWord(tokens[start], 'INDEX')) return false;
  const on = tokens.findIndex((token) => isWord(token, 'ON'));
  if (on === -1) return false;
  const afterTable = skipName(tokens, skipWords(tokens, 'ONLY', on + 1));
  return afterTable !== -1 && !canCallFunction(tokens.slice(afterTable));
}

/**
 * `CREATE FUNCTION` without `OR REPLACE`. A new function with a name on the
 * safe list can replace the built-in function in an index or a new column.
 */
function isCreateFunction(tokens) {
  if (!startsWithWords(tokens, 'CREATE FUNCTION')) return false;
  const end = skipName(tokens, 2);
  if (end === -1) return false;
  const name = tokens[end - 1].text.replaceAll('"', '').toUpperCase();
  return !WORDS_BEFORE_PARENTHESIS.has(name);
}

function isAlterTable(tokens) {
  if (!startsWithWords(tokens, 'ALTER TABLE')) return false;
  const end = skipName(tokens, skipWords(tokens, 'ONLY', skipWords(tokens, 'IF EXISTS', 2)));
  if (end === -1) return false;
  return splitAtCommas(tokens.slice(end)).every((action) => {
    if (startsWithWords(action, 'ADD COLUMN')) return !canCallFunction(action.slice(2));
    return action.length === 4 && startsWithWords(action, 'ENABLE ROW LEVEL SECURITY');
  });
}

function isGrantToServiceRole(tokens) {
  const to = tokens.findIndex((token) => isWord(token, 'TO'));
  return isWord(tokens[0], 'GRANT') && to === tokens.length - 2 && isWord(tokens[to + 1], 'SERVICE_ROLE');
}

const ALLOWED_STATEMENTS = [
  isCreateTable,
  isCreateIndex,
  isCreateFunction,
  isAlterTable,
  isGrantToServiceRole,
  (tokens) => startsWithWords(tokens, 'COMMENT ON'),
  (tokens) => isWord(tokens[0], 'REVOKE'),
  (tokens) => tokens.length === 1 && (isWord(tokens[0], 'BEGIN') || isWord(tokens[0], 'COMMIT')),
];

/** @returns {ModeChange | null} */
function readModeChange(tokens) {
  const text = tokens.map((token) => (token.type === 'word' ? token.text.toLowerCase() : token.text)).join(' ');
  const all = ALL_RESTAURANTS_CHANGE.exec(text);
  if (all) return { feature: all[1], restaurantId: null, mode: all[2] };
  const one = ONE_RESTAURANT_CHANGE.exec(text);
  if (one) return { feature: one[1], restaurantId: one[2], mode: one[3] };
  return null;
}

/**
 * Check each statement of a new migration against the allow list.
 * @param {string} sql
 * @returns {{ problems: string[], modeChanges: ModeChange[] }}
 */
export function checkMigration(sql) {
  let statements;
  try {
    statements = splitStatements(sql);
  } catch (error) {
    return { problems: [error.message], modeChanges: [] };
  }
  const problems = [];
  const modeChanges = [];
  for (const statement of statements) {
    const start = statement.replace(/\s+/g, ' ').slice(0, 80);
    const tokens = statementTokens(statement);
    const modeChange = readModeChange(tokens);
    if (modeChange) {
      modeChanges.push(modeChange);
    } else if (/feature_releases/i.test(statement)) {
      problems.push(`the statement names feature_releases, but it is not an exact mode change: ${start}`);
    } else if (!ALLOWED_STATEMENTS.some((isAllowed) => isAllowed(tokens))) {
      problems.push(`the statement is not on the allow list: ${start}`);
    }
  }
  return { problems, modeChanges };
}

// ---------------------------------------------------------------------------
// Gate results
// ---------------------------------------------------------------------------

const HOUR_MS = 60 * 60 * 1000;
const MAX_AGE_HOURS = 48;
const MIN_WINDOW_HOURS = 24;
const MIN_HEALTH_PERCENT = 99;
const MIN_RECORDS = 5;
const DEMO_RECORDS = 3;
const MAX_ROWS_IN_RUN = 20;

const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;
const isString = (value) => typeof value === 'string';
const isTime = (value) => isString(value) && ISO_TIME.test(value) && !Number.isNaN(Date.parse(value));
const isCount = (value) => Number.isInteger(value) && value >= 0;

const RESULT_FIELDS = {
  feature: isString,
  step: isString,
  restaurant_id: (value) => value === null || isString(value),
  checked_at: isTime,
  window_start: isTime,
  window_end: isTime,
  records: isCount,
  wrong: isCount,
  not_known: isCount,
  no_channel: isCount,
  max_rows_in_run: isCount,
  health_percent: (value) => Number.isFinite(value) && value >= 0 && value <= 100,
  secrets_ok: (value) => typeof value === 'boolean',
};

function isObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Check one gate result for a change to `on`.
 * @param {unknown} result
 * @param {ModeChange} change
 * @param {Date} now
 * @returns {string[]}
 */
export function checkGateResult(result, change, now) {
  if (!isObject(result)) return ['the result is not a JSON object'];
  const badFields = Object.entries(RESULT_FIELDS)
    .filter(([field, isValid]) => !Object.hasOwn(result, field) || !isValid(result[field]))
    .map(([field]) => `${field} is missing or has the wrong type`);
  if (badFields.length > 0) return badFields;

  const steps = change.restaurantId === null ? ['first'] : ['record', 'demo'];
  const ageHours = (now.getTime() - Date.parse(result.checked_at)) / HOUR_MS;
  const windowHours = (Date.parse(result.window_end) - Date.parse(result.window_start)) / HOUR_MS;
  const isDemo = result.step === 'demo';
  const rules = [
    [result.feature === change.feature, `feature is ${result.feature}, not ${change.feature}`],
    [steps.includes(result.step), `step is ${result.step}, not ${steps.join(' or ')}`],
    [ageHours <= MAX_AGE_HOURS, `checked_at is more than ${MAX_AGE_HOURS} hours old`],
    [ageHours >= 0, 'checked_at is later than now'],
    [result.wrong === 0, `wrong is ${result.wrong}, not 0`],
    [result.max_rows_in_run <= MAX_ROWS_IN_RUN, `max_rows_in_run is more than ${MAX_ROWS_IN_RUN}`],
    [result.secrets_ok, 'secrets_ok is not true'],
    [!isDemo || result.records === DEMO_RECORDS, `records is ${result.records}, not ${DEMO_RECORDS}`],
    [isDemo || windowHours >= MIN_WINDOW_HOURS, `the window is less than ${MIN_WINDOW_HOURS} hours`],
    [isDemo || result.health_percent >= MIN_HEALTH_PERCENT, `health_percent is less than ${MIN_HEALTH_PERCENT}`],
    [isDemo || result.records >= MIN_RECORDS, `records is less than ${MIN_RECORDS}`],
  ];
  return rules.filter(([passes]) => !passes).map(([, problem]) => problem);
}

/** Parse a JSON object. Return null when the text is missing or not an object. */
function parseObject(text) {
  if (text === null) return null;
  try {
    const value = JSON.parse(text);
    return isObject(value) ? value : null;
  } catch {
    return null;
  }
}

/** The demo and the first restaurant of a release file, or null when one is missing. */
function readRestaurants(text) {
  const { demo, first } = parseObject(text)?.restaurants ?? {};
  return isString(demo) && isString(first) ? { demo, first } : null;
}

/** The steps that must have a result before the change. Return null when no rule permits it. */
function stepsBefore(change, restaurants) {
  if (change.restaurantId === null) return ['first'];
  if (change.restaurantId === restaurants.first) return ['record', 'demo'];
  if (change.restaurantId === restaurants.demo) return [];
  return null;
}

function checkDemoRestaurant(releasePath, demo) {
  if (DEMO_RESTAURANTS.includes(demo)) return [];
  return [`${releasePath}: the demo restaurant ${demo} is not on the demo list`];
}

function checkModeChange(change, { readBase, readHead, now }) {
  const releasePath = `${RELEASES}${change.feature}.json`;
  const restaurants = readRestaurants(readBase(releasePath));
  if (restaurants && change.restaurantId === restaurants.demo) {
    const problems = checkDemoRestaurant(releasePath, restaurants.demo);
    if (problems.length > 0) return problems;
  }
  if (change.mode !== 'on') return [];
  if (!restaurants) return [`${releasePath}: the base has no release file with a demo and a first restaurant`];
  const steps = stepsBefore(change, restaurants);
  if (!steps) return [`${releasePath}: the base does not name the restaurant ${change.restaurantId}`];

  const restaurantOfStep = { record: null, ...restaurants };
  return steps.flatMap((step) => {
    const gatePath = `${GATES}${change.feature}/${step}.json`;
    const text = readHead(gatePath);
    if (text === null) return [`${gatePath}: the gate result is missing`];
    const result = parseObject(text);
    const problems = checkGateResult(result, change, now);
    if (problems.length === 0 && result.step !== step) problems.push(`step is ${result.step}, not ${step}`);
    if (problems.length === 0 && result.restaurant_id !== restaurantOfStep[step]) {
      problems.push(`restaurant_id is ${result.restaurant_id}, not ${restaurantOfStep[step]}`);
    }
    return problems.map((problem) => `${gatePath}: ${problem}`);
  });
}

// ---------------------------------------------------------------------------
// The PR
// ---------------------------------------------------------------------------

/** The paths that the change touches. A rename touches two paths. */
function touchedPaths(file) {
  return file.from === undefined ? [file.path] : [file.from, file.path];
}

function checkProtectedPaths(file) {
  return touchedPaths(file).flatMap((path) => {
    const match = PROTECTED_PATHS.find(({ regex }) => regex.test(path));
    return match ? [`${path}: this path is protected (${match.pattern})`] : [];
  });
}

function checkMigrationFile(file, context) {
  if (file.from?.startsWith(MIGRATIONS)) return [`${file.from}: a PR cannot move an old migration`];
  if (!file.path.startsWith(MIGRATIONS)) return [];
  if (!['A', 'R', 'C'].includes(file.status)) return [`${file.path}: a PR cannot change an old migration`];
  const sql = context.readHead(file.path);
  if (sql === null) return [`${file.path}: the gate cannot read the migration`];
  const { problems, modeChanges } = checkMigration(sql);
  return [
    ...problems.map((problem) => `${file.path}: ${problem}`),
    ...modeChanges.flatMap((change) => checkModeChange(change, context)),
  ];
}

/** The demo restaurant of a new release file must be on the demo list. */
function checkNewReleaseFile(path, { readHead }) {
  const demo = parseObject(readHead(path))?.restaurants?.demo;
  if (!isString(demo)) return [`${path}: the gate cannot read the demo restaurant`];
  return checkDemoRestaurant(path, demo);
}

/** A PR can change a release file, but not its demo or its first restaurant. */
function checkReleaseFile(file, context) {
  const { readBase, readHead } = context;
  return touchedPaths(file)
    .filter((path) => path.startsWith(RELEASES))
    .flatMap((path) => {
      const baseText = readBase(path);
      if (baseText === null) {
        const isNew = path === file.path && file.status !== 'D' && path.endsWith('.json');
        return isNew ? checkNewReleaseFile(path, context) : [];
      }
      const base = readRestaurants(baseText);
      const head = readRestaurants(readHead(path));
      if (base && head && base.demo === head.demo && base.first === head.first) return [];
      return [`${path}: a PR cannot change the demo or the first restaurant`];
    });
}

/**
 * Check the changes of one PR.
 * @param {{
 *   files: ChangedFile[],
 *   readBase: (path: string) => string | null,
 *   readHead: (path: string) => string | null,
 *   now: Date,
 * }} input `readBase` and `readHead` return null when the file does not exist.
 * @returns {{ ok: boolean, problems: string[] }}
 */
export function evaluate({ files, readBase, readHead, now }) {
  const context = { readBase, readHead, now };
  const problems = files.flatMap((file) => [
    ...checkProtectedPaths(file),
    ...checkMigrationFile(file, context),
    ...checkReleaseFile(file, context),
  ]);
  return { ok: problems.length === 0, problems };
}

/**
 * Read files of one commit. A missing file is null. A symbolic link is also
 * null, because its text is not the text of its target. A git error throws.
 */
function commitReader(commit) {
  return (path) => {
    const entry = git(['--literal-pathspecs', 'ls-tree', '-z', commit, '--', path]);
    const isRegularFile = /^100\d{3} blob /.test(entry);
    return isRegularFile ? git(['show', `${commit}:${path}`]) : null;
  };
}

function resolveCommit(ref) {
  return git(['rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`]).trim();
}

export function main(argv) {
  let values;
  try {
    ({ values } = parseArgs({ args: argv, options: { base: { type: 'string' }, head: { type: 'string' } } }));
  } catch (error) {
    console.error(`${error.message}\n${USAGE}`);
    return 2;
  }
  if (!values.base || !values.head) {
    console.error(USAGE);
    return 2;
  }

  chdirToRepoRoot();
  const base = resolveCommit(values.base);
  const head = resolveCommit(values.head);
  // `mergeBase` of lint-git.mjs compares with HEAD. The PR head is not HEAD here.
  const start = git(['merge-base', base, head]).trim();
  const files = parseNameStatus(git(['diff', '--name-status', '-z', '-M', start, head]));
  const { ok, problems } = evaluate({
    files,
    readBase: commitReader(base),
    readHead: commitReader(head),
    now: new Date(),
  });
  if (ok) {
    console.log(`factory-gate: pass (${files.length} changed files)`);
    return 0;
  }
  console.log(`factory-gate: fail (${problems.length} problems)`);
  for (const problem of problems) console.log(`- ${problem}`);
  return 1;
}

runCli(import.meta.url, main, 'factory-gate');
