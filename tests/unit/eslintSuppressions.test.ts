import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { ESLint } from 'eslint';

/**
 * The lint ratchet (docs/LINT.md).
 * - While `eslint-suppressions.json` exists, it can suppress only
 *   `@typescript-eslint/no-explicit-any`.
 * - While the file exists, `npm run lint` passes
 *   `--pass-on-unpruned-suppressions`. Then a PR that deletes an `any` does
 *   not fail.
 * - The final PR deletes the file. The script then goes back to `eslint .`.
 */
const repoRoot = path.resolve(__dirname, '../..');
const suppressionsPath = path.join(repoRoot, 'eslint-suppressions.json');
const lintScript: string = JSON.parse(readFileSync(path.join(repoRoot, 'package.json'), 'utf8')).scripts.lint;

describe('eslint-suppressions.json', () => {
  if (existsSync(suppressionsPath)) {
    const suppressions: Record<string, Record<string, { count: number }>> = JSON.parse(
      readFileSync(suppressionsPath, 'utf8'),
    );

    it('suppresses only @typescript-eslint/no-explicit-any', () => {
      const rules = new Set(Object.values(suppressions).flatMap((entry) => Object.keys(entry)));
      expect([...rules]).toEqual(['@typescript-eslint/no-explicit-any']);
    });

    it('runs npm run lint with --pass-on-unpruned-suppressions', () => {
      expect(lintScript).toBe('eslint . --pass-on-unpruned-suppressions');
    });
  } else {
    it('runs npm run lint as plain eslint .', () => {
      expect(lintScript).toBe('eslint .');
    });
  }
});

describe('ESLint global ignores', () => {
  const eslint = new ESLint({ cwd: repoRoot });

  it.each([
    '.claude/worktrees/some-branch/src/App.tsx',
    '.worktrees/some-branch/src/App.tsx',
    'dev-tools/qa/scratch/flow.spec.ts',
    'marketing/site/x.ts',
    'demo-video/src/x.tsx',
    'coverage/lcov-report/x.ts',
    'playwright-report/x.ts',
    'test-results/x.ts',
  ])('ignores generated or copied tree %s', async (file) => {
    expect(await eslint.isPathIgnored(path.join(repoRoot, file))).toBe(true);
  });

  it.each(['src/App.tsx', 'supabase/functions/_shared/cors.ts', 'tests/unit/eslintSuppressions.test.ts'])(
    'still lints %s',
    async (file) => {
      expect(await eslint.isPathIgnored(path.join(repoRoot, file))).toBe(false);
    },
  );
});
