/**
 * git-name-status — the git helpers of the lint ratchet tools (docs/LINT.md).
 *
 * The tools read paths with `-z`. In that form, git does not quote a path, so
 * a path with a space or a non-ASCII letter stays exact.
 */
import { execFileSync } from 'node:child_process';
import process from 'node:process';

const MAX_BUFFER = 64 * 1024 * 1024;

export function git(args) {
  return execFileSync('git', args, { encoding: 'utf8', maxBuffer: MAX_BUFFER, stdio: ['ignore', 'pipe', 'pipe'] });
}

/** Run from the repository root, so that each path is relative to the root. */
export function chdirToRepoRoot() {
  process.chdir(git(['rev-parse', '--show-toplevel']).trim());
}

export function mergeBase(ref) {
  return git(['merge-base', ref, 'HEAD']).trim();
}

/**
 * Parse `git diff --name-status -z -M` output into [{ status, path, from }].
 * `status` is the first letter of the git code. `from` is set for R and C.
 */
export function parseNameStatus(text) {
  const fields = text.split('\0');
  const entries = [];
  let i = 0;
  while (i < fields.length) {
    const code = fields[i];
    if (!code) {
      i += 1;
      continue;
    }
    const status = code[0];
    if (status === 'R' || status === 'C') {
      entries.push({ status, from: fields[i + 1], path: fields[i + 2] });
      i += 3;
    } else {
      entries.push({ status, path: fields[i + 1] });
      i += 2;
    }
  }
  return entries;
}

/** The paths that changed from `base` to the working tree, with renames. */
export function changedPaths(base) {
  return parseNameStatus(git(['diff', '--name-status', '-z', '-M', base]));
}

/** The untracked paths that `.gitignore` does not ignore. */
export function untrackedPaths() {
  return git(['ls-files', '-z', '--others', '--exclude-standard']).split('\0').filter(Boolean);
}
