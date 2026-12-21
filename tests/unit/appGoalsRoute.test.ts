import { existsSync, readFileSync } from 'fs';
import path from 'path';

import { describe, expect, it } from 'vitest';

/**
 * `src/App.tsx` is too large a provider and router tree to render in a unit
 * test. This test uses the source-text pattern of `appLaborRoute.test.ts`.
 *
 * Design doc: docs/superpowers/specs/2026-12-13-sales-goals-design.md, section 6.
 * The `/goals` route is lazy, inside `ProtectedRoute`, with its own `Suspense`
 * and a skeleton fallback.
 */
describe('App.tsx registers the /goals route', () => {
  const appSource = readFileSync(path.resolve(__dirname, '../../src/App.tsx'), 'utf-8');

  it('lazy-imports the Goals page', () => {
    expect(appSource).toMatch(
      /const\s+Goals\s*=\s*lazy\(\(\)\s*=>\s*import\(["']\.\/pages\/Goals["']\)\);/
    );
  });

  it('does not eagerly import the Goals page', () => {
    expect(appSource).not.toMatch(/import\s+Goals\s+from/);
  });

  it('registers /goals inside ProtectedRoute with its own Suspense and a Skeleton fallback', () => {
    const match = appSource.match(
      /<Route\s+path="\/goals"\s+element=\{([\s\S]*?)\}\s*\/>/
    );
    expect(match).not.toBeNull();
    const element = match![1];
    expect(element).toMatch(/^\s*<ProtectedRoute>/);
    expect(element).toMatch(/<\/ProtectedRoute>\s*$/);
    expect(element).toMatch(/<Suspense[\s\S]*fallback=\{[\s\S]*<Skeleton[\s\S]*<Goals\s*\/>[\s\S]*<\/Suspense>/);
  });

  it('has a Goals page module for the route to resolve', () => {
    expect(existsSync(path.resolve(__dirname, '../../src/pages/Goals.tsx'))).toBe(true);
  });
});
