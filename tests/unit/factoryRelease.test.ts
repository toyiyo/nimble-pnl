import { readdirSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { checkMigration } from '../../dev-tools/factory-gate.mjs';

// The product is open source, and each install keeps its trial restaurants and
// modes in its own database. The release tools and the new files hold no id of
// a restaurant.

const read = (file: string) => readFileSync(file, 'utf8');
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

describe('the release of a feature', () => {
  it('has no restaurant id in the tools, the guides and the queries', () => {
    const files = execFileSync('git', ['ls-files', 'dev-tools/factory-*', 'docs/factory', 'docs/FEATURE_RELEASES.md', '.claude/skills/factory', 'supabase/functions/factory-gate-report', 'supabase/functions/_shared/factoryGateReport.ts'], { encoding: 'utf8' })
      .split('\n').filter(Boolean);
    expect(files.length).toBeGreaterThan(5);
    expect(files.filter((file) => UUID.test(read(file)))).toEqual([]);
  });

  it('has no migration that sets the mode of one restaurant', () => {
    const files = readdirSync('supabase/migrations').filter((name) => /feature_releases/.test(read(`supabase/migrations/${name}`)));
    expect(files.length).toBeGreaterThan(2);
    expect(files.filter((name) => UUID.test(read(`supabase/migrations/${name}`)))).toEqual([]);
  });

  it('keeps the number of the old migration of one restaurant, with no effect', () => {
    const sql = read('supabase/migrations/20261231040000_auto_bank_transfers_record.sql');
    expect(sql.replace(/^--.*\n/gm, '').trim()).toBe('SELECT 1;');
  });

  it('turns punch_reminders on for all in a new install', () => {
    const release = read('supabase/migrations/20270101110000_feature_modes_per_install.sql');
    expect(checkMigration(release).modeChanges).toEqual([{ feature: 'punch_reminders', mode: 'on' }]);
  });
});
