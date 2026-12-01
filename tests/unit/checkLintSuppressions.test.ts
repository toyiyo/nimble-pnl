import { describe, it, expect } from 'vitest';
import { compareSuppressions } from '../../dev-tools/check-lint-suppressions.mjs';

// eslint-suppressions.json is a ratchet (docs/LINT.md). A PR may lower a
// count or delete an entry. It may not raise a count, add a file, or suppress
// a second rule. A rename that keeps the count is permitted.

const RULE = '@typescript-eslint/no-explicit-any';
const entry = (count: number) => ({ [RULE]: { count } });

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
    expect(result.problems.join('\n')).toContain('src/a.ts');
  });

  it('fails when a new file is added', () => {
    const result = compareSuppressions(base, { ...base, 'src/c.ts': entry(1) });
    expect(result.ok).toBe(false);
    expect(result.problems.join('\n')).toContain('src/c.ts');
  });

  it('passes a rename that keeps the count', () => {
    const result = compareSuppressions(base, { 'src/a.ts': entry(3), 'src/lib/b.ts': entry(2) });
    expect(result.ok).toBe(true);
  });

  it('fails a rename that raises the count', () => {
    const result = compareSuppressions(base, { 'src/a.ts': entry(3), 'src/lib/b.ts': entry(3) });
    expect(result.ok).toBe(false);
  });

  it('fails when an entry suppresses a second rule', () => {
    const head = { ...base, 'src/b.ts': { ...entry(2), 'no-restricted-syntax': { count: 1 } } };
    const result = compareSuppressions(base, head);
    expect(result.ok).toBe(false);
    expect(result.problems.join('\n')).toContain('no-restricted-syntax');
  });

  it('passes when the base has no file (the PR that adds the ratchet)', () => {
    expect(compareSuppressions(null, base).ok).toBe(true);
  });

  it('still rejects a second rule when the base has no file', () => {
    const head = { 'src/a.ts': { 'no-restricted-syntax': { count: 1 } } };
    expect(compareSuppressions(null, head).ok).toBe(false);
  });

  it('passes when the head has no file (the PR that deletes the ratchet)', () => {
    expect(compareSuppressions(base, null).ok).toBe(true);
  });
});
