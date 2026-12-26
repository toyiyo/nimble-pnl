import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(__dirname, '../..');
const GENERATED = new Set(['src/integrations/supabase/types.ts', 'src/types/supabase.ts']);

function sourceFiles(dir: string): string[] {
  return readdirSync(join(root, dir), { recursive: true, encoding: 'utf8' })
    .map((file) => `${dir}/${file}`)
    .filter((file) => /\.tsx?$/.test(file) && !GENERATED.has(file));
}

// An automatic adjustment hides a bank difference in equity. The sync and the
// page show the difference, and a person decides.
describe('automatic reconciliation adjustment', () => {
  it('has no caller in the app or in the edge functions', () => {
    const callers = [...sourceFiles('src'), ...sourceFiles('supabase/functions')]
      .filter((file) => readFileSync(join(root, file), 'utf8').includes('apply_reconciliation_adjustment'));
    expect(callers).toEqual([]);
  });
});
