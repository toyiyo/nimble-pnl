import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, it, expect } from 'vitest';
import { checkGateResult, evaluate } from '../../dev-tools/factory-gate.mjs';
import { buildGateResult } from '../../dev-tools/factory-gate-result.mjs';

const FEATURE = 'punch_reminders';
const DEMO = '0a1812a5-33f8-4861-a9d1-801048712875';
const FIRST = '22222222-2222-4222-8222-222222222222';
const NOW = new Date('2027-01-02T16:00:00Z');
const FIELDS = [
  'feature', 'step', 'restaurant_id', 'checked_at', 'window_start', 'window_end', 'records', 'wrong',
  'not_known', 'no_channel', 'sent', 'max_rows_in_run', 'health_percent', 'secrets_ok',
];

/** One row of the gate query for the step record. */
const row = {
  mode: 'record',
  restaurant_id: null,
  window_start: '2027-01-01T15:00:00Z',
  window_end: '2027-01-02T15:00:00Z',
  records: 12,
  wrong: 0,
  not_known: 1,
  no_channel: 2,
  sent: 0,
  max_rows_in_run: 3,
  candidates: [{ verdict: 'not_known', employee_id: FIRST }],
};

const build = (step: string, restaurantId: string | null, counts: object = row) =>
  buildGateResult({ feature: FEATURE, step, restaurantId, counts, healthPercent: 99.5, secretsOk: true, now: NOW });

describe('buildGateResult', () => {
  it.each([
    ['record', null, row, FIRST],
    ['demo', DEMO, { ...row, records: 3, no_channel: 0, sent: 3 }, FIRST],
    ['first', FIRST, row, null],
  ])('makes a result for step %s that the gate accepts', (step, restaurantId, counts, changed) => {
    const change = { feature: FEATURE, restaurantId: changed, mode: 'on' };
    expect(checkGateResult(build(step, restaurantId, counts), change, NOW)).toEqual([]);
  });

  it('has only the fields of the gate, with no candidate list', () => {
    expect(Object.keys(build('record', null))).toEqual(FIELDS);
  });

  it('does not make a value for a count that is missing', () => {
    const { wrong: _wrong, ...counts } = row;
    expect(checkGateResult(build('record', null, counts), { feature: FEATURE, restaurantId: FIRST, mode: 'on' }, NOW))
      .toEqual(['wrong is missing or has the wrong type']);
  });
});

describe('the command', () => {
  const script = path.resolve('dev-tools/factory-gate-result.mjs');
  const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
  const good = { ...row, window_start: hoursAgo(26), window_end: hoursAgo(1), health_percent: 100, secrets_ok: true };
  const output = (step: string) => path.join(repo, `docs/factory/gates/${FEATURE}/${step}.json`);
  let repo: string;

  beforeAll(() => {
    repo = realpathSync(mkdtempSync(path.join(tmpdir(), 'factory-gate-result-')));
    execFileSync('git', ['init', '-q'], { cwd: repo });
  });
  afterAll(() => rmSync(repo, { recursive: true, force: true }));

  /** Counts that are good for the step. */
  const goodFor = (step: string) => {
    if (step === 'replay') return { ...good, mode: 'replay' };
    if (step === 'record') return good;
    return { ...good, mode: 'on', restaurant_id: step === 'demo' ? DEMO : FIRST };
  };

  const goodDemo = () => ({ ...goodFor('demo'), records: 3, no_channel: 0, sent: 3 });

  function runCommand(step: string, counts: unknown, extra: string[] = []) {
    writeFileSync(path.join(repo, 'counts.json'), JSON.stringify(counts));
    const args = [script, '--step', step, '--counts', 'counts.json', ...extra];
    const { status, stdout, stderr } = spawnSync('node', args, { cwd: repo, encoding: 'utf8' });
    return { status, text: stdout + stderr };
  }

  it('writes the gate file and exits 0 for good counts', () => {
    expect(runCommand('record', good)).toMatchObject({ status: 0 });
    const result = JSON.parse(readFileSync(output('record'), 'utf8'));
    expect(Object.keys(result)).toEqual(FIELDS);
    expect(result).toMatchObject({ step: 'record', restaurant_id: null, records: 12, health_percent: 100 });
  });

  it('writes the restaurant of a record of one restaurant', () => {
    expect(runCommand('record', { ...good, restaurant_id: FIRST })).toMatchObject({ status: 0 });
    expect(JSON.parse(readFileSync(output('record'), 'utf8'))).toMatchObject({ step: 'record', restaurant_id: FIRST });
  });

  it('exits 1 for wrong: 1', () => {
    const { status, text } = runCommand('record', { ...good, wrong: 1 });
    expect(status).toBe(1);
    expect(text).toContain('wrong is 1, not 0');
  });

  it.each([
    ['record', { ...good, restaurant_id: '' }, 'restaurant_id must be null or an id for step record'],
    ['demo', { ...good, mode: 'on' }, 'restaurant_id must be an id for step demo'],
    ['first', { ...good, mode: 'on' }, 'restaurant_id must be an id for step first'],
    ['record', { ...good, mode: undefined }, 'mode must be "record" for step record, not undefined'],
    ['record', { ...good, restaurant_id: undefined }, 'restaurant_id must be null or an id for step record'],
    ['replay', { ...good, mode: 'replay', restaurant_id: undefined }, 'restaurant_id must be null for step replay'],
    ['replay', { ...good, mode: 'replay', restaurant_id: FIRST }, 'restaurant_id must be null for step replay'],
    ['record', { ...good, health_percent: undefined }, 'health_percent is missing or has the wrong type'],
  ])('exits 1 for a bad input of step %s', (step, counts, problem) => {
    const { status, text } = runCommand(step, counts);
    expect(status).toBe(1);
    expect(text).toContain(problem);
  });

  it('accepts the demo and the first step with their restaurant', () => {
    expect(runCommand('demo', goodDemo())).toMatchObject({ status: 0 });
    expect(JSON.parse(readFileSync(output('demo'), 'utf8'))).toMatchObject({ records: 3, no_channel: 0, sent: 3 });
    expect(runCommand('first', goodFor('first'))).toMatchObject({ status: 0 });
    expect(Object.keys(JSON.parse(readFileSync(output('first'), 'utf8')))).toEqual(FIELDS);
  });

  it.each([
    ['a message that was not sent', { sent: 2 }, 'sent is 2, not 3'],
    ['a person with no channel', { sent: 2, no_channel: 1 }, 'no_channel is 1, not 0'],
    ['no sent count', { sent: undefined }, 'sent is missing or has the wrong type'],
    ['no no_channel count', { no_channel: undefined }, 'no_channel is missing or has the wrong type'],
  ])('exits 1 for a demo with %s', (_name, change, problem) => {
    const { status, text } = runCommand('demo', { ...goodDemo(), ...change });
    expect(status).toBe(1);
    expect(text).toContain(problem);
  });

  it.each([
    ['record', 'replay'], ['record', 'demo'], ['record', 'first'],
    ['replay', 'record'], ['replay', 'demo'], ['replay', 'first'],
    ['demo', 'record'], ['demo', 'replay'], ['first', 'record'], ['first', 'replay'],
  ])('exits 1 when the counts of step %s are given for step %s', (source, step) => {
    const { status, text } = runCommand(step, goodFor(source));
    expect(status).toBe(1);
    expect(text).toContain(`for step ${step}`);
  });

  it('writes no file for the wrong mode when the restaurant is correct', () => {
    rmSync(output('first'), { force: true });
    const { status, text } = runCommand('first', { ...good, restaurant_id: FIRST });
    expect(status).toBe(1);
    expect(existsSync(output('first'))).toBe(false);
    expect(text).toContain('mode must be "on" for step first, not "record"');
  });

  it('writes a replay file with no health proof, and the gate accepts the file', () => {
    // The replay query has no column `sent`.
    const { health_percent: _health, secrets_ok: _secrets, sent: _sent, ...counts } = { ...good, mode: 'replay' };
    expect(runCommand('replay', counts)).toMatchObject({ status: 0 });
    const text = readFileSync(output('replay'), 'utf8');
    expect(JSON.parse(text)).toMatchObject({ step: 'replay', health_percent: 0, secrets_ok: false });
    expect(JSON.parse(text)).not.toHaveProperty('sent');
    const file = `docs/factory/gates/${FEATURE}/replay.json`;
    expect(evaluate({
      files: [{ status: 'A', path: file }],
      readBase: () => null,
      readHead: (name: string) => (name === file ? text : null),
      listBase: () => [],
      readAttributes: () => [],
      now: new Date(),
    })).toEqual({ ok: true, problems: [] });
  });

  it('exits 1 for a replay with a wrong reminder', () => {
    expect(runCommand('replay', { ...goodFor('replay'), wrong: 1 }).text).toContain('wrong is 1, not 0');
  });

  it.each([
    ['an unknown step', 'other', good, []],
    ['a feature name that is a path', 'record', good, ['--feature', '../x']],
    ['a counts file with a list', 'record', [good], []],
  ])('exits 2 for %s', (_name, step, counts, extra) => {
    expect(runCommand(step, counts, extra)).toMatchObject({ status: 2 });
    expect(existsSync(path.join(repo, 'docs/factory/x'))).toBe(false);
  });
});
