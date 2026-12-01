import { describe, it, expect } from 'vitest';
import { parseDiagnostics, parseOutput, diffDiagnostics } from '../../dev-tools/type-diagnostics-diff.mjs';

// The lint slices compare type-check output on the base commit and on HEAD.
// Edits move lines. Thus a diagnostic is (file, code, message), with no line.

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

  it('keeps a fatal deno error, such as a missing module, with a relative path', () => {
    const text = `${color('31', 'error')}: Module not found "file:///work/head/supabase/functions/_shared/nope.ts".`;
    const { fatals } = parseOutput(text, { root: '/work/head/supabase/functions' });
    expect(fatals).toHaveLength(1);
    expect(fatals[0]).toContain('_shared/nope.ts');
    expect(fatals[0]).not.toContain('/work/head');
  });
});

describe('parseOutput', () => {
  it('parses the tsc --pretty format', () => {
    const text = "src/(auth)/login(1).ts:3:14 - error TS2322: Type 'string' is not assignable to type 'number'.";
    expect(parseOutput(text).diagnostics).toEqual([
      {
        file: 'src/(auth)/login(1).ts',
        code: 'TS2322',
        message: "Type 'string' is not assignable to type 'number'.",
      },
    ]);
  });

  it('reports a tsc config error as fatal', () => {
    const output = parseOutput("error TS5058: The specified path does not exist: 'tsconfig.tpm.json'.");
    expect(output.fatals).toEqual(["TS5058: The specified path does not exist: 'tsconfig.tpm.json'."]);
    expect(output.problems.join('\n')).toContain('did not type-check');
  });

  it('reports a deno error line as fatal', () => {
    const output = parseOutput(`${color('31', 'error')}: Import 'https://esm.sh/x@2' failed.`);
    expect(output.fatals).toHaveLength(1);
    expect(output.problems).not.toEqual([]);
  });

  it('reports an error line that no pattern parses', () => {
    const output = parseOutput('weird.ts at 3 has error TS9999 in a new format');
    expect(output.unparsed).toEqual(['weird.ts at 3 has error TS9999 in a new format']);
    expect(output.problems.join('\n')).toContain('could not parse');
  });

  it('reports a Found count that does not match the parsed diagnostics', () => {
    const text = [denoBlock('TS2339', 'm', 'x/index.ts', 3), 'Found 2 errors.'].join('\n');
    const output = parseOutput(text, { root: '/work/base/supabase/functions' });
    expect(output.found).toBe(2);
    expect(output.problems.join('\n')).toContain('Found 2');
  });

  it('accepts more parsed blocks than the Found count, as deno check prints them', () => {
    const text = [
      denoBlock('TS2339', 'm1', 'x/index.ts', 3),
      denoBlock('TS2339', 'm2', 'y/index.ts', 4),
      'Found 1 error.',
    ].join('\n');
    expect(parseOutput(text, { root: '/work/base/supabase/functions' }).problems).toEqual([]);
  });

  it('keeps a deno diagnostic that has no file location', () => {
    const text = [
      `${color('1', 'TS2688 ')}[ERROR]: Cannot find type definition file for 'node'.`,
      '',
      'Found 1 error.',
    ].join('\n');
    const output = parseOutput(text);
    expect(output.diagnostics).toEqual([
      { file: '', code: 'TS2688', message: "Cannot find type definition file for 'node'." },
    ]);
    expect(output.problems).toEqual([]);
  });

  it('makes an absolute path in a tsc message relative to the root', () => {
    const line = (root: string) =>
      `tests/unit/a.test.ts(2,30): error TS7016: Could not find a declaration file for module '../../dev-tools/x.mjs'. '${root}/dev-tools/x.mjs' implicitly has an 'any' type.`;
    const base = parseOutput(line('/tmp/base'), { root: '/tmp/base' }).diagnostics;
    const head = parseOutput(line('/work/head'), { root: '/work/head' }).diagnostics;
    expect(head[0].message).toContain("'dev-tools/x.mjs' implicitly");
    expect(diffDiagnostics(base, head).added).toEqual([]);
  });

  it('decodes a file URL before it makes the path relative', () => {
    const block = [
      `${color('1', 'TS2345 ')}[ERROR]: m`,
      '    at file:///tmp/base%20copy/supabase/functions/x/index.ts:3:5',
    ].join('\n');
    const [diagnostic] = parseOutput(block, { root: '/tmp/base copy/supabase/functions' }).diagnostics;
    expect(diagnostic.file).toBe('x/index.ts');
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
