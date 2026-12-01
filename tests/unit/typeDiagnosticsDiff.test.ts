import { describe, it, expect } from 'vitest';
import { parseDiagnostics, diffDiagnostics } from '../../dev-tools/type-diagnostics-diff.mjs';

// The lint slices compare type-check output on the base commit and on HEAD.
// Edits move lines, so a diagnostic is (file, code, message), without a line.

const ESC = '\u001b';
const color = (code: string, text: string) => `${ESC}[0m${ESC}[${code}m${text}${ESC}[0m`;

const denoBlock = (code: string, message: string, file: string, line: number) =>
  [
    `${color('1', `${code} `)}[ERROR]: ${message}`,
    '  Types of property x are incompatible.',
    '        return await handlePage(supabase, body);',
    color('31', '                                ~~~~~~~~'),
    `    at ${color('36', `file:///work/base/supabase/functions/${file}`)}:${color('33', String(line))}:${color('33', '33')}`,
    '',
  ].join('\n');

describe('parseDiagnostics', () => {
  it('parses tsc lines and keeps the path relative to the run', () => {
    const text = [
      "src/a.ts(10,5): error TS2339: Property 'single' does not exist on type 'unknown'.",
      "tests/b.test.ts(3,1): error TS7006: Parameter 'x' implicitly has an 'any' type.",
      '  A second line of the same message chain.',
      'Found 2 errors.',
    ].join('\n');
    expect(parseDiagnostics(text)).toEqual([
      { file: 'src/a.ts', code: 'TS2339', message: "Property 'single' does not exist on type 'unknown'." },
      { file: 'tests/b.test.ts', code: 'TS7006', message: "Parameter 'x' implicitly has an 'any' type." },
    ]);
  });

  it('parses deno check blocks with color codes, relative to a root', () => {
    const text = [
      color('32', 'Check') + ' review-public/index.ts',
      denoBlock('TS2345', "Argument of type 'A' is not assignable to parameter of type 'B'.", 'review-public/index.ts', 102),
      'Found 1 error.',
      '',
      `${color('31', 'error')}: Type checking failed.`,
    ].join('\n');
    expect(parseDiagnostics(text, { root: '/work/base/supabase/functions' })).toEqual([
      {
        file: 'review-public/index.ts',
        code: 'TS2345',
        message: "Argument of type 'A' is not assignable to parameter of type 'B'.",
      },
    ]);
  });

  it('keeps a fatal deno error, such as a missing module', () => {
    const text = `${color('31', 'error')}: Module not found "file:///work/head/supabase/functions/_shared/nope.ts".`;
    const [diagnostic] = parseDiagnostics(text, { root: '/work/head/supabase/functions' });
    expect(diagnostic.code).toBe('FATAL');
    expect(diagnostic.message).toContain('_shared/nope.ts');
    expect(diagnostic.message).not.toContain('/work/head');
  });
});

describe('diffDiagnostics', () => {
  const a = { file: 'src/a.ts', code: 'TS2339', message: 'm1' };
  const b = { file: 'src/b.ts', code: 'TS7006', message: 'm2' };

  it('ignores a diagnostic that only moved', () => {
    expect(diffDiagnostics([a, b], [b, a]).added).toEqual([]);
  });

  it('reports a new diagnostic and a fixed one', () => {
    const result = diffDiagnostics([a], [b]);
    expect(result.added).toEqual([b]);
    expect(result.fixed).toEqual([a]);
  });

  it('reports a second copy of an existing diagnostic as new', () => {
    expect(diffDiagnostics([a], [a, a]).added).toEqual([a]);
  });

  it('does not let a fixed diagnostic hide a new one', () => {
    const result = diffDiagnostics([a, a], [a, b]);
    expect(result.added).toEqual([b]);
    expect(result.fixed).toEqual([a]);
  });
});
