/**
 * lint-git — the shared git and CLI helpers of the lint ratchet tools
 * (docs/LINT.md).
 *
 * The tools read paths with `-z`. In that form, git does not quote a path.
 * Thus a path with a space or a non-ASCII letter stays exact.
 */
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const MAX_BUFFER = 64 * 1024 * 1024;

/** Run git. A failure throws an error that holds `stderr`. */
export function git(args) {
  return execFileSync('git', args, { encoding: 'utf8', maxBuffer: MAX_BUFFER, stdio: ['ignore', 'pipe', 'pipe'] });
}

export function repoRoot() {
  return git(['rev-parse', '--show-toplevel']).trim();
}

/** Run from the repository root, so that each path is relative to the root. */
export function chdirToRepoRoot() {
  process.chdir(repoRoot());
}

export function mergeBase(ref) {
  return git(['merge-base', ref, 'HEAD']).trim();
}

/**
 * Parse `git diff --name-status -z -M` output into [{ status, path, from }].
 * `status` is the first letter of the git code. The parser sets `from` for R
 * and C.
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

/**
 * Run `main(argv)` when `moduleUrl` is the script that Node started. An error
 * prints one line and exits 2, so that a tool error is not a pass.
 */
export function runCli(moduleUrl, main, label) {
  if (!process.argv[1] || path.resolve(process.argv[1]) !== fileURLToPath(moduleUrl)) return;
  try {
    process.exit(main(process.argv.slice(2)));
  } catch (error) {
    console.error(`${label}: ${String(error?.message ?? error).split('\n')[0]}`);
    process.exit(2);
  }
}
