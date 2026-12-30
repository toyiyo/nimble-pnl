import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { checkMigration, evaluate } from '../../dev-tools/factory-gate.mjs';

// The release file of punch reminders, and the migrations of this release.

const RELEASE = 'docs/factory/releases/punch_reminders.json';
const STEPS = ['replay', 'record', 'demo', 'first', 'all', 'done'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const isTime = (value: unknown) => typeof value === 'string' && !Number.isNaN(Date.parse(value));

const read = (file: string) => (existsSync(file) ? readFileSync(file, 'utf8') : null);

/** The one migration with this end of the file name. */
function migration(suffix: string) {
  const names = readdirSync('supabase/migrations').filter((name) => name.endsWith(suffix));
  expect(names).toHaveLength(1);
  return { name: names[0], sql: readFileSync(`supabase/migrations/${names[0]}`, 'utf8') };
}

describe('the release file of punch reminders', () => {
  const release = () => JSON.parse(readFileSync(RELEASE, 'utf8'));

  it('has the release shape', () => {
    const file = release();
    expect(Object.keys(file).sort()).toEqual(['feature', 'history', 'restaurants', 'started_at', 'step']);
    expect(file.feature).toBe('punch_reminders');
    expect(STEPS).toContain(file.step);
    expect(file.started_at === null || isTime(file.started_at)).toBe(true);
    expect(Object.keys(file.restaurants).sort()).toEqual(['demo', 'first']);
    expect(file.restaurants.demo).toMatch(UUID);
    expect(file.restaurants.first).toMatch(UUID);
    expect(file.history.length).toBeGreaterThan(0);
    for (const entry of file.history) {
      expect(Object.keys(entry).sort()).toEqual(['ended_at', 'result', 'started_at', 'step']);
      expect(STEPS).toContain(entry.step);
      expect(isTime(entry.ended_at)).toBe(true);
      // A mode that did not start has no start time. Then the step did not pass.
      const didNotStart = entry.started_at === null && entry.result !== 'passed';
      expect(isTime(entry.started_at) || didNotStart).toBe(true);
    }
  });

  it('has a gate file for each step that passed', () => {
    const passed = release().history.filter(
      (entry: { result: string; step: string }) => entry.result === 'passed' && entry.step !== 'all',
    );
    expect(passed.map((entry: { step: string }) => entry.step)).toContain('replay');
    for (const { step } of passed) {
      const gate = JSON.parse(readFileSync(`docs/factory/gates/punch_reminders/${step}.json`, 'utf8'));
      expect(gate).toMatchObject({ feature: 'punch_reminders', step });
    }
  });

  it('passes the release file check of the gate as a new file', () => {
    const files = [{ status: 'A', path: RELEASE }];
    expect(evaluate({ files, readBase: () => null, readHead: read, now: new Date() }).problems).toEqual([]);
  });
});

describe('the migrations of the record step', () => {
  // The newest migration on main when this release started.
  const NEWEST_ON_MAIN = '20261228030000';

  it('sets mode record for all restaurants, and does no other change', () => {
    const { name, sql } = migration('_punch_reminders_record.sql');
    expect(name.slice(0, 14) > NEWEST_ON_MAIN).toBe(true);
    expect(checkMigration(sql)).toEqual({
      problems: [],
      modeChanges: [{ feature: 'punch_reminders', restaurantId: null, mode: 'record' }],
    });
  });

  it('adds the report function with no mode change', () => {
    const { name, sql } = migration('_punch_reminders_gate_report.sql');
    expect(name.slice(0, 14) > NEWEST_ON_MAIN).toBe(true);
    expect(checkMigration(sql, { olderNames: () => new Set<string>() })).toEqual({ problems: [], modeChanges: [] });
  });
});
