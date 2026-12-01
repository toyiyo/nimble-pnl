#!/usr/bin/env node
/**
 * type-diagnostics-diff — find type errors that a branch adds.
 *
 * A lint slice saves the output of `tsc` or `deno check` on the base commit
 * and on HEAD (docs/LINT.md). This tool compares the two outputs. Edits move
 * lines. Thus a diagnostic is the triple (file, code, first message line),
 * with no line number. The compare uses multisets. A fixed diagnostic cannot
 * hide a new one with a different key.
 *
 * The tool fails when an output shows that the run did not type-check:
 *   - a fatal error (a tsc config error, a deno `error:` line, or a crash such
 *     as "JavaScript heap out of memory");
 *   - an error line that no pattern can parse;
 *   - a `Found N errors` line with a higher N than the parsed count.
 *
 * Usage:
 *   node dev-tools/type-diagnostics-diff.mjs <base.txt> <head.txt>
 *     [--base-root <dir>] [--head-root <dir>]
 *   A root makes absolute paths under it relative, in file names and in
 *   messages. Pass the root of each run. Repeat an option for more roots.
 * Exit code: 0 when HEAD adds no diagnostic. 1 when HEAD adds one, or when
 * an output shows a run that did not type-check. 2 on a usage error.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { runCli } from './lint-git.mjs';

const USAGE =
  'Usage: node dev-tools/type-diagnostics-diff.mjs <base.txt> <head.txt> [--base-root <dir>] [--head-root <dir>]';

// The ANSI color codes in `deno check` output.
const ANSI = /\u001b\[[0-9;]*m/g;
const TSC_PLAIN = /^(.+?)\(\d+,\d+\): error (TS\d+): (.*)$/;
const TSC_PRETTY = /^(.+?):\d+:\d+ - error (TS\d+): (.*)$/;
const TSC_GLOBAL = /^error (TS\d+): (.*)$/;
const DENO_HEADER = /^(TS\d+) \[ERROR\]: (.*)$/;
const DENO_AT = /^\s+at (\S+?):\d+:\d+$/;
const DENO_FATAL = /^error: (.*)$/;
const DENO_SUMMARY = /^error: Type checking failed\.?$/;
const FOUND = /^Found (\d+) errors?\b/;
const LOOKS_LIKE_ERROR = /error TS\d+|\[ERROR\]/;
// A crash of the type checker, for example Node out of memory or a Rust panic.
const CRASH = /FATAL ERROR|heap out of memory|panicked at|Segmentation fault/;

/** Decode a `file://` URL. Keep each other location, and a URL with a host, as text. */
function decodeLocation(location) {
  if (!location.startsWith('file://')) return location;
  try {
    return fileURLToPath(location);
  } catch {
    return location;
  }
}

/** A file path for the key: decoded, and relative to the first root that holds it. */
function toFile(location, roots) {
  const file = decodeLocation(location);
  if (!path.isAbsolute(file)) return file;
  const holder = roots.find((r) => file.startsWith(`${r}${path.sep}`));
  return holder ? path.relative(holder, file) : file;
}

/**
 * A message with each path under a root made relative. Some messages hold an
 * absolute path (for example TS7016). The base and head runs use different
 * roots.
 */
function toMessage(message, roots) {
  let text = message.replace(/file:\/\/[^"'\s]+/g, (url) => toFile(url, roots));
  for (const r of roots) text = text.split(`${r}${path.sep}`).join('');
  return text;
}

/**
 * Parse tsc or deno check output. Returns { diagnostics, fatals, unparsed,
 * found, problems }. `problems` lists each reason why the run did not
 * type-check.
 */
export function parseOutput(text, { roots = [] } = {}) {
  const diagnostics = [];
  const fatals = [];
  const unparsed = [];
  let found = null;
  let pending = null;

  const flush = (file) => {
    if (pending) diagnostics.push({ file, ...pending });
    pending = null;
  };

  for (const raw of text.replace(ANSI, '').split('\n')) {
    const line = raw.trimEnd();
    const tsc = TSC_PLAIN.exec(line) ?? TSC_PRETTY.exec(line);
    if (tsc) {
      diagnostics.push({ file: toFile(tsc[1], roots), code: tsc[2], message: toMessage(tsc[3], roots) });
      continue;
    }
    const global = TSC_GLOBAL.exec(line);
    if (global) {
      fatals.push(`${global[1]}: ${toMessage(global[2], roots)}`);
      continue;
    }
    const header = DENO_HEADER.exec(line);
    if (header) {
      flush('');
      pending = { code: header[1], message: toMessage(header[2], roots) };
      continue;
    }
    const at = DENO_AT.exec(line);
    if (at && pending) {
      flush(toFile(at[1], roots));
      continue;
    }
    const count = FOUND.exec(line);
    if (count) {
      found = Number(count[1]);
      continue;
    }
    const fatal = DENO_FATAL.exec(line);
    if (fatal) {
      if (!DENO_SUMMARY.test(line)) {
        fatals.push(toMessage(fatal[1], roots));
      }
      continue;
    }
    if (CRASH.test(line)) fatals.push(line.trim());
    else if (LOOKS_LIKE_ERROR.test(line)) unparsed.push(line);
  }
  flush('');

  const problems = [];
  if (fatals.length > 0) problems.push(`the run did not type-check: ${fatals[0]}`);
  if (unparsed.length > 0) problems.push(`could not parse ${unparsed.length} error line(s), first: ${unparsed[0]}`);
  // Fewer parsed diagnostics than the Found count is a problem. It means that
  // the parser missed a block. More is not a problem: deno check can print
  // more blocks than its Found count (2026-12-01, Deno 2.9.6: 81 blocks,
  // "Found 79 errors."), with no duplicate block.
  if (found !== null && diagnostics.length < found) {
    problems.push(`the output says "Found ${found}", but the tool parsed only ${diagnostics.length}.`);
  }
  return { diagnostics, fatals, unparsed, found, problems };
}

function keyOf(d) {
  return `${d.file}\u0000${d.code}\u0000${d.message}`;
}

/** Delete one copy of `d` from `counts`. Returns false when no copy is left. */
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

export function main(argv) {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      strict: true,
      options: {
        'base-root': { type: 'string', multiple: true },
        'head-root': { type: 'string', multiple: true },
      },
    });
  } catch (error) {
    console.error(`${error.message}\n${USAGE}`);
    return 2;
  }
  if (parsed.positionals.length !== 2) {
    console.error(USAGE);
    return 2;
  }
  const [baseFile, headFile] = parsed.positionals;
  const resolve = (roots = []) => roots.map((r) => path.resolve(r));
  const base = parseOutput(readFileSync(baseFile, 'utf8'), { roots: resolve(parsed.values['base-root']) });
  const head = parseOutput(readFileSync(headFile, 'utf8'), { roots: resolve(parsed.values['head-root']) });
  const problems = [
    ...base.problems.map((p) => `base: ${p}`),
    ...head.problems.map((p) => `head: ${p}`),
  ];
  if (problems.length > 0) {
    for (const problem of problems) console.log(`CANNOT COMPARE  ${problem}`);
    return 1;
  }
  const { added, fixed } = diffDiagnostics(base.diagnostics, head.diagnostics);
  for (const d of added) console.log(`NEW    ${d.code} ${d.file}: ${d.message}`);
  console.log(
    `base ${base.diagnostics.length}, head ${head.diagnostics.length}, new ${added.length}, fixed ${fixed.length}.`,
  );
  return added.length === 0 ? 0 : 1;
}

runCli(import.meta.url, main, 'type-diagnostics-diff');
