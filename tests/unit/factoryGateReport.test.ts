import { describe, expect, it, vi } from 'vitest';
import { createGateReportResponder } from '../../supabase/functions/_shared/factoryGateReport';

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
  max_rows_in_run: 3,
};

type Row = { restaurant_id: string | null; mode: string; updated_at: string };
const globalRow = (mode: string, updated_at = '2026-12-29T20:00:00+00:00'): Row => ({ restaurant_id: null, mode, updated_at });

function setup({ secret = SECRET as string | undefined, rows = [globalRow('record')], result = counts as unknown } = {}) {
  const fetchCounts = vi.fn(async () => result);
  const fetchModeRows = vi.fn(async () => rows);
  const respond = createGateReportResponder({ secret, fetchCounts, fetchModeRows });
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
    ['restaurant_id', { ...RECORD, restaurant_id: DEMO }],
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
    expect(fetchCounts).toHaveBeenCalledWith({
      p_window_start: RECORD.window_start,
      p_window_end: RECORD.window_end,
      p_restaurant_id: null,
      p_mode: 'record',
    });
  });

  it.each(['demo', 'first'])('reads one restaurant in mode on for the step %s', async (step) => {
    const { respond, fetchCounts } = setup();
    await respond(request({ ...ON, step }));
    expect(fetchCounts).toHaveBeenCalledWith(expect.objectContaining({ p_restaurant_id: DEMO, p_mode: 'on' }));
  });

  it('gives the counts and mode_since only', async () => {
    const { respond } = setup({ result: { ...counts, candidates: [{ shift_id: 'x' }], employee_id: 'x', error: 'x' } });
    const response = await respond(request(RECORD));
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(await response.json()).toEqual({ ...counts, mode_since: '2026-12-29T20:00:00Z' });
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
    const respond = createGateReportResponder({ secret: SECRET, fetchCounts, fetchModeRows: async () => [] });
    const response = await respond(request(RECORD));
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: 'report_failed' });
    expect(log).toHaveBeenCalled();
    log.mockRestore();
  });
});
