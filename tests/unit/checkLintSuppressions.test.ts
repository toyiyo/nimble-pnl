import { describe, it, expect } from 'vitest';
import {
  compareSuppressions,
  isMissingPathError,
  isOutsideRepo,
  keysLeft,
  toRepoPaths,
} from '../../dev-tools/check-lint-suppressions.mjs';

// eslint-suppressions.json is a ratchet (docs/LINT.md). A PR can lower a count
// or delete an entry. It cannot raise a count, add an entry, or suppress a
// second rule. A git rename passes when the new key keeps the count or lowers
// it.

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

  it('fails when a new entry is added', () => {
    const result = compareSuppressions(base, { ...base, 'src/c.ts': entry(1) });
    expect(result.ok).toBe(false);
    expect(problemsOf(result)).toContain('src/c.ts: new entry');
  });

  it('fails when a new entry takes the count of a deleted entry without a git rename', () => {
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
    expect(problemsOf(result)).toContain('src/lib/b.ts: count goes up from 2 (as src/b.ts) to 3');
  });

  it('fails a git rename when the old key is still in the file', () => {
    const renames = [{ from: 'src/b.ts', to: 'src/lib/b.ts' }];
    const result = compareSuppressions(base, { ...base, 'src/lib/b.ts': entry(2) }, renames);
    expect(result.ok).toBe(false);
    expect(problemsOf(result)).toContain('src/lib/b.ts: new entry');
  });

  it('fails when an entry suppresses a second rule', () => {
    const head = { ...base, 'src/b.ts': { ...entry(2), 'no-restricted-syntax': { count: 1 } } };
    const result = compareSuppressions(base, head);
    expect(result.ok).toBe(false);
    expect(problemsOf(result)).toContain('suppresses "no-restricted-syntax"');
  });

  it('does not match a key with a name from Object.prototype', () => {
    const result = compareSuppressions(base, { ...base, constructor: entry(1) });
    expect(result.ok).toBe(false);
  });

  it.each([
    ['a numeric string', '13'],
    ['a negative count', -1],
    ['a fraction', 1.5],
    ['a missing count', undefined],
  ])('fails when a count is %s', (_name, count) => {
    const head = { 'src/a.ts': { [RULE]: { count } }, 'src/b.ts': entry(2) };
    const result = compareSuppressions(base, head);
    expect(result.ok).toBe(false);
    expect(problemsOf(result)).toContain('src/a.ts: the count is not a whole number of 0 or more');
  });

  it('accepts a count of zero', () => {
    expect(compareSuppressions(base, { 'src/a.ts': entry(0), 'src/b.ts': entry(2) }).ok).toBe(true);
  });

  it('fails when the base holds a count that is not a whole number', () => {
    const badBase = { 'src/a.ts': { [RULE]: { count: '13' } } };
    expect(compareSuppressions(badBase, { 'src/a.ts': entry(1) }).ok).toBe(false);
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

describe('toRepoPaths', () => {
  it('makes each path relative to the repository root', () => {
    expect(
      toRepoPaths(['./', 'adapters/x.tsx', '/repo/tests/e2e/', '../../src/lib'], '/repo/src/hooks', '/repo'),
    ).toEqual(['src/hooks', 'src/hooks/adapters/x.tsx', 'tests/e2e', 'src/lib']);
  });
});

describe('isOutsideRepo', () => {
  it.each(['..', '../x', '../../src'])('is true for %s', (p) => {
    expect(isOutsideRepo(p)).toBe(true);
  });

  it.each(['', 'src', 'src/..x', '..x/y'])('is false for %s', (p) => {
    expect(isOutsideRepo(p)).toBe(false);
  });
});

describe('keysLeft', () => {
  const suppressions = {
    'src/hooks/adapters/useCloverSalesAdapter.tsx': entry(2),
    'src/hooks/useProducts.tsx': entry(13),
    'src/hooksExtra/x.ts': entry(1),
    'tests/e2e/a.spec.ts': entry(4),
  };

  it('finds an exact key', () => {
    expect(keysLeft(suppressions, ['src/hooks/useProducts.tsx'])).toEqual(['src/hooks/useProducts.tsx']);
  });

  it('finds each key under a folder, and not a key of a folder with a longer name', () => {
    expect(keysLeft(suppressions, ['src/hooks'])).toEqual([
      'src/hooks/adapters/useCloverSalesAdapter.tsx',
      'src/hooks/useProducts.tsx',
    ]);
  });

  it('finds each key for the repository root', () => {
    expect(keysLeft(suppressions, [''])).toHaveLength(4);
  });

  it('finds nothing when the slice has no key left', () => {
    expect(keysLeft(suppressions, ['src/lib'])).toEqual([]);
  });

  it('finds nothing when the file does not exist', () => {
    expect(keysLeft(null, ['src/hooks'])).toEqual([]);
  });
});
