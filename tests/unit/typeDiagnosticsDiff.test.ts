import { describe, it, expect } from 'vitest';
import { parseOutput, diffDiagnostics } from '../../dev-tools/type-diagnostics-diff.mjs';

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

describe('parseOutput', () => {
  it('parses tsc lines and keeps the path relative to the run', () => {
    const text = [
      "src/a.ts(10,5): error TS2339: Property 'single' does not exist on type 'unknown'.",
      "tests/b.test.ts(3,1): error TS7006: Parameter 'x' implicitly has an 'any' type.",
      '  A second line of the same message chain.',
      'Found 2 errors.',
    ].join('\n');
    expect(parseOutput(text).diagnostics).toEqual([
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
    expect(parseOutput(text, { roots: ['/work/base/supabase/functions'] }).diagnostics).toEqual([
      {
        file: 'review-public/index.ts',
        code: 'TS2345',
        message: "Argument of type 'A' is not assignable to parameter of type 'B'.",
      },
    ]);
  });

  it('keeps a fatal deno error, such as a missing module, with a relative path', () => {
    const text = `${color('31', 'error')}: Module not found "file:///work/head/supabase/functions/_shared/nope.ts".`;
    const { fatals } = parseOutput(text, { roots: ['/work/head/supabase/functions'] });
    expect(fatals).toHaveLength(1);
    expect(fatals[0]).toContain('_shared/nope.ts');
    expect(fatals[0]).not.toContain('/work/head');
  });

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
    const output = parseOutput(text, { roots: ['/work/base/supabase/functions'] });
    expect(output.found).toBe(2);
    expect(output.problems.join('\n')).toContain('Found 2');
  });

  it('accepts more parsed blocks than the Found count, as deno check prints them', () => {
    const text = [
      denoBlock('TS2339', 'm1', 'x/index.ts', 3),
      denoBlock('TS2339', 'm2', 'y/index.ts', 4),
      'Found 1 error.',
    ].join('\n');
    expect(parseOutput(text, { roots: ['/work/base/supabase/functions'] }).problems).toEqual([]);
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
    const base = parseOutput(line('/tmp/base'), { roots: ['/tmp/base'] }).diagnostics;
    const head = parseOutput(line('/work/head'), { roots: ['/work/head'] }).diagnostics;
    expect(head[0].message).toContain("'dev-tools/x.mjs' implicitly");
    expect(diffDiagnostics(base, head).added).toEqual([]);
  });

  it('uses each of several roots, for a base that links to the head node_modules', () => {
    const message = (path: string) =>
      `tests/unit/x.test.ts(1,1): error TS7016: Could not find a declaration file for module 'picomatch'. '${path}' implicitly has an 'any' type.`;
    const base = parseOutput(message('/head/node_modules/picomatch/index.js'), { roots: ['/cache/base-abc', '/head'] });
    const head = parseOutput(message('/head/node_modules/picomatch/index.js'), { roots: ['/head'] });
    expect(base.diagnostics[0].message).toContain("'node_modules/picomatch/index.js'");
    expect(diffDiagnostics(base.diagnostics, head.diagnostics).added).toEqual([]);
  });

  it('reports a crash of the type checker as fatal', () => {
    const text = [
      '<--- Last few GCs --->',
      'FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory',
    ].join('\n');
    expect(parseOutput(text).problems.join('\n')).toContain('did not type-check');
  });

  it('keeps a file URL with a host as text, and does not throw', () => {
    const text = `${color('31', 'error')}: Module not found "file://server/share/x.ts".`;
    expect(parseOutput(text).fatals[0]).toContain('file://server/share/x.ts');
  });

  it('decodes a file URL before it makes the path relative', () => {
    const block = [
      `${color('1', 'TS2345 ')}[ERROR]: m`,
      '    at file:///tmp/base%20copy/supabase/functions/x/index.ts:3:5',
    ].join('\n');
    const [diagnostic] = parseOutput(block, { roots: ['/tmp/base copy/supabase/functions'] }).diagnostics;
    expect(diagnostic.file).toBe('x/index.ts');
  });
});

describe('diffDiagnostics', () => {
  const a = { file: 'src/a.ts', code: 'TS2339', message: 'm1' };
  const b = { file: 'src/b.ts', code: 'TS7006', message: 'm2' };

  it('handles empty inputs and moves to or from zero diagnostics', () => {
    expect(parseOutput('')).toMatchObject({ diagnostics: [], fatals: [], unparsed: [], found: null, problems: [] });
    expect(diffDiagnostics([], [])).toEqual({ added: [], fixed: [] });
    expect(diffDiagnostics([], [a])).toEqual({ added: [a], fixed: [] });
    expect(diffDiagnostics([a], [])).toEqual({ added: [], fixed: [a] });
  });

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
