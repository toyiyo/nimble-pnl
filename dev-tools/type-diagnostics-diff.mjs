#!/usr/bin/env node
/**
 * type-diagnostics-diff — find type errors that a branch adds.
 *
 * A lint slice saves the output of `tsc` or `deno check` on the base commit
 * and on HEAD, then compares the two (docs/LINT.md). Edits move lines, so a
 * diagnostic is the triple (file, code, first message line), without a line
 * number. The compare uses multisets: a fixed diagnostic cannot hide a new one
 * with a different key.
 *
 * Usage:
 *   node dev-tools/type-diagnostics-diff.mjs <base.txt> <head.txt>
 *     [--base-root <dir>] [--head-root <dir>]
 *   A root makes the absolute `file:///` paths of `deno check` relative.
 * Exit code: 0 when HEAD adds no diagnostic, 1 otherwise.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

// The ANSI color codes in `deno check` output.
const ANSI = /\u001b\[[0-9;]*m/g;
const TSC_LINE = /^(.+?)\(\d+,\d+\): error (TS\d+): (.*)$/;
const DENO_HEADER = /^(TS\d+) \[ERROR\]: (.*)$/;
const DENO_AT = /^\s+at file:\/\/(.+?):\d+:\d+$/;
const DENO_FATAL = /^error: (.*)$/;
const DENO_SUMMARY = /^error: Type checking failed\.?$/;

function relative(file, root) {
  return root ? path.relative(root, file) : file;
}

/** Parse tsc or deno check output into [{ file, code, message }]. */
export function parseDiagnostics(text, { root } = {}) {
  const diagnostics = [];
  let pending = null;
  for (const raw of text.replace(ANSI, '').split('\n')) {
    const line = raw.trimEnd();
    const tsc = TSC_LINE.exec(line);
    if (tsc) {
      diagnostics.push({ file: tsc[1], code: tsc[2], message: tsc[3] });
      continue;
    }
    const header = DENO_HEADER.exec(line);
    if (header) {
      pending = { code: header[1], message: header[2] };
      continue;
    }
    const at = DENO_AT.exec(line);
    if (at && pending) {
      diagnostics.push({ file: relative(at[1], root), ...pending });
      pending = null;
      continue;
    }
    const fatal = DENO_FATAL.exec(line);
    if (fatal && !DENO_SUMMARY.test(line)) {
      const message = fatal[1].replace(/file:\/\/([^"'\s]+)/g, (_, file) => relative(file, root));
      diagnostics.push({ file: '', code: 'FATAL', message });
    }
  }
  return diagnostics;
}

function keyOf(d) {
  return `${d.file}\u0000${d.code}\u0000${d.message}`;
}

/** Remove one copy of `d` from `counts`. Returns false when no copy is left. */
function takeOne(counts, d) {
  const key = keyOf(d);
  const left = counts.get(key) ?? 0;
  if (left === 0) return false;
  counts.set(key, left - 1);
  return true;
}

/** Multiset difference: what HEAD adds, and what it fixes. */
export function diffDiagnostics(base, head) {
  const counts = new Map();
  for (const d of base) counts.set(keyOf(d), (counts.get(keyOf(d)) ?? 0) + 1);
  const added = [];
  for (const d of head) {
    if (!takeOne(counts, d)) added.push(d);
  }
  // HEAD takes its copies first. Each base copy that is left is a fixed diagnostic.
  const fixed = [];
  for (const d of base) {
    if (takeOne(counts, d)) fixed.push(d);
  }
  return { added, fixed };
}

function option(argv, name) {
  const index = argv.indexOf(name);
  return index >= 0 ? argv[index + 1] : undefined;
}

export function main(argv) {
  const files = argv.filter((arg, i) => !arg.startsWith('--') && !argv[i - 1]?.startsWith('--'));
  if (files.length !== 2) {
    console.error('Usage: type-diagnostics-diff.mjs <base.txt> <head.txt> [--base-root <dir>] [--head-root <dir>]');
    return 1;
  }
  const base = parseDiagnostics(readFileSync(files[0], 'utf8'), { root: option(argv, '--base-root') });
  const head = parseDiagnostics(readFileSync(files[1], 'utf8'), { root: option(argv, '--head-root') });
  const { added, fixed } = diffDiagnostics(base, head);
  for (const d of added) console.log(`NEW    ${d.code} ${d.file}: ${d.message}`);
  console.log(`base ${base.length}, head ${head.length}, new ${added.length}, fixed ${fixed.length}.`);
  return added.length === 0 ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(main(process.argv.slice(2)));
}
