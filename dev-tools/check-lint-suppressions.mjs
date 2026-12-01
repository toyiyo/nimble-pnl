#!/usr/bin/env node
/**
 * check-lint-suppressions — keep eslint-suppressions.json a one-way ratchet.
 *
 * The file suppresses the existing `@typescript-eslint/no-explicit-any` errors
 * while the lint slices fix them (docs/LINT.md). A PR can lower a count or
 * delete an entry. This check fails when a PR:
 *   - suppresses a rule other than `@typescript-eslint/no-explicit-any`;
 *   - raises the count of a file;
 *   - adds a file. A new key passes only when git shows a rename from an old
 *     key, the PR deletes the old key, and the count does not go up.
 * These conditions also block a higher total.
 *
 * Usage: node dev-tools/check-lint-suppressions.mjs [--base <ref>]
 *   <ref> defaults to origin/main. The check compares the file at the merge
 *   base with the file in the working tree. It runs from the repository root.
 * Exit code: 0 when the ratchet holds, 1 otherwise.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { changedPaths, chdirToRepoRoot, mergeBase } from './git-name-status.mjs';

const SUPPRESSIONS_FILE = 'eslint-suppressions.json';
const ALLOWED_RULE = '@typescript-eslint/no-explicit-any';
const USAGE = 'Usage: node dev-tools/check-lint-suppressions.mjs [--base <ref>]';

function countOf(rules) {
  return rules?.[ALLOWED_RULE]?.count ?? 0;
}

function totalCount(suppressions) {
  return Object.values(suppressions).reduce((sum, rules) => sum + countOf(rules), 0);
}

const has = (suppressions, key) => Object.hasOwn(suppressions, key);

/**
 * Compare two parsed suppressions files. Either side is null when the file
 * does not exist. `renames` is the list of git renames ({ from, to }) between
 * the two sides. Returns { ok, problems }.
 */
export function compareSuppressions(base, head, renames = []) {
  const problems = [];
  if (head === null) return { ok: true, problems };

  for (const [file, rules] of Object.entries(head)) {
    for (const rule of Object.keys(rules)) {
      if (rule !== ALLOWED_RULE) problems.push(`${file}: suppresses "${rule}". Only ${ALLOWED_RULE} can have an entry.`);
    }
  }
  if (base === null) return { ok: problems.length === 0, problems };

  for (const [file, rules] of Object.entries(head)) {
    if (has(base, file)) {
      if (countOf(rules) > countOf(base[file])) {
        problems.push(`${file}: count goes up from ${countOf(base[file])} to ${countOf(rules)}.`);
      }
      continue;
    }
    const rename = renames.find((r) => r.to === file && has(base, r.from) && !has(head, r.from));
    if (!rename) {
      problems.push(`${file}: new entry. Fix the new any with a type. A key can only follow a git rename.`);
    } else if (countOf(rules) > countOf(base[rename.from])) {
      problems.push(`${file}: count goes up from ${countOf(base[rename.from])} (as ${rename.from}) to ${countOf(rules)}.`);
    }
  }
  return { ok: problems.length === 0, problems };
}

/** True when `git show <commit>:<path>` failed only because the path is not in the commit. */
export function isMissingPathError(stderr) {
  return /does not exist in '|exists on disk, but not in '/.test(stderr);
}

function readAt(commit) {
  let text;
  try {
    text = execFileSync('git', ['show', `${commit}:${SUPPRESSIONS_FILE}`], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: 16 * 1024 * 1024,
    });
  } catch (error) {
    if (isMissingPathError(String(error.stderr ?? ''))) return null;
    throw error;
  }
  return JSON.parse(text);
}

export function main(argv) {
  let ref;
  try {
    ref = parseArgs({ args: argv, options: { base: { type: 'string', default: 'origin/main' } }, strict: true }).values.base;
  } catch (error) {
    console.error(`${error.message}\n${USAGE}`);
    return 1;
  }
  chdirToRepoRoot();
  const base = mergeBase(ref);
  const baseSuppressions = readAt(base);
  const headSuppressions = existsSync(SUPPRESSIONS_FILE) ? JSON.parse(readFileSync(SUPPRESSIONS_FILE, 'utf8')) : null;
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

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exit(main(process.argv.slice(2)));
  } catch (error) {
    console.error(`check-lint-suppressions: ${String(error.message).split('\n')[0]}`);
    process.exit(1);
  }
}
