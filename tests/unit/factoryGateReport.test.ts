import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it, vi } from 'vitest';
import { createGateReportResponder, FEATURES, SEND_SECRETS } from '../../supabase/functions/_shared/factoryGateReport';

// The report endpoint gives gate counts of production to a session with no
// database access. It must give counts, times and one restaurant id only.

/** Not a secret. A false value of 40 characters. */
const SECRET = 'false-test-value-'.padEnd(40, 'x');
const DEMO = '0a1812a5-33f8-4861-a9d1-801048712875';
const OTHER = '33333333-3333-4333-8333-333333333333';
const RECORD = { step: 'record', window_start: '2026-12-30T00:00:00Z', window_end: '2026-12-31T00:00:00Z' };
const ON = { ...RECORD, step: 'demo', restaurant_id: DEMO };

const counts = {
  mode: 'record',
  restaurant_id: null,
  window_start: '2026-12-30T00:00:00Z',
  window_end: '2026-12-31T00:00:00Z',
  records: 7,
  wrong: 0,
  not_known: 1,
  no_channel: 0,
  sent: 0,
  max_rows_in_run: 3,
};

type Row = { restaurant_id: string | null; mode: string; updated_at: string };
const globalRow = (mode: string, updated_at = '2026-12-29T20:00:00+00:00'): Row => ({ restaurant_id: null, mode, updated_at });

const SEND_NAMES = [
  'SUPABASE_URL',
  'SUPABASE_SERVICE_ROLE_KEY',
  'RESEND_API_KEY',
  'VAPID_PUBLIC_KEY',
  'VAPID_PRIVATE_KEY',
  'VAPID_SUBJECT',
];
/** False values. The response must not hold one of them. */
const ENV: Record<string, string> = Object.fromEntries(SEND_NAMES.map((name) => [name, `false-value-of-${name}`]));
const readEnv = (name: string) => ENV[name];

function setup({ secret = SECRET as string | undefined, rows = [globalRow('record')], result = counts as unknown } = {}) {
  const fetchCounts = vi.fn(async () => result);
  const fetchModeRows = vi.fn(async () => rows);
  const respond = createGateReportResponder({ secret, fetchCounts, fetchModeRows, readEnv });
  return { respond, fetchCounts, fetchModeRows };
}

const request = (params: Record<string, string>, authorization: string | null = `Bearer ${SECRET}`, method = 'GET') =>
  new Request(`https://example.test/factory-gate-report?${new URLSearchParams(params)}`, {
    method,
    headers: authorization === null ? {} : { Authorization: authorization },
  });

describe('factory gate report: who can read', () => {
  it.each<[string, string | null]>([
    ['no header', null],
    ['a wrong secret', `Bearer ${'y'.repeat(40)}`],
    ['the secret with no Bearer', SECRET],
    ['a longer value', `Bearer ${SECRET}x`],
  ])('gives 401 with no detail for %s', async (_name, header) => {
    const { respond, fetchCounts, fetchModeRows } = setup();
    const response = await respond(request(RECORD, header));
    expect(response.status).toBe(401);
    expect(await response.text()).toBe('');
    expect(fetchCounts).not.toHaveBeenCalled();
    expect(fetchModeRows).not.toHaveBeenCalled();
  });

  it.each<[string, string | undefined]>([
    ['missing', undefined],
    ['empty', ''],
    ['31 characters', 'x'.repeat(31)],
  ])('refuses all requests when the secret is %s', async (_name, secret) => {
    const { respond } = setup({ secret: secret ?? '' });
    expect((await respond(request(RECORD, `Bearer ${secret ?? ''}`))).status).toBe(401);
  });

  // `setup` gives a default for undefined. Thus make the responder here.
  it('refuses all requests when the secret is undefined', async () => {
    const respond = createGateReportResponder({
      secret: undefined,
      fetchCounts: async () => counts,
      fetchModeRows: async () => [],
      readEnv,
    });
    for (const header of ['Bearer ', 'Bearer undefined', `Bearer ${SECRET}`]) {
      expect((await respond(request(RECORD, header))).status).toBe(401);
    }
  });

  it('accepts a secret of 32 characters', async () => {
    const { respond } = setup({ secret: 'x'.repeat(32) });
    expect((await respond(request(RECORD, `Bearer ${'x'.repeat(32)}`))).status).toBe(200);
  });

  it('gives 405 for a method that is not GET, after the secret check', async () => {
    const { respond } = setup();
    expect((await respond(request(RECORD, null, 'POST'))).status).toBe(401);
    expect((await respond(request(RECORD, `Bearer ${SECRET}`, 'POST'))).status).toBe(405);
  });
});

describe('factory gate report: input', () => {
  const without = (params: Record<string, string>, key: string) =>
    Object.fromEntries(Object.entries(params).filter(([name]) => name !== key));

  it.each<[string, Record<string, string>]>([
    ['step', without(RECORD, 'step')],
    ['step', { ...RECORD, step: 'replay' }],
    ['step', { ...RECORD, step: 'toString' }],
    ['window_start', without(RECORD, 'window_start')],
    ['window_start', { ...RECORD, window_start: '2026-12-30' }],
    ['window_start', { ...RECORD, window_start: '2026-02-30T00:00:00Z' }],
    ['window_end', { ...RECORD, window_end: '2026-12-31T00:00:00' }],
    ['window_end', { ...RECORD, window_end: '2026-12-30T00:00:00Z' }],
    ['window_end', { ...RECORD, window_end: '2027-01-30T00:00:01Z' }],
    ['restaurant_id', { ...RECORD, restaurant_id: 'x' }],
    ['restaurant_id', { ...RECORD, restaurant_id: '' }],
    ['restaurant_id', { ...ON, step: 'all' }],
    ['restaurant_id', without(ON, 'restaurant_id')],
    ['restaurant_id', { ...ON, step: 'first', restaurant_id: 'x' }],
  ])('refuses a bad %s: %o', async (field, params) => {
    const { respond, fetchCounts } = setup();
    const response = await respond(request(params));
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: `invalid_${field}` });
    expect(fetchCounts).not.toHaveBeenCalled();
  });

  it('accepts a window of 31 days', async () => {
    const { respond } = setup();
    const response = await respond(request({ ...RECORD, window_end: '2027-01-30T00:00:00Z' }));
    expect(response.status).toBe(200);
  });
});

describe('factory gate report: output', () => {
  it('reads all restaurants in mode record for the step record', async () => {
    const { respond, fetchCounts } = setup();
    await respond(request(RECORD));
    expect(fetchCounts).toHaveBeenCalledWith('punch_reminders', {
      p_window_start: RECORD.window_start,
      p_window_end: RECORD.window_end,
      p_restaurant_id: null,
      p_mode: 'record',
    });
  });

  it('reads all restaurants in mode on for the step all', async () => {
    const { respond, fetchCounts, fetchModeRows } = setup();
    const response = await respond(request({ ...RECORD, step: 'all' }));
    expect(response.status).toBe(200);
    expect(fetchCounts).toHaveBeenCalledWith('punch_reminders', expect.objectContaining({ p_restaurant_id: null, p_mode: 'on' }));
    expect(fetchModeRows).toHaveBeenCalledWith('punch_reminders', null);
  });

  it.each(['demo', 'first'])('reads one restaurant in mode on for the step %s', async (step) => {
    const { respond, fetchCounts } = setup();
    await respond(request({ ...ON, step }));
    expect(fetchCounts).toHaveBeenCalledWith('punch_reminders', expect.objectContaining({ p_restaurant_id: DEMO, p_mode: 'on' }));
  });

  it('gives the counts and mode_since only', async () => {
    const { respond } = setup({ result: { ...counts, candidates: [{ shift_id: 'x' }], employee_id: 'x', error: 'x' } });
    const response = await respond(request(RECORD));
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(await response.json()).toEqual({ ...counts, mode_since: '2026-12-29T20:00:00Z', secrets_ok: true });
  });

  // The counts give whole seconds. A start that the session copies from
  // mode_since must not be later than window_start of the same report.
  it('rounds mode_since up to a whole second', async () => {
    const { respond } = setup({ rows: [globalRow('record', '2026-12-29T20:00:00.000001+00:00')] });
    expect((await (await respond(request(RECORD))).json()).mode_since).toBe('2026-12-29T20:00:01Z');
  });

  const ownRow = (mode: string): Row => ({ restaurant_id: DEMO, mode, updated_at: '2026-12-30T10:00:00Z' });

  it.each<[string, Record<string, string>, Row[], string | null]>([
    ['the global row is in another mode', RECORD, [globalRow('off')], null],
    ['there is no row', RECORD, [], null],
    ['the restaurant has its own row', ON, [globalRow('record'), ownRow('on')], '2026-12-30T10:00:00Z'],
    ['the own row is off', ON, [globalRow('on'), ownRow('off')], null],
    ['only the global row is on', ON, [globalRow('on')], '2026-12-29T20:00:00Z'],
    ['step all with a restaurant row', { ...RECORD, step: 'all' }, [globalRow('on'), ownRow('off')], '2026-12-29T20:00:00Z'],
    ['step all with the global row in record', { ...RECORD, step: 'all' }, [globalRow('record'), ownRow('on')], null],
    ['only another restaurant is on', ON, [{ ...ownRow('on'), restaurant_id: OTHER }], null],
    ['step record with a restaurant row', RECORD, [globalRow('record'), ownRow('on')], '2026-12-29T20:00:00Z'],
  ])('gives mode_since when %s', async (_name, params, rows, expected) => {
    const { respond } = setup({ rows });
    expect((await (await respond(request(params))).json()).mode_since).toBe(expected);
  });

  it.each<[string, () => Promise<never> | Promise<null>]>([
    ['the query fails', () => Promise.reject(new Error('relation secret_name does not exist'))],
    ['the query gives no row', async () => null],
  ])('gives 500 with no error text when %s', async (_name, fetchCounts) => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const respond = createGateReportResponder({ secret: SECRET, fetchCounts, fetchModeRows: async () => [], readEnv });
    const response = await respond(request(RECORD));
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: 'report_failed' });
    expect(log).toHaveBeenCalled();
    log.mockRestore();
  });
});

// A record can run in one restaurant. The request then names it. The query filters
// the counts by this id. A request with the wrong scope gives no start.
describe('factory gate report: a record of one restaurant', () => {
  const row = (restaurant_id: string, hour: number, mode = 'record'): Row =>
    ({ restaurant_id, mode, updated_at: `2026-12-30T${hour}:00:00Z` });
  const demo = row(DEMO, 10);
  const other = row(OTHER, 11);
  const all = globalRow('record');
  const ALL_SINCE = '2026-12-29T20:00:00Z';

  /** The answer for a table. The filter is the one of factory-gate-report/index.ts. */
  async function read(table: Row[], id: string | null) {
    const fetchCounts = vi.fn(async (_feature: string, args: { p_restaurant_id: string | null }) =>
      ({ ...counts, restaurant_id: args.p_restaurant_id }));
    const fetchModeRows = async (_feature: string, wanted: string | null) =>
      table.filter((r) => r.restaurant_id === null || (wanted !== null && r.restaurant_id === wanted));
    const respond = createGateReportResponder({ secret: SECRET, fetchCounts, fetchModeRows, readEnv });
    const { mode_since, restaurant_id } = await (await respond(request(id === null ? RECORD : { ...RECORD, restaurant_id: id }))).json();
    expect(fetchCounts).toHaveBeenCalledWith('punch_reminders', expect.objectContaining({ p_restaurant_id: id, p_mode: 'record' }));
    return { mode_since, restaurant_id };
  }

  it.each<[string, Row[], string | null, string | null]>([
    ['no row, all restaurants', [], null, null],
    ['no row, one restaurant', [], DEMO, null],
    ['one row, its restaurant', [demo], DEMO, '2026-12-30T10:00:00Z'],
    ['one row, another restaurant', [demo], OTHER, null],
    ['one row, all restaurants', [demo], null, null],
    ['two rows, the first one', [demo, other], DEMO, '2026-12-30T10:00:00Z'],
    ['two rows, the second one', [demo, other], OTHER, '2026-12-30T11:00:00Z'],
    ['two rows, all restaurants', [demo, other], null, null],
    ['a null row and a row, its restaurant', [all, demo], DEMO, '2026-12-30T10:00:00Z'],
    ['a null row and a row, another restaurant', [all, demo], OTHER, null],
    ['a null row, one restaurant', [all], DEMO, null],
    ['a null row and a row, all restaurants', [all, demo], null, ALL_SINCE],
    ['a null row and a row that is off, its restaurant', [all, row(DEMO, 10, 'off')], DEMO, null],
    ['a null row that is off and a row, its restaurant', [globalRow('off'), demo], DEMO, '2026-12-30T10:00:00Z'],
  ])('%s', async (_name, table, id, since) => {
    expect(await read(table, id)).toEqual({ mode_since: since, restaurant_id: id });
  });
});

describe('factory gate report: the feature', () => {
  it('reads the counts and the mode of the feature in the request', async () => {
    const { respond, fetchCounts, fetchModeRows } = setup();
    const response = await respond(request({ ...RECORD, feature: 'auto_bank_transfers' }));
    expect(response.status).toBe(200);
    expect(fetchCounts).toHaveBeenCalledWith('auto_bank_transfers', expect.objectContaining({ p_mode: 'record' }));
    expect(fetchModeRows).toHaveBeenCalledWith('auto_bank_transfers', null);
    expect(FEATURES.auto_bank_transfers.rpc).toBe('auto_bank_transfers_gate_report');
  });

  it.each(['', 'toString', '__proto__', 'x'])('refuses the feature "%s"', async (feature) => {
    const { respond, fetchCounts } = setup();
    const response = await respond(request({ ...RECORD, feature }));
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: 'invalid_feature' });
    expect(fetchCounts).not.toHaveBeenCalled();
  });

  it('does not ask for an email secret for a feature that sends nothing', async () => {
    const env: Record<string, string> = { SUPABASE_URL: 'x', SUPABASE_SERVICE_ROLE_KEY: 'x' };
    const respond = createGateReportResponder({
      secret: SECRET, fetchCounts: async () => counts, fetchModeRows: async () => [], readEnv: (name) => env[name],
    });
    const secretsOk = async (feature: string) => (await (await respond(request({ ...RECORD, feature }))).json()).secrets_ok;
    expect(await secretsOk('auto_bank_transfers')).toBe(true);
    expect(await secretsOk('punch_reminders')).toBe(false);
  });
});

describe('factory gate report: secrets_ok', () => {
  const report = async (env: Record<string, string | undefined>) => {
    const respond = createGateReportResponder({
      secret: SECRET,
      fetchCounts: async () => counts,
      fetchModeRows: async () => [globalRow('record')],
      readEnv: (name) => env[name],
    });
    return (await respond(request(RECORD))).text();
  };

  it('is true when each secret of the send path is present, and gives no value', async () => {
    const text = await report(ENV);
    expect(JSON.parse(text).secrets_ok).toBe(true);
    expect(text).not.toContain('false-value');
  });

  describe.each(SEND_NAMES)('%s', (name) => {
    it.each<[string, string | undefined]>([
      ['missing', undefined],
      ['empty', ''],
    ])('is false when the value is %s', async (_case, value) => {
      const text = await report({ ...ENV, [name]: value });
      expect(JSON.parse(text).secrets_ok).toBe(false);
      expect(text).not.toContain('false-value');
    });
  });

  // A new variable in the send path must go into the list.
  it('lists each variable that the send path reads', () => {
    const read = ['punch-reminders/index.ts', '_shared/webPushHelper.ts'].flatMap((file) => {
      const text = readFileSync(path.resolve(__dirname, '../../supabase/functions', file), 'utf8');
      return [...text.matchAll(/Deno\.env\.get\('([A-Z_]+)'\)/g)].map((match) => match[1]);
    });
    expect([...SEND_SECRETS].sort()).toEqual([...new Set(read)].sort());
  });
});

// The session copies mode_since into started_at, and then uses started_at as
// window_start. The gate check needs the same instant.
describe('factory gate report: the round trip of mode_since', () => {
  it.each([
    '2026-12-29T20:00:00+00:00',
    '2026-12-29T20:00:00.000001+00:00',
    '2026-12-29T19:59:59.999999+00:00',
    '2026-12-29T20:00:00.5-06:00',
  ])('accepts mode_since of %s as window_start with no change', async (updatedAt) => {
    const rows = [globalRow('record', updatedAt)];
    const first = setup({ rows });
    const since: string = (await (await first.respond(request(RECORD))).json()).mode_since;
    expect(since).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    expect(Date.parse(since)).toBeGreaterThanOrEqual(Date.parse(updatedAt));

    const second = setup({ rows });
    const windowEnd = new Date(Date.parse(since) + 86_400_000).toISOString();
    const response = await second.respond(request({ step: 'record', window_start: since, window_end: windowEnd }));
    expect(response.status).toBe(200);
    expect(second.fetchCounts).toHaveBeenCalledWith('punch_reminders', expect.objectContaining({ p_window_start: since }));
  });
});
