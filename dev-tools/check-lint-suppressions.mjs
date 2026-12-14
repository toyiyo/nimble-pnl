#!/usr/bin/env node
/**
 * check-lint-suppressions — keep eslint-suppressions.json a one-way ratchet.
 *
 * The file suppresses the existing `@typescript-eslint/no-explicit-any` errors
 * while the lint slices fix them (docs/LINT.md). A PR can lower a count or
 * delete an entry. This check fails when a PR:
 *   - suppresses a rule other than `@typescript-eslint/no-explicit-any`;
 *   - raises the count of an entry;
 *   - holds a count that is not a whole number of 0 or more;
 *   - adds an entry. A new key passes only when all of these are true:
 *       - git shows a rename from an old key;
 *       - the PR deletes the old key;
 *       - the count does not go up.
 * These conditions also block a higher total.
 *
 * Usage:
 *   node dev-tools/check-lint-suppressions.mjs [--base <ref>]
 *     Compares the file at the merge base with <ref> (default origin/main)
 *     with the file in the working tree.
 *   node dev-tools/check-lint-suppressions.mjs --left <paths...>
 *     Fails when a key under one of the paths is still in the file. A path
 *     can be a file or a folder, relative to the current folder.
 * The tool runs from the repository root.
 * Exit code: 0 when the check passes, 1 when it fails, 2 on a usage error.
 */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { parseArgs } from 'node:util';
import { changedPaths, chdirToRepoRoot, git, mergeBase, repoRoot, runCli } from './lint-git.mjs';

const SUPPRESSIONS_FILE = 'eslint-suppressions.json';
const ALLOWED_RULE = '@typescript-eslint/no-explicit-any';
const USAGE =
  'Usage: node dev-tools/check-lint-suppressions.mjs [--base <ref>]\n' +
  '       node dev-tools/check-lint-suppressions.mjs --left <paths...>';

function countOf(rules) {
  return rules?.[ALLOWED_RULE]?.count ?? 0;
}

function totalCount(suppressions) {
  return Object.values(suppressions).reduce((sum, rules) => sum + countOf(rules), 0);
}

const has = (suppressions, key) => Object.hasOwn(suppressions, key);

/** ESLint compares counts as numbers. A string such as "13" compares as text here. */
function isValidCount(count) {
  return Number.isSafeInteger(count) && count >= 0;
}

/** A problem for each entry whose count is not a whole number of 0 or more. */
function countProblems(suppressions, prefix) {
  const problems = [];
  for (const [key, rules] of Object.entries(suppressions)) {
    const holdsRule = has(rules, ALLOWED_RULE) || Object.keys(rules).length === 0;
    if (holdsRule && !isValidCount(rules[ALLOWED_RULE]?.count)) {
      problems.push(`${prefix}${key}: the count is not a whole number of 0 or more.`);
    }
  }
  return problems;
}

/**
 * Compare two parsed suppressions files. Either side is null when the file
 * does not exist. `renames` is the list of git renames ({ from, to }) between
 * the two sides. Returns { ok, problems }.
 */
export function compareSuppressions(base, head, renames = []) {
  const problems = [];
  if (head === null) return { ok: true, problems };

  for (const [key, rules] of Object.entries(head)) {
    for (const rule of Object.keys(rules)) {
      if (rule !== ALLOWED_RULE) problems.push(`${key}: suppresses "${rule}". Only ${ALLOWED_RULE} can have an entry.`);
    }
  }
  problems.push(...countProblems(head, ''));
  if (base === null) return { ok: problems.length === 0, problems };
  problems.push(...countProblems(base, 'base: '));

  for (const [key, rules] of Object.entries(head)) {
    if (has(base, key)) {
      if (countOf(rules) > countOf(base[key])) {
        problems.push(`${key}: count goes up from ${countOf(base[key])} to ${countOf(rules)}.`);
      }
      continue;
    }
    const rename = renames.find((r) => r.to === key && has(base, r.from) && !has(head, r.from));
    if (!rename) {
      problems.push(`${key}: new entry. Fix the new any with a type. A new key needs a git rename from an old key.`);
    } else if (countOf(rules) > countOf(base[rename.from])) {
      problems.push(`${key}: count goes up from ${countOf(base[rename.from])} (as ${rename.from}) to ${countOf(rules)}.`);
    }
  }
  return { ok: problems.length === 0, problems };
}

/** True when `git show <commit>:<path>` failed only because the path is not in the commit. */
export function isMissingPathError(stderr) {
  return /does not exist in '|exists on disk, but not in '/.test(stderr);
}

/** True for a path from `toRepoPaths` that points outside the repository. */
export function isOutsideRepo(p) {
  return p === '..' || p.startsWith('../') || path.isAbsolute(p);
}

/** Make each path relative to the repository root. Delete a trailing slash. */
export function toRepoPaths(paths, cwd, root) {
  return paths.map((p) => path.relative(root, path.resolve(cwd, p)).split(path.sep).join('/'));
}

/**
 * The keys that are one of `paths`, or that are under a folder in `paths`.
 * The empty path is the repository root.
 */
export function keysLeft(suppressions, paths) {
  if (suppressions === null) return [];
  return Object.keys(suppressions).filter((key) =>
    paths.some((p) => p === '' || key === p || key.startsWith(`${p}/`)),
  );
}

function readAt(commit) {
  let text;
  try {
    text = git(['show', `${commit}:${SUPPRESSIONS_FILE}`]);
  } catch (error) {
    if (isMissingPathError(String(error.stderr ?? ''))) return null;
    throw error;
  }
  return JSON.parse(text);
}

function readHead() {
  return existsSync(SUPPRESSIONS_FILE) ? JSON.parse(readFileSync(SUPPRESSIONS_FILE, 'utf8')) : null;
}

function checkLeft(argPaths) {
  if (argPaths.length === 0) {
    console.error(`--left needs at least one path.\n${USAGE}`);
    return 2;
  }
  const cwd = process.cwd();
  const root = repoRoot();
  const missing = argPaths.filter((p) => !existsSync(path.resolve(cwd, p)));
  if (missing.length > 0) {
    console.error(`not on disk: ${missing.join(', ')}`);
    return 2;
  }
  const paths = toRepoPaths(argPaths, cwd, root);
  const outside = argPaths.filter((_, i) => isOutsideRepo(paths[i]));
  if (outside.length > 0) {
    console.error(`outside the repository: ${outside.join(', ')}`);
    return 2;
  }
  chdirToRepoRoot();
  const left = keysLeft(readHead(), paths);
  for (const key of left) console.log(`entry left: ${key}`);
  console.log(`${paths.length} slice path(s), ${left.length} key(s) left.`);
  return left.length === 0 ? 0 : 1;
}

function checkRatchet(ref) {
  chdirToRepoRoot();
  const base = mergeBase(ref);
  const baseSuppressions = readAt(base);
  const headSuppressions = readHead();
  const renames = changedPaths(base)
    .filter((entry) => entry.status === 'R')
    .map((entry) => ({ from: entry.from, to: entry.path }));
  const { ok, problems } = compareSuppressions(baseSuppressions, headSuppressions, renames);
  for (const problem of problems) console.log(`::error file=${SUPPRESSIONS_FILE}::${problem}`);
  const before = baseSuppressions === null ? 'none' : totalCount(baseSuppressions);
  const after = headSuppressions === null ? 'none' : totalCount(headSuppressions);
  console.log(`${SUPPRESSIONS_FILE}: ${before} at merge base ${base.slice(0, 7)}, ${after} now. ${ok ? 'OK' : 'FAILED'}.`);
  return ok ? 0 : 1;
}

export function main(argv) {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      strict: true,
      options: { base: { type: 'string', default: 'origin/main' }, left: { type: 'boolean', default: false } },
    });
  } catch (error) {
    console.error(`${error.message}\n${USAGE}`);
    return 2;
  }
  if (parsed.values.left) return checkLeft(parsed.positionals);
  if (parsed.positionals.length > 0) {
    console.error(USAGE);
    return 2;
  }
  return checkRatchet(parsed.values.base);
}

runCli(import.meta.url, main, 'check-lint-suppressions');
