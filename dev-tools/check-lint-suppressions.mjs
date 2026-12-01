#!/usr/bin/env node
/**
 * check-lint-suppressions — keep eslint-suppressions.json a one-way ratchet.
 *
 * The file suppresses the existing `@typescript-eslint/no-explicit-any` errors
 * while the lint slices fix them (docs/LINT.md). A PR may lower a count or
 * delete an entry. This check fails when a PR:
 *   - suppresses a rule other than `@typescript-eslint/no-explicit-any`;
 *   - raises the count of a file;
 *   - adds files whose counts sum to more than the counts of deleted files
 *     (a rename that keeps the count passes);
 *   - raises the total.
 *
 * Usage: node dev-tools/check-lint-suppressions.mjs [--base <ref>]
 *   <ref> defaults to origin/main. The check compares the file at the merge
 *   base with the file in the working tree.
 * Exit code: 0 when the ratchet holds, 1 otherwise.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

export const SUPPRESSIONS_FILE = 'eslint-suppressions.json';
export const ALLOWED_RULE = '@typescript-eslint/no-explicit-any';

function countOf(rules) {
  return rules?.[ALLOWED_RULE]?.count ?? 0;
}

function total(file) {
  return Object.values(file).reduce((sum, rules) => sum + countOf(rules), 0);
}

/**
 * Compare two parsed suppressions files. Either side is null when the file
 * does not exist. Returns { ok, problems }.
 */
export function compareSuppressions(base, head) {
  const problems = [];
  if (head === null) return { ok: true, problems };

  for (const [file, rules] of Object.entries(head)) {
    for (const rule of Object.keys(rules)) {
      if (rule !== ALLOWED_RULE) problems.push(`${file}: suppresses "${rule}". Only ${ALLOWED_RULE} is permitted.`);
    }
  }
  if (base === null) return { ok: problems.length === 0, problems };

  let addedCount = 0;
  let deletedCount = 0;
  const addedFiles = [];
  for (const [file, rules] of Object.entries(head)) {
    if (!(file in base)) {
      addedCount += countOf(rules);
      addedFiles.push(file);
    } else if (countOf(rules) > countOf(base[file])) {
      problems.push(`${file}: count goes up from ${countOf(base[file])} to ${countOf(rules)}.`);
    }
  }
  for (const [file, rules] of Object.entries(base)) {
    if (!(file in head)) deletedCount += countOf(rules);
  }
  if (addedCount > deletedCount) {
    problems.push(
      `new entries (${addedFiles.join(', ')}) hold ${addedCount}, but deleted entries hold only ${deletedCount}. ` +
        'Fix the new any with a type. Rename a key only to follow a moved file.',
    );
  }
  if (total(head) > total(base)) problems.push(`the total goes up from ${total(base)} to ${total(head)}.`);
  return { ok: problems.length === 0, problems };
}

function readBase(ref) {
  const base = execFileSync('git', ['merge-base', ref, 'HEAD'], { encoding: 'utf8' }).trim();
  try {
    const text = execFileSync('git', ['show', `${base}:${SUPPRESSIONS_FILE}`], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      maxBuffer: 16 * 1024 * 1024,
    });
    return { base, file: JSON.parse(text) };
  } catch {
    return { base, file: null };
  }
}

export function main(argv) {
  const baseIndex = argv.indexOf('--base');
  const ref = baseIndex >= 0 ? argv[baseIndex + 1] : 'origin/main';
  const { base, file: baseFile } = readBase(ref);
  const headFile = existsSync(SUPPRESSIONS_FILE) ? JSON.parse(readFileSync(SUPPRESSIONS_FILE, 'utf8')) : null;
  const { ok, problems } = compareSuppressions(baseFile, headFile);
  for (const problem of problems) console.log(`::error file=${SUPPRESSIONS_FILE}::${problem}`);
  const before = baseFile === null ? 'none' : total(baseFile);
  const after = headFile === null ? 'none' : total(headFile);
  console.log(`${SUPPRESSIONS_FILE}: ${before} at merge base ${base.slice(0, 7)}, ${after} now. ${ok ? 'OK' : 'FAILED'}.`);
  return ok ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(main(process.argv.slice(2)));
}
