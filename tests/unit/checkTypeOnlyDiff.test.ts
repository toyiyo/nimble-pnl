import { describe, it, expect } from 'vitest';
import { compareSources, runtimeSpecifiers } from '../../dev-tools/check-type-only-diff.mjs';

// The lint slices replace `any` with real types. This tool proves that such a
// slice changes types only: Oxc (build, Vitest) and SWC (dev server) must emit
// the same code for the old and the new file, and the module graph that Deno
// loads must not get a new import.

describe('compareSources', () => {
  it('reports same for a change of types, imports and comments only', async () => {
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
    const result = await compareSources(oldSrc, newSrc, 'src/hooks/useX.ts');
    expect(result.status).toBe('same');
  });

  it('reports DIFF for a changed literal', async () => {
    const result = await compareSources(
      'export const limit: any = 100;',
      'export const limit: number = 200;',
      'src/lib/x.ts',
    );
    expect(result.status).toBe('DIFF');
    expect(result.detail).toContain('200');
  });

  it('reports same for a .tsx type change and a deleted JSX comment child', async () => {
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
    const result = await compareSources(oldSrc, newSrc, 'src/components/C.tsx');
    expect(result.status).toBe('same');
  });

  it('reports added-types-only for a new file of types', async () => {
    const result = await compareSources(
      null,
      "import type { Database } from './db';\nexport interface Row { id: string }\nexport type Rows = Row[];",
      'src/types/row.ts',
    );
    expect(result.status).toBe('added-types-only');
  });

  it('reports added-with-code for a new file with a runtime statement', async () => {
    const result = await compareSources(null, 'export const x = 1;', 'src/lib/new.ts');
    expect(result.status).toBe('added-with-code');
  });

  it('reports graph-changed for an inline type import from a new path', async () => {
    const oldSrc = 'const x: any = { a: 1 };\nexport { x };';
    const newSrc = "import { type Foo } from './foo.ts';\nconst x: Foo = { a: 1 };\nexport { x };";
    const result = await compareSources(oldSrc, newSrc, 'supabase/functions/x/index.ts');
    expect(result.status).toBe('graph-changed');
    expect(result.detail).toContain('./foo.ts');
  });

  it('reports DIFF when vi.mocked() replaces a cast', async () => {
    const result = await compareSources(
      'declare const fn: () => number;\n(fn as any).mockReturnValue(1);',
      'declare const fn: () => number;\nvi.mocked(fn).mockReturnValue(1);',
      'tests/unit/x.test.ts',
    );
    expect(result.status).toBe('DIFF');
  });

  it('reports parse-error for invalid syntax', async () => {
    const result = await compareSources('export const a = 1;', 'export const a = ;', 'src/lib/a.ts');
    expect(result.status).toBe('parse-error');
  });

  it('reports deleted when the new source is missing', async () => {
    const result = await compareSources('export const a = 1;', null, 'src/lib/a.ts');
    expect(result.status).toBe('deleted');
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
    ].join('\n');
    expect(runtimeSpecifiers(src, 'x.ts')).toEqual(['./side-effect', './a', './d', './f']);
  });
});
