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
 *   3. Adds a migration with a UUID. The product is open source, and an install
 *      must not get the restaurant of another one.
 *   4. Turns a feature on for all restaurants. The owner decides that.
 *
 * The gates of a trial are in the database of each install: `set_feature_mode`.
 * See docs/FEATURE_RELEASES.md.
 *
 * A new function must have a new name. The gate compares the name with the
 * migrations of the base and with a list of the built-in names. The gate does
 * not know an object that a person made in the database with no migration.
 *
 * The tool reads the PR head as data only. It does not run code from it.
 *
 * Usage: node dev-tools/factory-gate.mjs --base <ref> --head <ref>
 *   The tool checks the changes from the merge base to <head>.
 * Exit code: 0 when the PR passes, 1 when it fails, 2 on a usage error or a
 * tool error.
 */
import { parseArgs } from 'node:util';
import { POSTGRES_FUNCTION_NAMES } from './lib/postgres-function-names.mjs';
import { splitStatements, tokenize } from './lib/sql-statements.mjs';
import { chdirToRepoRoot, git, parseNameStatus, runCli } from './lint-git.mjs';

/**
 * @typedef {{ feature: string, mode: 'off' | 'on' }} ModeChange
 * @typedef {{ status: string, path: string, from?: string }} ChangedFile
 */

const USAGE = 'Usage: node dev-tools/factory-gate.mjs --base <ref> --head <ref>';

const MIGRATIONS = 'supabase/migrations/';

const MIGRATION_PATH = /^supabase\/migrations\/(\d{14})_[\w.-]+\.sql$/;

/** With these attributes, the text in a checkout is not the text that the gate reads. */
const TEXT_ATTRIBUTES = ['working-tree-encoding', 'filter', 'ident'];

/** `**` matches directories, `*` matches in one path part. */
const PROTECTED_PATHS = [
  // The gate itself
  '.github/**',
  'dev-tools/factory-gate.mjs',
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

/**
 * A UUID in a migration is a row of one install, for example its restaurant.
 * Postgres reads a hyphen after each four digits, or none. The gate cannot find a
 * UUID that SQL joins from parts. An `E''` string can also
 * hide one: in it, Postgres reads each backslash as an escape.
 */
const UUID = /(?<![0-9a-z])(?:[0-9a-f]{4}-?){7}[0-9a-f]{4}(?![0-9a-z])/i;
const HIDDEN_TEXT = /\bE'(?:[^'\\]|'')*\\/i;

// The two mode changes that a migration can make, for all restaurants of each install.
const ALL_OFF = sqlRegex("select public . stop_feature_for_all ( '([a-z0-9_]+)' )");
const ALL_ON = sqlRegex("select public . release_feature_to_all ( '([a-z0-9_]+)' )");

/** In the template, a parenthesis with a space at each side is SQL text. */
function sqlRegex(template) {
  return new RegExp(`^${template.replace(/(?<= |^)([().])(?= |$)/g, '\\$1')}$`);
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
  const [, off] = ALL_OFF.exec(text) ?? [];
  if (off) return { feature: off, mode: 'off' };
  const [, on] = ALL_ON.exec(text) ?? [];
  return on ? { feature: on, mode: 'on' } : null;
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
    } else if (/feature_(?:releases|trial|status|for_all|mode|gate)|_gate_report|(?:release|stop)_feature_/i.test(statement)) {
      problems.push(`the statement names a part of the release control, so the owner decides: ${start}`);
    } else {
      const problem = checkStatement(tokens, state);
      if (problem) problems.push(`${problem}: ${start}`);
    }
  }
  problems.push(...checkDefiners(state));
  if (HIDDEN_TEXT.test(sql)) problems.push('the file has a string with an escape, so the gate cannot read its text');
  if (UUID.test(sql)) problems.push('the file has a UUID. A migration must be correct for each install');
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
    ...modeChanges
      .filter(({ mode }) => mode === 'on')
      .map(({ feature }) => `${file.path}: only the owner can turn ${feature} on for all restaurants`),
  ];
}

/**
 * Check the changes of one PR.
 * @param {{
 *   files: ChangedFile[],
 *   readBase: (path: string) => string | null,
 *   readHead: (path: string) => string | null,
 *   listBase?: (directory: string) => string[],
 *   readAttributes?: (path: string) => string[],
 * }} input `readBase` and `readHead` return null when the file does not exist.
 *   `listBase` returns the paths of the files in a directory of the base.
 *   `readAttributes` returns the names of the git attributes that change the
 *   text of a file in a checkout. Without one of these two functions, each new
 *   migration fails.
 * @returns {{ ok: boolean, problems: string[] }}
 */
export function evaluate({ files, readBase, readHead, listBase, readAttributes }) {
  const context = { files, readBase, readHead, listBase, readAttributes };
  const problems = files.flatMap((file) => [...checkProtectedPaths(file), ...checkMigrationFile(file, context)]);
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
