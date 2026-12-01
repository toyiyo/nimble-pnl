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
 *      The tool reprints each output without comments before the compare.
 *      It also compares the bundler annotations, for example `#__PURE__`.
 *   3. The module specifiers of each statement that is not `import type` or
 *      `export type`. Deno keeps such a module in its graph, also when the
 *      code uses its bindings only as types. Thus a NEW specifier is a change.
 *
 * Usage: node dev-tools/check-type-only-diff.mjs [--base <ref>]
 *   <ref> defaults to origin/main. The tool compares with the merge base. It
 *   runs from the repository root. It also checks untracked files.
 * Exit code: 0 when each changed path passes, 1 when one fails, 2 on a usage
 * error.
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { parseArgs } from 'node:util';
import { changedPaths, chdirToRepoRoot, git, mergeBase, runCli, untrackedPaths } from './lint-git.mjs';

const require = createRequire(import.meta.url);

function loadModule(name) {
  try {
    return require(name);
  } catch (error) {
    const reason = String(error?.message ?? error).split('\n')[0];
    throw new Error(`check-type-only-diff: cannot load "${name}" (${reason}). Run npm ci.`, { cause: error });
  }
}

const ts = loadModule('typescript');
const swc = loadModule('@swc/core');
const { transformSync: oxcTransformSync } = loadModule('rolldown/experimental');

const USAGE = 'Usage: node dev-tools/check-type-only-diff.mjs [--base <ref>]';
const TS_FILE = /\.(ts|tsx|mts|cts)$/;
/** Paths that a lint slice can change and that this tool does not compare. */
const ALLOWED_OTHER = [/^eslint-suppressions\.json$/, /^docs\//];
/** git statuses that the tool can compare. R and C have their own rule. */
const COMPARABLE = new Set(['A', 'M', 'D', '?']);
/** Statuses that pass. Each other status fails. */
const PASSING = new Set(['same', 'added-types-only', 'allowed']);
/**
 * A comment that changes what a bundler does. The bundler applies the comment
 * to the code right after it. Thus a moved comment is a change.
 */
const ANNOTATION = /[#@]__(?:PURE|NO_SIDE_EFFECTS)__|@vite-ignore/;

class ParseError extends Error {}

function scriptKindFor(filePath) {
  return filePath.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
}

/** Reprint JS without comments, so that a comment change is not a code change. */
function normalize(code) {
  const source = ts.createSourceFile('out.js', code, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS);
  return ts.createPrinter({ removeComments: true }).printFile(source);
}

/**
 * Each annotation with its position: the count of code tokens before it. The
 * compare runs only when the old and new code is the same without comments.
 * Thus the same position means the same call, also for two identical calls.
 */
function annotations(code) {
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, false, ts.LanguageVariant.Standard, code);
  const found = [];
  let position = 0;
  for (let kind = scanner.scan(); kind !== ts.SyntaxKind.EndOfFileToken; kind = scanner.scan()) {
    if (kind === ts.SyntaxKind.MultiLineCommentTrivia || kind === ts.SyntaxKind.SingleLineCommentTrivia) {
      const match = ANNOTATION.exec(scanner.getTokenText());
      if (match) found.push(`${match[0]}@${position}`);
    } else if (kind !== ts.SyntaxKind.WhitespaceTrivia && kind !== ts.SyntaxKind.NewLineTrivia) {
      position += 1;
    }
  }
  return found.join(' ');
}

function emitOxc(src, filePath) {
  const result = oxcTransformSync(filePath, src, { jsx: { runtime: 'automatic' } });
  if (result.errors && result.errors.length > 0) {
    throw new ParseError(`oxc: ${result.errors.map((e) => e.message).join('; ')}`);
  }
  return result.code;
}

function emitSwc(src, filePath) {
  try {
    return swc.transformSync(src, {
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
    }).code;
  } catch (error) {
    throw new ParseError(`swc: ${String(error?.message || error).split('\n')[0]}`);
  }
}

const EMITTERS = [
  ['oxc', emitOxc],
  ['swc', emitSwc],
];

/**
 * The module specifiers that a runtime loads, in source order. The function
 * skips statement-level `import type`, `export type` and `import type X =
 * require()`. An inline `import { type X }` stays, because Deno keeps that
 * module in its graph.
 */
export function runtimeSpecifiers(src, filePath) {
  const source = ts.createSourceFile(filePath, src, ts.ScriptTarget.Latest, false, scriptKindFor(filePath));
  const specifiers = [];
  for (const statement of source.statements) {
    if (ts.isImportDeclaration(statement)) {
      if (statement.importClause?.isTypeOnly) continue;
      specifiers.push(statement.moduleSpecifier.text);
    } else if (ts.isExportDeclaration(statement) && statement.moduleSpecifier) {
      if (statement.isTypeOnly) continue;
      specifiers.push(statement.moduleSpecifier.text);
    } else if (
      ts.isImportEqualsDeclaration(statement) &&
      !statement.isTypeOnly &&
      ts.isExternalModuleReference(statement.moduleReference) &&
      ts.isStringLiteral(statement.moduleReference.expression)
    ) {
      specifiers.push(statement.moduleReference.expression.text);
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
  const oldLines = oldJs.split('\n');
  const newLines = newJs.split('\n');
  let i = 0;
  while (i < oldLines.length && i < newLines.length && oldLines[i] === newLines[i]) i += 1;
  const from = Math.max(0, i - 2);
  return [
    `first difference at output line ${i + 1}:`,
    ...oldLines.slice(from, i + 3).map((line) => `- ${line}`),
    ...newLines.slice(from, i + 3).map((line) => `+ ${line}`),
  ].join('\n');
}

const EMPTY_MODULE = /^\s*(export\s*\{\s*\}\s*;?)?\s*$/;

/**
 * Compare one file. `oldSrc` is null for an added file. `classifyPath`
 * handles a deleted file. Returns { status, detail }.
 */
export function compareSources(oldSrc, newSrc, filePath) {
  try {
    if (oldSrc === null) {
      const typesOnly =
        EMITTERS.every(([, emit]) => EMPTY_MODULE.test(normalize(emit(newSrc, filePath)))) &&
        runtimeSpecifiers(newSrc, filePath).length === 0;
      return { status: typesOnly ? 'added-types-only' : 'added-with-code', detail: '' };
    }
    for (const [name, emit] of EMITTERS) {
      const oldRaw = emit(oldSrc, filePath);
      const newRaw = emit(newSrc, filePath);
      const oldJs = normalize(oldRaw);
      const newJs = normalize(newRaw);
      if (oldJs !== newJs) return { status: 'diff', detail: `${name} ${firstDifference(oldJs, newJs)}` };
      if (annotations(oldRaw) !== annotations(newRaw)) {
        return {
          status: 'diff',
          detail: `${name}: bundler annotation comments changed: [${annotations(oldRaw)}] -> [${annotations(newRaw)}]`,
        };
      }
    }
    const added = addedSpecifiers(runtimeSpecifiers(oldSrc, filePath), runtimeSpecifiers(newSrc, filePath));
    if (added.length > 0) return { status: 'graph-changed', detail: `new runtime import: ${added.join(', ')}` };
    return { status: 'same', detail: '' };
  } catch (error) {
    if (error instanceof ParseError) return { status: 'parse-error', detail: error.message };
    throw error;
  }
}

const isAllowedOther = (p) => ALLOWED_OTHER.some((re) => re.test(p));

const isAllowedNonTs = (p) => isAllowedOther(p) && !TS_FILE.test(p);

/**
 * The status of a path that the tool does not compare, or null when the tool
 * must compare the TypeScript source. A rename or a copy passes only when both
 * paths are allowed paths that are not TypeScript.
 */
export function classifyPath(entry) {
  if (entry.status === 'R' || entry.status === 'C') {
    return isAllowedNonTs(entry.from) && isAllowedNonTs(entry.path) ? 'allowed' : 'renamed';
  }
  if (!COMPARABLE.has(entry.status)) return 'unsupported';
  if (!TS_FILE.test(entry.path)) return isAllowedOther(entry.path) ? 'allowed' : 'not-allowed';
  if (entry.status === 'D') return 'deleted';
  return null;
}

function detailFor(entry, status) {
  if (entry.from) return `from ${entry.from}`;
  if (status === 'unsupported') return `git status ${entry.status}`;
  return '';
}

function checkPath(base, entry) {
  const status = classifyPath(entry);
  if (status !== null) return { status, detail: detailFor(entry, status) };
  const newSrc = readFileSync(entry.path, 'utf8');
  const oldSrc = entry.status === 'A' || entry.status === '?' ? null : git(['show', `${base}:${entry.path}`]);
  return compareSources(oldSrc, newSrc, entry.path);
}

export function main(argv) {
  let ref;
  try {
    ref = parseArgs({ args: argv, options: { base: { type: 'string', default: 'origin/main' } }, strict: true }).values.base;
  } catch (error) {
    console.error(`${error.message}\n${USAGE}`);
    return 2;
  }
  chdirToRepoRoot();
  const base = mergeBase(ref);
  const entries = [...changedPaths(base), ...untrackedPaths().map((file) => ({ status: '?', path: file }))];
  let failed = 0;
  for (const entry of entries) {
    const result = checkPath(base, entry);
    if (!PASSING.has(result.status)) failed += 1;
    console.log(`${result.status.padEnd(16)} ${entry.path}`);
    if (result.detail) console.log(result.detail.replace(/^/gm, '    '));
  }
  console.log(`\n${entries.length} path(s) compared with merge base ${base.slice(0, 7)}; ${failed} failed.`);
  return failed === 0 ? 0 : 1;
}

runCli(import.meta.url, main, 'check-type-only-diff');
