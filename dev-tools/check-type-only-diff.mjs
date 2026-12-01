#!/usr/bin/env node
/**
 * check-type-only-diff — prove that a branch changes TypeScript types only.
 *
 * The lint slices (docs/LINT.md) replace `any` with real types. A type-only
 * change must not change the code that runs. For each changed .ts/.tsx file,
 * this tool compares the base version with the new version:
 *
 *   1. Oxc (`rolldown/experimental`), the transpiler of `vite build` and Vitest.
 *   2. SWC (`@swc/core`), the transpiler of the Vite dev server.
 *      The two outputs are reprinted without comments before the compare.
 *   3. The module specifiers of each statement that is not `import type` or
 *      `export type`. Deno keeps such a module in its graph even when the
 *      code uses its bindings only as types, so a NEW specifier is a change.
 *
 * Usage: node dev-tools/check-type-only-diff.mjs [--base <ref>]
 *   <ref> defaults to origin/main. The tool compares with the merge base.
 * Exit code: 0 when each changed path passes, 1 otherwise.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);

function loadModule(name) {
  try {
    return require(name);
  } catch {
    throw new Error(`check-type-only-diff: cannot load "${name}". Run npm ci.`);
  }
}

const ts = loadModule('typescript');
const swc = loadModule('@swc/core');
const { transformSync: oxcTransformSync } = loadModule('rolldown/experimental');

const TS_FILE = /\.(ts|tsx|mts|cts)$/;
/** Paths that a lint slice may change and that this tool does not compare. */
const ALLOWED_OTHER = [/^eslint-suppressions\.json$/, /^docs\//];

/** Statuses that pass. Each other status fails. */
export const PASSING = new Set(['same', 'added-types-only', 'allowed']);

class ParseError extends Error {}

function scriptKindFor(filePath) {
  return filePath.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
}

/** Reprint JS without comments, so that a comment change is not a code change. */
function normalize(code) {
  const source = ts.createSourceFile('out.js', code, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS);
  return ts.createPrinter({ removeComments: true }).printFile(source);
}

function emitOxc(src, filePath) {
  const result = oxcTransformSync(filePath, src, { jsx: { runtime: 'automatic' } });
  if (result.errors && result.errors.length > 0) {
    throw new ParseError(`oxc: ${result.errors.map((e) => e.message).join('; ')}`);
  }
  return normalize(result.code);
}

function emitSwc(src, filePath) {
  try {
    const { code } = swc.transformSync(src, {
      filename: filePath,
      swcrc: false,
      configFile: false,
      isModule: true,
      sourceMaps: false,
      jsc: {
        parser: { syntax: 'typescript', tsx: filePath.endsWith('.tsx') },
        target: 'esnext',
        transform: { react: { runtime: 'automatic' }, useDefineForClassFields: true },
      },
    });
    return normalize(code);
  } catch (error) {
    throw new ParseError(`swc: ${String(error && error.message ? error.message : error).split('\n')[0]}`);
  }
}

/**
 * The module specifiers that a runtime loads, in source order. Statement-level
 * `import type` and `export type` are skipped. An inline `import { type X }`
 * stays: Deno keeps that module in its graph.
 */
export function runtimeSpecifiers(src, filePath) {
  const source = ts.createSourceFile(filePath, src, ts.ScriptTarget.Latest, false, scriptKindFor(filePath));
  const specifiers = [];
  for (const statement of source.statements) {
    if (ts.isImportDeclaration(statement)) {
      if (statement.importClause && statement.importClause.isTypeOnly) continue;
      specifiers.push(statement.moduleSpecifier.text);
    } else if (ts.isExportDeclaration(statement) && statement.moduleSpecifier) {
      if (statement.isTypeOnly) continue;
      specifiers.push(statement.moduleSpecifier.text);
    }
  }
  return specifiers;
}

/** Specifiers in `head` that are not in `base` (multiset difference). */
function addedSpecifiers(base, head) {
  const remaining = new Map();
  for (const s of base) remaining.set(s, (remaining.get(s) ?? 0) + 1);
  const added = [];
  for (const s of head) {
    const left = remaining.get(s) ?? 0;
    if (left > 0) remaining.set(s, left - 1);
    else added.push(s);
  }
  return added;
}

/** A short view of the first lines that differ. */
function firstDifference(oldJs, newJs) {
  const a = oldJs.split('\n');
  const b = newJs.split('\n');
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i += 1;
  const from = Math.max(0, i - 2);
  const old = a.slice(from, i + 3).map((l) => `- ${l}`);
  const neu = b.slice(from, i + 3).map((l) => `+ ${l}`);
  return [`first difference at output line ${i + 1}:`, ...old, ...neu].join('\n');
}

const EMPTY_MODULE = /^\s*(export\s*\{\s*\}\s*;?)?\s*$/;

/**
 * Compare one file. `oldSrc` is null for an added file; `newSrc` is null for a
 * deleted file. Returns { status, detail }.
 */
export async function compareSources(oldSrc, newSrc, filePath) {
  if (newSrc === null) return { status: 'deleted', detail: '' };
  try {
    if (oldSrc === null) {
      const typesOnly =
        EMPTY_MODULE.test(emitOxc(newSrc, filePath)) &&
        EMPTY_MODULE.test(emitSwc(newSrc, filePath)) &&
        runtimeSpecifiers(newSrc, filePath).length === 0;
      return { status: typesOnly ? 'added-types-only' : 'added-with-code', detail: '' };
    }
    for (const [name, emit] of [['oxc', emitOxc], ['swc', emitSwc]]) {
      const oldJs = emit(oldSrc, filePath);
      const newJs = emit(newSrc, filePath);
      if (oldJs !== newJs) return { status: 'DIFF', detail: `${name} ${firstDifference(oldJs, newJs)}` };
    }
    const added = addedSpecifiers(runtimeSpecifiers(oldSrc, filePath), runtimeSpecifiers(newSrc, filePath));
    if (added.length > 0) return { status: 'graph-changed', detail: `new runtime import: ${added.join(', ')}` };
    return { status: 'same', detail: '' };
  } catch (error) {
    if (error instanceof ParseError) return { status: 'parse-error', detail: error.message };
    throw error;
  }
}

function git(args) {
  return execFileSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
}

/** Parse `git diff --name-status -M` output into { status, path, from }. */
export function parseNameStatus(text) {
  return text
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [code, first, second] = line.split('\t');
      const letter = code[0];
      if (letter === 'R' || letter === 'C') return { status: letter, from: first, path: second };
      return { status: letter, path: first };
    });
}

async function checkPath(base, entry) {
  if (!TS_FILE.test(entry.path)) {
    const allowed = ALLOWED_OTHER.some((re) => re.test(entry.path));
    return { status: allowed ? 'allowed' : 'not-allowed', detail: '' };
  }
  if (entry.status === 'R' || entry.status === 'C') return { status: 'renamed', detail: `from ${entry.from}` };
  if (entry.status === 'D') return compareSources(git(['show', `${base}:${entry.path}`]), null, entry.path);
  const newSrc = readFileSync(entry.path, 'utf8');
  const oldSrc = entry.status === 'A' || entry.status === '?' ? null : git(['show', `${base}:${entry.path}`]);
  return compareSources(oldSrc, newSrc, entry.path);
}

export async function main(argv) {
  const baseIndex = argv.indexOf('--base');
  const ref = baseIndex >= 0 ? argv[baseIndex + 1] : 'origin/main';
  const base = git(['merge-base', ref, 'HEAD']).trim();
  const entries = parseNameStatus(git(['diff', '--name-status', '-M', base]));
  for (const file of git(['ls-files', '--others', '--exclude-standard']).split('\n').filter(Boolean)) {
    entries.push({ status: '?', path: file });
  }
  let failed = 0;
  for (const entry of entries) {
    const result = await checkPath(base, entry);
    if (!PASSING.has(result.status)) failed += 1;
    console.log(`${result.status.padEnd(16)} ${entry.path}`);
    if (result.detail) console.log(result.detail.replace(/^/gm, '    '));
  }
  console.log(`\n${entries.length} path(s) compared with merge base ${base.slice(0, 7)}; ${failed} failed.`);
  return failed === 0 ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (error) => {
      console.error(error.message);
      process.exit(1);
    },
  );
}
