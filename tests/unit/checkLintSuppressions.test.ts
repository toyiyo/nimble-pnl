import { describe, it, expect } from 'vitest';
import { compareSuppressions, isMissingPathError } from '../../dev-tools/check-lint-suppressions.mjs';

// eslint-suppressions.json is a ratchet (docs/LINT.md). A PR can lower a count
// or delete an entry. It cannot raise a count, add a file, or suppress a second
// rule. A git rename passes when the new key keeps the count or lowers it.

const RULE = '@typescript-eslint/no-explicit-any';
const entry = (count: number) => ({ [RULE]: { count } });
const problemsOf = (result: { problems: string[] }) => result.problems.join('\n');

describe('compareSuppressions', () => {
  const base = { 'src/a.ts': entry(3), 'src/b.ts': entry(2) };

  it('passes when a count goes down and an entry is deleted', () => {
    const result = compareSuppressions(base, { 'src/a.ts': entry(1) });
    expect(result.ok).toBe(true);
    expect(result.problems).toEqual([]);
  });

  it('fails when a count goes up', () => {
    const result = compareSuppressions(base, { 'src/a.ts': entry(4), 'src/b.ts': entry(2) });
    expect(result.ok).toBe(false);
    expect(problemsOf(result)).toContain('src/a.ts: count goes up from 3 to 4');
  });

  it('fails when a count goes up while the total goes down', () => {
    const result = compareSuppressions(base, { 'src/a.ts': entry(4) });
    expect(result.ok).toBe(false);
    expect(problemsOf(result)).toContain('count goes up');
  });

  it('fails when a new file is added', () => {
    const result = compareSuppressions(base, { ...base, 'src/c.ts': entry(1) });
    expect(result.ok).toBe(false);
    expect(problemsOf(result)).toContain('src/c.ts: new entry');
  });

  it('fails when a new file takes the count of a deleted file without a git rename', () => {
    const result = compareSuppressions(base, { 'src/a.ts': entry(3), 'src/brand-new.ts': entry(2) });
    expect(result.ok).toBe(false);
    expect(problemsOf(result)).toContain('src/brand-new.ts: new entry');
  });

  it('passes a git rename that keeps the count', () => {
    const renames = [{ from: 'src/b.ts', to: 'src/lib/b.ts' }];
    const result = compareSuppressions(base, { 'src/a.ts': entry(3), 'src/lib/b.ts': entry(2) }, renames);
    expect(result.ok).toBe(true);
  });

  it('fails a git rename that raises the count', () => {
    const renames = [{ from: 'src/b.ts', to: 'src/lib/b.ts' }];
    const result = compareSuppressions(base, { 'src/a.ts': entry(3), 'src/lib/b.ts': entry(3) }, renames);
    expect(result.ok).toBe(false);
    expect(problemsOf(result)).toContain('src/lib/b.ts');
  });

  it('fails a git rename when the old key is still in the file', () => {
    const renames = [{ from: 'src/b.ts', to: 'src/lib/b.ts' }];
    const result = compareSuppressions(base, { ...base, 'src/lib/b.ts': entry(2) }, renames);
    expect(result.ok).toBe(false);
  });

  it('fails when an entry suppresses a second rule', () => {
    const head = { ...base, 'src/b.ts': { ...entry(2), 'no-restricted-syntax': { count: 1 } } };
    const result = compareSuppressions(base, head);
    expect(result.ok).toBe(false);
    expect(problemsOf(result)).toContain('suppresses "no-restricted-syntax"');
  });

  it('passes when the base has no file (the PR that adds the ratchet)', () => {
    expect(compareSuppressions(null, base).ok).toBe(true);
  });

  it('still rejects a second rule when the base has no file', () => {
    const head = { 'src/a.ts': { 'no-restricted-syntax': { count: 1 } } };
    expect(compareSuppressions(null, head).ok).toBe(false);
  });

  it('passes when the head has no file (the final PR)', () => {
    expect(compareSuppressions(base, null).ok).toBe(true);
  });
});

describe('isMissingPathError', () => {
  it('is true when the file is not in the base commit', () => {
    expect(isMissingPathError("fatal: path 'eslint-suppressions.json' does not exist in 'a13a5ed'")).toBe(true);
    expect(
      isMissingPathError("fatal: path 'eslint-suppressions.json' exists on disk, but not in 'a13a5ed'"),
    ).toBe(true);
  });

  it('is false for each other git error', () => {
    expect(isMissingPathError("fatal: invalid object name 'nope'.")).toBe(false);
    expect(isMissingPathError('')).toBe(false);
  });
});
