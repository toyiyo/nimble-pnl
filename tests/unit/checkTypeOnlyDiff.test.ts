import { describe, it, expect } from 'vitest';
import { classifyPath, compareSources, runtimeSpecifiers } from '../../dev-tools/check-type-only-diff.mjs';

// The lint slices replace `any` with real types. This tool proves that a slice
// changes types only. Oxc (build, Vitest) and SWC (dev server) must emit the
// same code for the old and the new file. The module graph that Deno loads
// must not get a new import.

describe('compareSources', () => {
  it('reports same for a change of types, imports and comments only', () => {
    const oldSrc = [
      "import { Row } from './types';",
      "import { useState } from 'react';",
      'export function f(a: any): any {',
      '  const [s] = useState<any>(null);',
      '  return (a as any).b + s;',
      '}',
    ].join('\n');
    const newSrc = [
      "import type { Row } from './types';",
      "import { useState } from 'react';",
      'interface Local { b: number }',
      '// eslint-disable-next-line @typescript-eslint/no-explicit-any -- a reason',
      'export function f(a: Local): number {',
      '  const [s] = useState<number | null>(null);',
      '  return (a as Local).b + s!;',
      '}',
    ].join('\n');
    const result = compareSources(oldSrc, newSrc, 'src/hooks/useX.ts');
    expect(result.status).toBe('same');
  });

  it('reports diff for a changed literal', () => {
    const result = compareSources(
      'export const limit: any = 100;',
      'export const limit: number = 200;',
      'src/lib/x.ts',
    );
    expect(result.status).toBe('diff');
    expect(result.detail).toContain('200');
  });

  it('reports same for a .tsx type change and a deleted JSX comment child', () => {
    const oldSrc = [
      'export const C = (p: any) => (',
      '  <div>',
      '    {/* eslint-disable-next-line @typescript-eslint/no-explicit-any */}',
      '    <b>{(p.n as any)}</b>',
      '  </div>',
      ');',
    ].join('\n');
    const newSrc = [
      'export const C = (p: { n: number }) => (',
      '  <div>',
      '    <b>{p.n}</b>',
      '  </div>',
      ');',
    ].join('\n');
    const result = compareSources(oldSrc, newSrc, 'src/components/C.tsx');
    expect(result.status).toBe('same');
  });

  it('reports added-types-only for a new file of types', () => {
    const result = compareSources(
      null,
      "import type { Database } from './db';\nexport interface Row { id: string }\nexport type Rows = Row[];",
      'src/types/row.ts',
    );
    expect(result.status).toBe('added-types-only');
  });

  it('reports added-with-code for a new file with a runtime statement', () => {
    const result = compareSources(null, 'export const x = 1;', 'src/lib/new.ts');
    expect(result.status).toBe('added-with-code');
  });

  it('reports graph-changed for an inline type import from a new path', () => {
    const oldSrc = 'const x: any = { a: 1 };\nexport { x };';
    const newSrc = "import { type Foo } from './foo.ts';\nconst x: Foo = { a: 1 };\nexport { x };";
    const result = compareSources(oldSrc, newSrc, 'supabase/functions/x/index.ts');
    expect(result.status).toBe('graph-changed');
    expect(result.detail).toContain('./foo.ts');
  });

  it('reports diff when vi.mocked() replaces a cast', () => {
    const result = compareSources(
      'declare const fn: () => number;\n(fn as any).mockReturnValue(1);',
      'declare const fn: () => number;\nvi.mocked(fn).mockReturnValue(1);',
      'tests/unit/x.test.ts',
    );
    expect(result.status).toBe('diff');
  });

  it('reports parse-error for invalid syntax', () => {
    const result = compareSources('export const a = 1;', 'export const a = ;', 'src/lib/a.ts');
    expect(result.status).toBe('parse-error');
  });

  it('reports diff when a bundler annotation comment changes', () => {
    const result = compareSources(
      'declare function make(): number;\nexport const x = /*#__PURE__*/ make();',
      'declare function make(): number;\nexport const x = make();',
      'src/lib/x.ts',
    );
    expect(result.status).toBe('diff');
    expect(result.detail).toContain('annotation');
  });

  it('reports diff when a bundler annotation moves to another call', () => {
    const result = compareSources(
      'declare function f(): number;\ndeclare function g(): number;\nexport const a = /*#__PURE__*/ f();\nexport const b = g();',
      'declare function f(): number;\ndeclare function g(): number;\nexport const a = f();\nexport const b = /*#__PURE__*/ g();',
      'src/lib/x.ts',
    );
    expect(result.status).toBe('diff');
    expect(result.detail).toContain('annotation');
  });

  it('reports diff when a bundler annotation moves between two identical calls', () => {
    const decls = 'declare function f(): number;\ndeclare function observe(): void;\n';
    const result = compareSources(
      `${decls}export const a = /*#__PURE__*/ f();\nobserve();\nexport const b = f();`,
      `${decls}export const a = f();\nobserve();\nexport const b = /*#__PURE__*/ f();`,
      'src/lib/x.ts',
    );
    expect(result.status).toBe('diff');
    expect(result.detail).toContain('annotation');
  });

  it('reports same when a type change moves code but keeps each annotation on its call', () => {
    const result = compareSources(
      'declare function f(x: any): number;\nexport const a: any = /*#__PURE__*/ f(1 as any);',
      'declare function f(x: number): number;\nexport const a: number = /*#__PURE__*/ f(1);',
      'src/lib/x.ts',
    );
    expect(result.status).toBe('same');
  });

  it('reports graph-changed for a new import-equals require', () => {
    const result = compareSources(
      'export const x: any = 1;',
      "import Foo = require('./foo');\nexport const x: Foo = 1;",
      'src/lib/x.ts',
    );
    expect(result.status).toBe('graph-changed');
  });

});

describe('runtimeSpecifiers', () => {
  it('lists value imports and re-exports, and skips type-only statements', () => {
    const src = [
      "import './side-effect';",
      "import { a, type B } from './a';",
      "import type { C } from './c';",
      "export { d } from './d';",
      "export type { E } from './e';",
      "export * from './f';",
      "import G = require('./g');",
      "import type H = require('./h');",
    ].join('\n');
    expect(runtimeSpecifiers(src, 'x.ts')).toEqual(['./side-effect', './a', './d', './f', './g']);
  });
});

describe('classifyPath', () => {
  it.each([
    [{ status: 'M', path: 'package.json' }, 'not-allowed'],
    [{ status: 'M', path: 'docs/LINT.md' }, 'allowed'],
    [{ status: 'M', path: 'eslint-suppressions.json' }, 'allowed'],
    [{ status: 'D', path: 'docs/old.md' }, 'allowed'],
    [{ status: 'R', from: 'docs/a.md', path: 'docs/b.md' }, 'allowed'],
    [{ status: 'R', from: 'docs/example.ts', path: 'docs/renamed.ts' }, 'renamed'],
    [{ status: 'R', from: 'supabase/functions/foo/index.ts', path: 'docs/foo-index.ts.txt' }, 'renamed'],
    [{ status: 'R', from: 'package.json', path: 'docs/package.json' }, 'renamed'],
    [{ status: 'C', from: 'src/b.ts', path: 'src/c.ts' }, 'renamed'],
    [{ status: 'D', path: 'src/a.ts' }, 'deleted'],
    [{ status: 'T', path: 'src/d.ts' }, 'unsupported'],
    [{ status: 'M', path: 'src/a.ts' }, null],
    [{ status: 'A', path: 'src/a.tsx' }, null],
    [{ status: '?', path: 'supabase/functions/x/index.ts' }, null],
  ])('classifies %o as %s', (entry, expected) => {
    expect(classifyPath(entry)).toBe(expected);
  });
});
