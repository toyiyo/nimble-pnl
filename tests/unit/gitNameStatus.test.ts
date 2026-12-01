import { describe, it, expect } from 'vitest';
import { parseNameStatus } from '../../dev-tools/git-name-status.mjs';

// `git diff --name-status -z -M` separates each field with NUL. Git does not
// quote a path in this form, so a path with a space or a non-ASCII letter
// stays exact.

describe('parseNameStatus', () => {
  it('parses modified, added, deleted, type-changed, renamed and copied paths', () => {
    const text = [
      'M', 'src/a.ts',
      'A', 'src/café.ts',
      'D', 'src/dir with space/x.ts',
      'T', 'src/d.ts',
      'R100', 'supabase/functions/foo/index.ts', 'docs/foo.txt',
      'C075', 'src/b.ts', 'src/c.ts',
      '',
    ].join('\0');
    expect(parseNameStatus(text)).toEqual([
      { status: 'M', path: 'src/a.ts' },
      { status: 'A', path: 'src/café.ts' },
      { status: 'D', path: 'src/dir with space/x.ts' },
      { status: 'T', path: 'src/d.ts' },
      { status: 'R', from: 'supabase/functions/foo/index.ts', path: 'docs/foo.txt' },
      { status: 'C', from: 'src/b.ts', path: 'src/c.ts' },
    ]);
  });

  it('returns an empty list for empty output', () => {
    expect(parseNameStatus('')).toEqual([]);
  });
});
