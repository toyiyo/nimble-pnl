#!/usr/bin/env node
/**
 * factory-gate — decide if the software factory can merge a PR without the
 * owner.
 *
 * The check fails when a PR:
 *
 *   1. Adds a migration with a statement that is not on the allow list, or
 *      changes an old migration. A new migration must also be the latest one,
 *      and git must not change its text in a checkout.
 *   2. Changes a protected path: this gate, the source of the evidence, the
 *      configuration of the deploy, money, access or payroll.
 *   3. Turns a feature on without the gate results that the step needs.
 *   4. Changes the demo or the first restaurant of a release.
 *   5. Uses a demo restaurant that is not on the demo list of this file.
 *   6. Adds or changes a gate file that has other data than the exact fields,
 *      or whose window does not start at the start of its step.
 *   7. Rolls back from the step `all`, or after `done`, and does not go back to
 *      the step `first` or `record`. The old proof must not turn the feature on
 *      again.
 *   8. Uses the result of a step after an earlier step started again.
 *   9. Changes the step of a release and does not add the old step to the
 *      history, or gives the step `all` an end that is not correct.
 *  10. Removes, moves or changes an old entry of the history, or writes a step,
 *      a start or an end that is not correct. A PR can correct a bad value of
 *      the base. A bad value of the base does not stop the mode `off`.
 *
 * A new function must have a new name. The gate compares the name with the
 * migrations of the base and with a list of the built-in names. The gate does
 * not know an object that a person made in the database with no migration.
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
import { POSTGRES_FUNCTION_NAMES } from './lib/postgres-function-names.mjs';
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

const MIGRATION_PATH = /^supabase\/migrations\/(\d{14})_[\w.-]+\.sql$/;
const GATE_PATH = /^docs\/factory\/gates\/([a-z0-9_]+)\/([a-z0-9_]+)\.json$/;

/** With these attributes, the text in a checkout is not the text that the gate reads. */
const TEXT_ATTRIBUTES = ['working-tree-encoding', 'filter', 'ident'];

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
  'dev-tools/lib/postgres-function-names.mjs',
  'dev-tools/lib/sql-statements.mjs',
  'dev-tools/lint-git.mjs',
  'docs/factory/queries/**',
  '.claude/skills/factory/**',
  '.claude/settings*.json',
  '**/.gitattributes',
  // The source of the evidence: the counts, the health metric and the alert
  'supabase/functions/_shared/factoryGateReport.ts',
  'supabase/functions/_shared/punchRemindersHealth.ts',
  'supabase/functions/factory-gate-report/**',
  'supabase/functions/_shared/cronAuth.ts',
  'supabase/functions/punch-reminders-health/**',
  'supabase/functions/auto-bank-transfers-health/**',
  'ops/grafana/**',
  // The configuration of the deploy
  'supabase/config.toml',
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

const NOT_ALLOWED = 'the statement is not on the allow list';

/** Postgres removes the bytes of a name after this limit. */
const MAX_NAME_BYTES = 63;

/** Supabase lets these roles run each new function in `public`. */
const PUBLIC_ROLES = ['public', 'anon', 'authenticated'];

const FUNCTION_KINDS = ['FUNCTION', 'PROCEDURE', 'ROUTINE'];
const OBJECT_KINDS = ['TABLE', 'SEQUENCE', ...FUNCTION_KINDS];

/** A name after a word that makes, renames or changes an object. The text can be in a string or in a function body. */
const OBJECT_NAME = (() => {
  const name = String.raw`("(?:[^"]|"")+"|[a-z_\u0080-\uffff][\w$\u0080-\uffff]*)`;
  return new RegExp(
    String.raw`\b(?:FUNCTION|PROCEDURE|AGGREGATE|ROUTINE|TABLE|VIEW|SEQUENCE|TYPE|DOMAIN|RENAME\s+TO)\s+` +
      String.raw`(?:IF\s+(?:NOT\s+)?EXISTS\s+)?(?:ONLY\s+)?${name}(?:\s*\.\s*${name})?`,
    'gi',
  );
})();

const MODE_CHANGE_START = 'insert into public . feature_releases ( feature_key , restaurant_id , mode ) ';
const MODE_CHANGE_END = ' do update set mode = excluded . mode , updated_at = now ( )';
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const ALL_RESTAURANTS_CHANGE = modeChangeRegex(
  "values ( '([a-z0-9_]+)' , null , '(off|record|on)' ) on conflict ( feature_key ) where restaurant_id is null",
);
// A new database has no restaurants, and the row has a foreign key. VALUES fails
// there, and each later migration with it. This form writes no row.
const ONE_RESTAURANT_CHANGE = modeChangeRegex(
  `select '([a-z0-9_]+)' , id , '(off|record|on)' from public . restaurants where id = '(${UUID})' ` +
    'on conflict ( feature_key , restaurant_id )',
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

/**
 * The identifier that Postgres makes from a name. Postgres changes only ASCII
 * letters to lower case, and only when the name has no quotes.
 */
function identifier(text) {
  if (text.startsWith('"')) return text.slice(1, -1).replaceAll('""', '"');
  return text.replace(/[A-Z]+/g, (letters) => letters.toLowerCase());
}

/**
 * Read `name` or `public.name`. Return null for a different schema, and for a
 * name that Postgres makes shorter.
 * @returns {{ name: string, end: number } | null}
 */
function readPublicName(tokens, start) {
  const end = skipName(tokens, start);
  if (end === -1) return null;
  if (end === start + 3 && identifier(tokens[start].text) !== 'public') return null;
  const name = identifier(tokens[end - 1].text);
  return Buffer.byteLength(name) <= MAX_NAME_BYTES ? { name, end } : null;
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

/**
 * What the earlier statements of one migration did.
 * @typedef {{
 *   olderNames: () => Set<string> | null,
 *   tables: Map<string, { maybeOld: boolean }>,
 *   functions: Map<string, { isDefiner: boolean, revokedRoles: Set<string> }>,
 * }} MigrationState
 */

/** `CREATE TABLE name (…)` only. Other text at the end can run a query or change another table. */
function checkCreateTable(tokens, state) {
  const start = skipWords(tokens, 'IF NOT EXISTS', 2);
  const columns = skipName(tokens, start);
  if (columns === -1 || skipBrackets(tokens, columns) !== tokens.length) return NOT_ALLOWED;
  const table = readPublicName(tokens, start);
  if (table && !state.tables.has(table.name)) state.tables.set(table.name, { maybeOld: start > 2 });
  return null;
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
 * `CREATE FUNCTION` without `OR REPLACE`. Old code can call a new function when
 * its name is the name of an old or a built-in function, also when the
 * arguments are different. Thus the name must be new.
 */
function checkCreateFunction(tokens, state) {
  const created = readPublicName(tokens, 2);
  if (!created || !isMark(tokens[created.end], '(')) return 'the function name is not clear, or it is not in public';
  const { name } = created;
  const olderNames = state.olderNames();
  if (!olderNames) return 'the gate cannot read the names of the old functions';
  const isBuiltIn = POSTGRES_FUNCTION_NAMES.has(name) || WORDS_BEFORE_PARENTHESIS.has(name.toUpperCase());
  if (isBuiltIn || olderNames.has(name) || state.functions.has(name)) return `the function name ${name} is not new`;
  const isDefiner = tokens.some((_, i) => startsWithWords(tokens, 'SECURITY DEFINER', i));
  state.functions.set(name, { isDefiner, revokedRoles: new Set() });
  return null;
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

/**
 * Read `… ON [kind] name, name …` of a GRANT or a REVOKE. Return null for each
 * other form, for example a role membership or `ALL TABLES IN SCHEMA`.
 */
function readPrivileges(tokens) {
  const on = tokens.findIndex((token) => isWord(token, 'ON'));
  if (on < 2) return null;
  const kind = OBJECT_KINDS.find((word) => isWord(tokens[on + 1], word));
  const isFunction = FUNCTION_KINDS.includes(kind);
  const names = [];
  let i = kind ? on + 1 : on;
  do {
    const object = readPublicName(tokens, i + 1);
    if (!object) return null;
    names.push(object.name);
    i = isFunction ? Math.max(object.end, skipBrackets(tokens, object.end)) : object.end;
  } while (isMark(tokens[i], ','));
  return { privileges: tokens.slice(1, on), kind, isFunction, names, rest: tokens.slice(i) };
}

function checkGrant(tokens) {
  const rest = readPrivileges(tokens)?.rest;
  return rest?.length === 2 && startsWithWords(rest, 'TO SERVICE_ROLE') ? null : NOT_ALLOWED;
}

/** The roles in `FROM role, role [CASCADE | RESTRICT]`. Return null for each other form. */
function readRevokedRoles(rest) {
  if (!isWord(rest[0], 'FROM')) return null;
  const hasOption = isWord(rest.at(-1), 'CASCADE') || isWord(rest.at(-1), 'RESTRICT');
  const roles = splitAtCommas(rest.slice(1, hasOption ? -1 : undefined));
  if (!roles.every((role) => role.length === 1 && skipName(role, 0) === 1)) return null;
  return roles.map(([role]) => identifier(role.text));
}

/** True when an earlier statement of this file made the table. */
function isNewTable(name, state) {
  const table = state.tables.get(name);
  if (!table) return false;
  return !table.maybeOld || state.olderNames()?.has(name) === false;
}

/** A REVOKE on an old object can stop the app. */
function checkRevoke(tokens, state) {
  if (isWord(tokens[1], 'GRANT')) return NOT_ALLOWED;
  const { privileges, kind, isFunction, names, rest } = readPrivileges(tokens) ?? {};
  const roles = rest && readRevokedRoles(rest);
  if (!roles || kind === 'SEQUENCE') return NOT_ALLOWED;
  const isNew = (name) => (isFunction ? state.functions.has(name) : isNewTable(name, state));
  if (!names.every(isNew)) return 'REVOKE names an object that this file does not make';
  const isAll = startsWithWords(privileges, 'ALL') || startsWithWords(privileges, 'EXECUTE');
  if (isFunction && isAll) {
    for (const name of names) for (const role of roles) state.functions.get(name).revokedRoles.add(role);
  }
  return null;
}

/** The checks that need the earlier statements of the file. */
const CHECKED_STATEMENTS = [
  ['CREATE TABLE', checkCreateTable],
  ['CREATE FUNCTION', checkCreateFunction],
  ['GRANT', checkGrant],
  ['REVOKE', checkRevoke],
];

const ALLOWED_STATEMENTS = [
  isCreateIndex,
  isAlterTable,
  (tokens) => startsWithWords(tokens, 'COMMENT ON'),
  (tokens) => tokens.length === 1 && (isWord(tokens[0], 'BEGIN') || isWord(tokens[0], 'COMMIT')),
];

/** The problem of one statement, or null. */
function checkStatement(tokens, state) {
  const check = CHECKED_STATEMENTS.find(([words]) => startsWithWords(tokens, words))?.[1];
  if (check) return check(tokens, state);
  return ALLOWED_STATEMENTS.some((isAllowed) => isAllowed(tokens)) ? null : NOT_ALLOWED;
}

/** Each person who can sign in can run a SECURITY DEFINER function, until a REVOKE stops it. */
function checkDefiners({ functions }) {
  return [...functions]
    .filter(([, { isDefiner, revokedRoles }]) => isDefiner && !PUBLIC_ROLES.every((role) => revokedRoles.has(role)))
    .map(([name]) => `the SECURITY DEFINER function ${name} needs REVOKE ALL … FROM PUBLIC, anon, authenticated`);
}

/** @returns {ModeChange | null} */
function readModeChange(tokens) {
  const text = tokens.map((token) => (token.type === 'word' ? token.text.toLowerCase() : token.text)).join(' ');
  const all = ALL_RESTAURANTS_CHANGE.exec(text);
  if (all) return { feature: all[1], restaurantId: null, mode: all[2] };
  const one = ONE_RESTAURANT_CHANGE.exec(text);
  if (one) return { feature: one[1], restaurantId: one[3], mode: one[2] };
  return null;
}

/**
 * Check each statement of a new migration against the allow list.
 * @param {string} sql
 * @param {{ olderNames?: () => Set<string> | null }} [options] `olderNames`
 *   returns the names in the older migrations, or null when the gate cannot
 *   read them. Without it, each new function fails.
 * @returns {{ problems: string[], modeChanges: ModeChange[] }}
 */
export function checkMigration(sql, { olderNames = () => null } = {}) {
  let statements;
  try {
    statements = splitStatements(sql);
  } catch (error) {
    return { problems: [error.message], modeChanges: [] };
  }
  const problems = [];
  const modeChanges = [];
  /** @type {MigrationState} */
  const state = { olderNames, tables: new Map(), functions: new Map() };
  for (const statement of statements) {
    const start = statement.replace(/\s+/g, ' ').slice(0, 80);
    const tokens = statementTokens(statement);
    const modeChange = readModeChange(tokens);
    if (modeChange) {
      modeChanges.push(modeChange);
    } else if (/feature_releases/i.test(statement)) {
      problems.push(`the statement names feature_releases, but it is not an exact mode change: ${start}`);
    } else {
      const problem = checkStatement(tokens, state);
      if (problem) problems.push(`${problem}: ${start}`);
    }
  }
  problems.push(...checkDefiners(state));
  return { problems, modeChanges };
}

/** The SQL without comments. Text that the parser cannot read stays as it is. */
function withoutComments(sql) {
  try {
    return splitStatements(sql).join(';\n');
  } catch {
    return sql;
  }
}

/** The names of the objects in one old migration. The schema is not important. */
function objectNames(sql) {
  return [...withoutComments(sql).matchAll(OBJECT_NAME)].map(([, first, second]) =>
    Buffer.from(identifier(second ?? first)).subarray(0, MAX_NAME_BYTES).toString(),
  );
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
const DAY_MS = 24 * HOUR_MS;
// The longest window of the report endpoint, and the shortest window of a step
// that is older than that.
const MAX_REPORT_WINDOW_DAYS = 31;
const MIN_LATE_WINDOW_DAYS = 30;

const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;
const UUID_ONLY = new RegExp(`^${UUID}$`);
const isString = (value) => typeof value === 'string';
const isTime = (value) => isString(value) && ISO_TIME.test(value) && !Number.isNaN(Date.parse(value));
const isCount = (value) => Number.isInteger(value) && value >= 0;

const RESULT_FIELDS = {
  feature: isString,
  step: isString,
  restaurant_id: (value) => value === null || (isString(value) && UUID_ONLY.test(value)),
  checked_at: isTime,
  window_start: isTime,
  window_end: isTime,
  records: isCount,
  wrong: isCount,
  not_known: isCount,
  no_channel: isCount,
  sent: isCount,
  max_rows_in_run: isCount,
  health_percent: (value) => Number.isFinite(value) && value >= 0 && value <= 100,
  secrets_ok: (value) => typeof value === 'boolean',
};

function isObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * A gate result has only the exact fields. Another field can hold personal data,
 * and the repository is public.
 */
function checkResultFields(result) {
  if (!isObject(result)) return ['the result is not a JSON object'];
  // Only a demo must show `sent`. A replay sends nothing, so its file has no `sent`.
  const isOptional = (field) => field === 'sent' && result.step !== 'demo' && !Object.hasOwn(result, field);
  const badFields = Object.entries(RESULT_FIELDS)
    .filter(([field]) => !isOptional(field))
    .filter(([field, isValid]) => !Object.hasOwn(result, field) || !isValid(result[field]))
    .map(([field]) => `${field} is missing or has the wrong type`);
  const otherFields = Object.keys(result)
    .filter((field) => !Object.hasOwn(RESULT_FIELDS, field))
    .map((field) => `${JSON.stringify(field)} is not a field of a gate result`);
  return [...badFields, ...otherFields];
}

/**
 * Check one gate result for a change to `on`.
 * @param {unknown} result
 * @param {ModeChange} change
 * @param {Date} now
 * @returns {string[]}
 */
export function checkGateResult(result, change, now) {
  const badFields = checkResultFields(result);
  if (badFields.length > 0) return badFields;

  const steps = change.restaurantId === null ? ['first'] : ['record', 'demo'];
  const hoursBetween = (start, end) => (Date.parse(end) - Date.parse(start)) / HOUR_MS;
  const ageHours = hoursBetween(result.checked_at, now.toISOString());
  const windowAgeHours = hoursBetween(result.window_end, now.toISOString());
  const windowHours = hoursBetween(result.window_start, result.window_end);
  const isDemo = result.step === 'demo';
  const minWindowHours = isDemo ? 0 : MIN_WINDOW_HOURS;
  const rules = [
    [result.feature === change.feature, `feature is ${result.feature}, not ${change.feature}`],
    [steps.includes(result.step), `step is ${result.step}, not ${steps.join(' or ')}`],
    [ageHours <= MAX_AGE_HOURS, `checked_at is more than ${MAX_AGE_HOURS} hours old`],
    [ageHours >= 0, 'checked_at is later than now'],
    [hoursBetween(result.window_end, result.checked_at) >= 0, 'window_end is later than checked_at'],
    [windowAgeHours <= MAX_AGE_HOURS, `window_end is more than ${MAX_AGE_HOURS} hours old`],
    [windowHours >= minWindowHours, `the window is less than ${minWindowHours} hours`],
    [result.wrong === 0, `wrong is ${result.wrong}, not 0`],
    [result.max_rows_in_run <= MAX_ROWS_IN_RUN, `max_rows_in_run is more than ${MAX_ROWS_IN_RUN}`],
    [result.secrets_ok, 'secrets_ok is not true'],
    [!isDemo || result.records === DEMO_RECORDS, `records is ${result.records}, not ${DEMO_RECORDS}`],
    // `records` also counts a row whose message did not go out.
    [!isDemo || result.sent === DEMO_RECORDS, `sent is ${result.sent}, not ${DEMO_RECORDS}`],
    [!isDemo || result.no_channel === 0, `no_channel is ${result.no_channel}, not 0`],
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

const STEPS = ['replay', 'record', 'demo', 'first', 'all', 'done'];

/** The earlier steps of a release, in the order in which they started. */
const historyOf = (release) => (Array.isArray(release?.history) ? release.history : []);

/** All steps of a release: the history in order, then the present step. */
const stepsOf = (release) => [...historyOf(release), release];

/** The last entry of the step `all` in the history. A rollback or the step `done` writes it. */
const lastAll = (release) => historyOf(release).findLast((entry) => entry?.step === 'all');

/** A start or an end is good when it is a time and not later than now. */
const isGoodTime = (time, now) => isTime(time) && Date.parse(time) <= now.getTime();

/** The name of a history entry in a problem text. The first entry has the number 1. */
const entryName = (entry, index) => `the history entry ${index + 1} (${entry?.step})`;

/** Compare two values of a JSON file. A bad value can be an object. */
const isSameValue = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Find why the evidence of a step does not count. Return null when it counts.
 */
function whyNotCounted(release, step) {
  const steps = stepsOf(release);
  const index = steps.findLastIndex((entry) => entry?.step === step);
  const startedAt = steps[index]?.started_at;
  if (!isTime(startedAt)) return `the release file of the base gives no started_at for the step ${step}`;

  // An earlier step that starts again makes the result of each later step old.
  // A step that is not in STEPS has the index -1, and is thus also earlier.
  // An entry can be null, so test the index and not the entry.
  const earlier = steps.findIndex((entry, at) => at > index && STEPS.indexOf(entry?.step) < STEPS.indexOf(step));
  if (earlier !== -1) {
    return `the result of the step ${step} is old, because the earlier step ${steps[earlier]?.step} started after it`;
  }

  // A step that starts after a rollback from `all` must not have its old start.
  // After a rollback to `first`, the results of `record` and `demo` stay good,
  // but only when `record` has a start.
  const all = lastAll(release);
  const hasRecord = isTime(steps.findLast((entry) => entry?.step === 'record')?.started_at);
  const mustStartAfterAll = all && (step === 'first' || !hasRecord || index > steps.lastIndexOf(all));
  // An end that is not a time gives NaN, and then each start is old.
  if (mustStartAfterAll && !(Date.parse(startedAt) >= Date.parse(all.ended_at))) {
    return `the step ${step} started before the end of the last step all`;
  }
  return null;
}

/**
 * A gate counts evidence from the start of its step only. The start comes from
 * the release file of the base, because the PR can change its own copy. A
 * replay reads data of the past, so it has no start.
 */
function checkWindowStart({ step, window_start: windowStart, window_end: windowEnd }, releaseText) {
  if (step === 'replay') return [];
  const release = parseObject(releaseText);
  const problem = whyNotCounted(release, step);
  if (problem) return [problem];
  const startedAt = stepsOf(release).findLast((entry) => entry?.step === step).started_at;
  const start = Date.parse(windowStart);
  const started = Date.parse(startedAt);
  const end = Date.parse(windowEnd);
  if (start === started) return [];
  if (start < started) return [`window_start is before the start of the step ${step}`];
  // A later start can leave out a wrong reminder. Permit it only for a step
  // that is too old for one report.
  if (end - started <= MAX_REPORT_WINDOW_DAYS * DAY_MS) return [`window_start is not the start of the step ${step}`];
  if (end - start >= MIN_LATE_WINDOW_DAYS * DAY_MS) return [];
  return [
    `window_start is later than the start of the step ${step}, and the window is less than ${MIN_LATE_WINDOW_DAYS} days`,
  ];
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

/** In these steps, the feature is on for all restaurants. */
const isOnForAll = (release) => ['all', 'done'].includes(release?.step);

/**
 * After a rollback, an earlier step is the present step with no start time, and
 * `all` is the last step of the history. Its end is the time of the rollback,
 * and not an end that the base has already.
 */
function isRollback(base, head, now) {
  if (!['first', 'record'].includes(head?.step) || head.started_at !== null) return false;
  const all = lastAll(head);
  if (!all || head.history.at(-1) !== all || !isGoodTime(all.ended_at, now)) return false;
  const end = Date.parse(all.ended_at);
  const baseEnd = lastAll(base)?.ended_at;
  if (isGoodTime(baseEnd, now) && end <= Date.parse(baseEnd)) return false;
  // `checkValues` finds an end that is not good.
  return head.history.every((entry) => !isGoodTime(entry?.ended_at, now) || Date.parse(entry.ended_at) <= end);
}

function rollbackProblem(releasePath, base, now) {
  const baseEnd = lastAll(base)?.ended_at;
  return (
    `${releasePath}: a rollback from the step ${base.step} must go back to an earlier step. ` +
    'In this file, write "step": "first", or "record" when a reminder was wrong. Write "started_at": null. ' +
    'Make "all" the last entry of "history", with the time of the rollback in "ended_at"' +
    (isGoodTime(baseEnd, now) ? `. This "ended_at" must be later than ${baseEnd}` : '')
  );
}

/**
 * A rollback for all restaurants must also change the release file. When the
 * base has a step that is not known, the mode `off` is possible. The mode
 * `record` is possible only when the PR corrects a step that is a text.
 */
function checkRollback(releasePath, mode, { readBase, readHead, now }) {
  const text = readBase(releasePath);
  if (text === null) return [];
  const base = parseObject(text);
  const head = parseObject(readHead(releasePath));
  if (!STEPS.includes(base?.step)) {
    const isText = isString(base?.step);
    const canPass = mode === 'off' ? isText || readRestaurants(text) !== null : isText && STEPS.includes(head?.step);
    if (canPass) return [];
    return [`${releasePath}: the gate cannot read the step in the base`];
  }
  if (!isOnForAll(base) || isRollback(base, head, now)) return [];
  return [rollbackProblem(releasePath, base, now)];
}

/**
 * The scope of the record: the id of the first restaurant, or null for all
 * restaurants. Without it, the proof of one restaurant could hide the wrong
 * records of the others.
 */
const recordScope = (release) => release?.record_restaurant ?? null;

/**
 * A record of one restaurant runs in the first restaurant, and the release file
 * of the PR must show it. The PR that starts the record can add this file.
 * `checkReleaseFile` keeps the ids of the base.
 */
function checkRecordStart(releasePath, restaurantId, { readHead }) {
  const text = readHead(releasePath);
  const head = parseObject(text);
  if (restaurantId === null) {
    if (recordScope(head) === null) return [];
    return [`${releasePath}: a record of all restaurants must have no "record_restaurant"`];
  }
  if (readRestaurants(text)?.first !== restaurantId) {
    return [`${releasePath}: the restaurant ${restaurantId} is not the first restaurant of the release file`];
  }
  if (head.step === 'record' && head.started_at === null && recordScope(head) === restaurantId) return [];
  return [
    `${releasePath}: a PR that starts the record of one restaurant must write "step": "record", "started_at": null and its id in "record_restaurant"`,
  ];
}

/**
 * A record with another scope is a new record. Thus the step starts again, and the
 * history keeps the start of the old record: `checkNewStarts` then refuses this
 * start for the new one. A PR that sets the mode `off` can keep a bad scope of the
 * base, or correct it to null.
 */
function checkRecordScope(path, base, head, isOff = false) {
  const scope = recordScope(head);
  if (isOff && (scope === null || isSameValue(scope, recordScope(base)))) return [];
  if (scope !== null && scope !== head.restaurants?.first) {
    return [`${path}: record_restaurant must be null or the id of the first restaurant`];
  }
  if (base === null || scope === recordScope(base)) return [];
  if (head?.step !== 'record' || head.started_at !== null) {
    return [`${path}: a PR that changes record_restaurant must write "step": "record" and "started_at": null`];
  }
  if (base.step !== 'record' || !isTime(base.started_at)) return [];
  const old = historyOf(head).at(-1);
  const isKept = historyOf(head).length > historyOf(base).length && old?.step === 'record' && isSameTime(old.started_at, base.started_at);
  return isKept ? [] : [`${path}: a PR that changes record_restaurant must add the old record at the end of the history`];
}

function checkModeChange(change, context) {
  const { readBase, readHead, now } = context;
  const releasePath = `${RELEASES}${change.feature}.json`;
  const restaurants = readRestaurants(readBase(releasePath));
  if (restaurants && change.restaurantId === restaurants.demo) {
    const problems = checkDemoRestaurant(releasePath, restaurants.demo);
    if (problems.length > 0) return problems;
  }
  if (change.mode !== 'on') {
    return [
      ...(change.restaurantId === null ? checkRollback(releasePath, change.mode, context) : []),
      ...(change.mode === 'record' ? checkRecordStart(releasePath, change.restaurantId, context) : []),
    ];
  }
  if (!restaurants) return [`${releasePath}: the base has no release file with a demo and a first restaurant`];
  const steps = stepsBefore(change, restaurants);
  if (!steps) return [`${releasePath}: the base does not name the restaurant ${change.restaurantId}`];
  // The result of `first` turned the feature on already. It cannot do it again.
  const base = parseObject(readBase(releasePath));
  if (change.restaurantId === null && isOnForAll(base)) {
    return [`${releasePath}: the step of the base is ${base.step}, so the result of first is not new`];
  }
  // Without the step `all` in the release file, the next PR can use the result again.
  const head = parseObject(readHead(releasePath));
  if (change.restaurantId === null && (head?.step !== 'all' || head.started_at !== null)) {
    return [
      `${releasePath}: a PR that sets the mode on for all restaurants must write "step": "all" and "started_at": null, and move the step ${base.step} to the history`,
    ];
  }

  const restaurantOfStep = { ...restaurants, record: recordScope(base) };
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
    if (problems.length === 0) problems.push(...checkWindowStart(result, readBase(releasePath)));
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

/** The time in the name of a migration. Supabase runs the migrations in this order. */
function migrationTime(path) {
  return MIGRATION_PATH.exec(path)?.[1];
}

/** The migrations that run before `path`: the base and the other new files of the PR. */
function readOlderMigrations(path, { files, listBase, readBase, readHead }) {
  const newPaths = files.map((file) => file.path).filter((other) => migrationTime(other) && other < path);
  return [
    ...listBase(MIGRATIONS).map((older) => ({ path: older, read: readBase })),
    ...newPaths.map((older) => ({ path: older, read: readHead })),
  ];
}

/** The names in the older migrations. Return null when the gate cannot read one of them. */
function readOlderNames(migrations) {
  const names = new Set();
  for (const { path, read } of migrations) {
    const sql = read(path);
    if (sql === null) return null;
    for (const name of objectNames(sql)) names.add(name);
  }
  return names;
}

function checkMigrationFile(file, context) {
  if (file.from?.startsWith(MIGRATIONS)) return [`${file.from}: a PR cannot move an old migration`];
  if (!file.path.startsWith(MIGRATIONS)) return [];
  if (!['A', 'R', 'C'].includes(file.status)) return [`${file.path}: a PR cannot change an old migration`];
  const time = migrationTime(file.path);
  if (!time) return [`${JSON.stringify(file.path)}: the name must be a 14-digit timestamp, then _name.sql`];
  if (!context.listBase || !context.readAttributes) return [`${file.path}: the gate has no data of the old migrations`];
  const sql = context.readHead(file.path);
  if (sql === null) return [`${file.path}: the gate cannot read the migration`];

  const older = readOlderMigrations(file.path, context);
  const latest = older.map(({ path }) => migrationTime(path)).filter(Boolean).sort().at(-1);
  let names;
  const olderNames = () => (names ??= readOlderNames(older));
  const { problems, modeChanges } = checkMigration(sql, { olderNames });
  if (latest && time <= latest) problems.push(`the timestamp must be later than ${latest}`);
  for (const attribute of context.readAttributes(file.path)) problems.push(`the file has the git attribute ${attribute}`);
  return [
    ...problems.map((problem) => `${file.path}: ${problem}`),
    ...modeChanges.flatMap((change) => checkModeChange(change, context)),
  ];
}

/**
 * Check the data in each gate file that the PR adds or changes. A result that
 * does not permit a mode change is a correct file.
 */
function checkGateFile(file, { readBase, readHead }) {
  if (!file.path.startsWith(GATES) || file.status === 'D') return [];
  const [, feature, step] = GATE_PATH.exec(file.path) ?? [];
  if (!feature) return [`${JSON.stringify(file.path)}: a gate file must be <feature>/<step>.json`];
  const text = readHead(file.path);
  const result = parseObject(text);
  const problems = checkResultFields(result);
  if (problems.length === 0) {
    if (result.feature !== feature) problems.push('feature is not the name of the directory');
    if (result.step !== step) problems.push('step is not the name of the file');
    // JSON.parse drops the first value of a field that occurs two times.
    if (JSON.stringify(result) !== text.replace(/\s+/g, '')) problems.push('the file has more text than its fields');
  }
  if (problems.length === 0) problems.push(...checkWindowStart(result, readBase(`${RELEASES}${feature}.json`)));
  return problems.map((problem) => `${file.path}: ${problem}`);
}

/** The demo restaurant of a new release file must be on the demo list. */
function checkNewReleaseFile(path, { readHead, now }) {
  const release = parseObject(readHead(path));
  const demo = release?.restaurants?.demo;
  if (!isString(demo)) return [`${path}: the gate cannot read the demo restaurant`];
  return [
    ...checkDemoRestaurant(path, demo),
    ...checkRecordScope(path, null, release),
    ...checkEndOfAll(path, release, now),
    ...checkValues(path, null, release, now, false),
  ];
}

/** The end of `all` shows which proof is old. Thus it must be correct. */
function checkEndOfAll(path, release, now) {
  const all = lastAll(release);
  if (!all || isGoodTime(all.ended_at, now)) return [];
  return [`${path}: the last step all in the history must have an ended_at that is a time and not later than now`];
}

/**
 * A PR that changes the step adds the step of the base to the history. Without
 * this entry, an old result can become good again. `all` is in the history
 * before the step `done`.
 */
function checkStepInHistory(path, base, head) {
  if (!STEPS.includes(base?.step) || head?.step === base.step) return [];
  const isDone = base.step === 'done';
  const step = isDone ? 'all' : base.step;
  const history = historyOf(head);
  const isAdded = isDone || history.length > historyOf(base).length;
  if (isAdded && history.at(-1)?.step === step) return [];
  return [`${path}: a PR that changes the step must add the step ${step} of the base at the end of the history`];
}

/**
 * Each entry of the base stays at the same place of the history, with the same
 * step, the same start and an end that is not earlier. A PR can correct a step,
 * a start or an end that is not good in the base. `checkValues` decides if a PR
 * can keep an entry that is null.
 */
function checkKeptHistory(path, base, head, now) {
  const history = historyOf(head);
  const problems = [];
  for (const [index, old] of historyOf(base).entries()) {
    const entry = history[index];
    if (old === null && entry === null) continue;
    const isCorrection = !STEPS.includes(old?.step) && STEPS.includes(entry?.step);
    if (!entry || (!isSameValue(entry.step, old?.step) && !isCorrection)) {
      // The next entries can have only the same cause.
      return [...problems, `${path}: a PR cannot remove, move or change ${entryName(old, index)} of the base`];
    }
    if (isGoodTime(old?.started_at, now) && !isSameTime(entry.started_at, old.started_at)) {
      problems.push(startProblem(path, entry, index));
    }
    if (isGoodTime(old?.ended_at, now) && Date.parse(entry.ended_at) < Date.parse(old.ended_at)) {
      problems.push(`${path}: ended_at of ${entryName(entry, index)} cannot be earlier than in the base`);
    }
  }
  return problems;
}

const isSameTime = (a, b) => isTime(a) && Date.parse(a) === Date.parse(b);

const startProblem = (path, entry, index) =>
  `${path}: started_at of ${entryName(entry, index)} must be the started_at of the base`;

/** The entry of the old step keeps the start that the step has in the base. */
function checkMovedStart(path, base, head, now) {
  const isMoved = STEPS.includes(base?.step) && base.step !== 'done' && head?.step !== base.step;
  if (!isMoved || !isGoodTime(base.started_at, now)) return [];
  const history = historyOf(head);
  const entry = history.at(-1);
  return isSameTime(entry?.started_at, base.started_at) ? [] : [startProblem(path, entry, history.length - 1)];
}

/**
 * The steps start in the order of the history, and the present step is the last.
 * Without this rule, a new entry or the present step with an old start makes the
 * old result good again. A PR can keep the present step of the base, but then a
 * new entry cannot start later than that step.
 */
function checkNewStarts(path, base, head, now) {
  const oldSteps = stepsOf(base);
  const isSame = head?.step === base?.step && head?.started_at === base?.started_at;
  const steps = isSame ? historyOf(head) : stepsOf(head);
  return steps.flatMap((entry, index) => {
    const old = oldSteps[index];
    const isOld = old?.step === entry?.step && old?.started_at === entry?.started_at;
    if (isOld) return [];
    const start = Date.parse(entry?.started_at);
    if (isSame && start > Date.parse(head.started_at)) {
      return [`${path}: started_at of ${entryName(entry, index)} is later than the start of the present step (${head.step})`];
    }
    if (!isGoodTime(entry?.started_at, now)) return [];
    const isLater = steps.slice(0, index).every((earlier) => {
      if (!isGoodTime(earlier?.started_at, now)) return true;
      const earlierStart = Date.parse(earlier.started_at);
      return earlier.step === entry.step ? earlierStart < start : earlierStart <= start;
    });
    const name = entry === head ? `the present step (${entry.step})` : entryName(entry, index);
    return isLater ? [] : [`${path}: started_at of ${name} is not later than an earlier entry`];
  });
}

/**
 * Each step must be known, and each entry must have a good end. `checkEndOfAll`
 * checks the end of the last `all`. A PR that sets the mode `off` can keep a bad
 * value of the base.
 */
function checkValues(path, base, head, now, isOff) {
  const canKeep = (old, entry, field) =>
    isOff && (isObject(old) && isObject(entry) ? isSameValue(old[field], entry[field]) : isSameValue(old, entry));
  const problems = [];
  if (!STEPS.includes(head?.step) && !canKeep(base, head, 'step')) {
    problems.push(`${path}: the step ${head?.step} is not known`);
  }
  const all = lastAll(head);
  for (const [index, entry] of historyOf(head).entries()) {
    const old = historyOf(base)[index];
    if (!STEPS.includes(entry?.step) && !canKeep(old, entry, 'step')) {
      problems.push(`${path}: ${entryName(entry, index)} has a step that is not known`);
    }
    if (entry !== all && !isGoodTime(entry?.ended_at, now) && !canKeep(old, entry, 'ended_at')) {
      problems.push(`${path}: ${entryName(entry, index)} must have an ended_at that is a time and not later than now`);
    }
  }
  return problems;
}

/**
 * From `all` and `done`, a release file can go forward, or back to an earlier
 * step. A later PR must keep the end of `all`. It can only correct an end that is
 * not a time or is later than now.
 */
function checkReleaseStep(path, base, head, now, isOff) {
  const isStillAll = base?.step === 'all' && head?.step === 'all' && (base.started_at === null || isTime(head.started_at));
  if (isOnForAll(base) && head?.step !== 'done' && !isStillAll && !isRollback(base, head, now)) {
    return [rollbackProblem(path, base, now)];
  }
  const baseAll = lastAll(base);
  const headAll = lastAll(head);
  const isEarlier = isGoodTime(baseAll?.ended_at, now) && Date.parse(headAll?.ended_at) < Date.parse(baseAll.ended_at);
  if (baseAll && (!headAll || isEarlier)) {
    return [`${path}: a PR cannot remove the last step all from the history, or give it an earlier ended_at`];
  }
  const keepsBadEnd = isOff && Boolean(baseAll) && headAll.ended_at === baseAll.ended_at;
  const endProblems = keepsBadEnd ? [] : checkEndOfAll(path, head, now);
  const stepProblems = checkStepInHistory(path, base, head);
  if (stepProblems.length > 0) return [...endProblems, ...stepProblems];
  return [
    ...endProblems,
    ...checkKeptHistory(path, base, head, now),
    ...checkMovedStart(path, base, head, now),
    ...checkNewStarts(path, base, head, now),
    ...checkValues(path, base, head, now, isOff),
  ];
}

/**
 * Find if the PR sets the mode `off`, and no other mode, for the feature of a
 * release file.
 */
function setsModeOff(releasePath, { files, readHead }) {
  const changes = files
    .filter((file) => file.status !== 'D' && migrationTime(file.path))
    .flatMap((file) => checkMigration(readHead(file.path) ?? '', { olderNames: () => new Set() }).modeChanges)
    .filter((change) => `${RELEASES}${change.feature}.json` === releasePath);
  return changes.length > 0 && changes.every((change) => change.mode === 'off');
}

/**
 * A PR can change a release file, but not its demo or its first restaurant. It
 * can change the step `all` or `done` only as `checkReleaseStep` permits.
 */
function checkReleaseFile(file, context) {
  const { readBase, readHead, now } = context;
  return touchedPaths(file)
    .filter((path) => path.startsWith(RELEASES) && path.endsWith('.json'))
    .flatMap((path) => {
      const baseText = readBase(path);
      if (baseText === null) {
        const isNew = path === file.path && file.status !== 'D';
        return isNew ? checkNewReleaseFile(path, context) : [];
      }
      const headText = readHead(path);
      const base = readRestaurants(baseText);
      const head = readRestaurants(headText);
      if (base && head && base.demo === head.demo && base.first === head.first) {
        const [baseRelease, headRelease] = [parseObject(baseText), parseObject(headText)];
        const isOff = setsModeOff(path, context);
        return [
          ...checkRecordScope(path, baseRelease, headRelease, isOff),
          ...checkReleaseStep(path, baseRelease, headRelease, now, isOff),
        ];
      }
      return [`${path}: a PR cannot change the demo or the first restaurant`];
    });
}

/**
 * Check the changes of one PR.
 * @param {{
 *   files: ChangedFile[],
 *   readBase: (path: string) => string | null,
 *   readHead: (path: string) => string | null,
 *   listBase?: (directory: string) => string[],
 *   readAttributes?: (path: string) => string[],
 *   now: Date,
 * }} input `readBase` and `readHead` return null when the file does not exist.
 *   `listBase` returns the paths of the files in a directory of the base.
 *   `readAttributes` returns the names of the git attributes that change the
 *   text of a file in a checkout. Without one of these two functions, each new
 *   migration fails.
 * @returns {{ ok: boolean, problems: string[] }}
 */
export function evaluate({ files, readBase, readHead, listBase, readAttributes, now }) {
  const context = { files, readBase, readHead, listBase, readAttributes, now };
  const problems = files.flatMap((file) => [
    ...checkProtectedPaths(file),
    ...checkMigrationFile(file, context),
    ...checkReleaseFile(file, context),
    ...checkGateFile(file, context),
  ]);
  // The mode change and the release file can give the same rollback problem.
  return { ok: problems.length === 0, problems: [...new Set(problems)] };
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

/** List the files in a directory of one commit. */
function commitLister(commit) {
  return (directory) =>
    git(['--literal-pathspecs', 'ls-tree', '-r', '-z', '--name-only', commit, '--', directory]).split('\0').filter(Boolean);
}

/** Read the text attributes that a path has in one of the commits. */
function attributeReader(commits) {
  return (path) => {
    const found = commits.flatMap((commit) => {
      const output = git(['check-attr', '-z', `--source=${commit}`, ...TEXT_ATTRIBUTES, '--', path]).split('\0');
      // The output has three parts for each attribute: the path, the attribute and its value.
      return TEXT_ATTRIBUTES.filter((attribute, i) => {
        if (output[3 * i + 1] !== attribute) throw new Error(`git check-attr gave no value for ${attribute}`);
        return output[3 * i + 2] !== 'unspecified';
      });
    });
    return [...new Set(found)];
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
    listBase: commitLister(base),
    readAttributes: attributeReader([base, head]),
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
