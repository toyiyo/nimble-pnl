import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it, vi } from 'vitest';
import { createGateReportResponder, SEND_SECRETS } from '../../supabase/functions/_shared/factoryGateReport';

// The report endpoint gives gate counts of production to a session with no
// database access. It must give counts, times and problems only.

/** Not a secret. A false value of 40 characters. */
const SECRET = 'false-test-value-'.padEnd(40, 'x');
const RECORD = { feature: 'punch_reminders', step: 'record' };

/** The result of `feature_gate`. */
const gate = {
  step: 'record',
  ok: true,
  problems: [],
  mode_since: '2026-12-29T20:00:00+00:00',
  window_start: '2026-12-29T20:00:00Z',
  window_end: '2026-12-31T00:00:00Z',
  records: 7,
  wrong: 0,
  not_known: 1,
  no_channel: 0,
  sent: 0,
  max_rows_in_run: 3,
  health_percent: 99.5,
  secrets_ok: true,
};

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

function setup({ secret = SECRET as string | undefined, result = gate as unknown } = {}) {
  const fetchGate = vi.fn(async (): Promise<unknown> => result);
  return { respond: createGateReportResponder({ secret, fetchGate, readEnv }), fetchGate };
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
    const { respond, fetchGate } = setup();
    const response = await respond(request(RECORD, header));
    expect(response.status).toBe(401);
    expect(await response.text()).toBe('');
    expect(fetchGate).not.toHaveBeenCalled();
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
      fetchGate: async () => gate,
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
  it.each<[string, Record<string, string>]>([
    ['feature', { step: 'record' }],
    ['feature', { ...RECORD, feature: 'x' }],
    ['feature', { ...RECORD, feature: 'toString' }],
    ['feature', { ...RECORD, feature: '__proto__' }],
    ['step', { feature: 'punch_reminders' }],
    ['step', { ...RECORD, step: 'replay' }],
    ['step', { ...RECORD, step: 'toString' }],
    ['health_percent', { ...RECORD, health_percent: '' }],
    ['health_percent', { ...RECORD, health_percent: '1e2' }],
    ['health_percent', { ...RECORD, health_percent: '-1' }],
    ['health_percent', { ...RECORD, health_percent: '100.1' }],
  ])('refuses a bad %s: %o', async (field, params) => {
    const { respond, fetchGate } = setup();
    const response = await respond(request(params));
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: `invalid_${field}` });
    expect(fetchGate).not.toHaveBeenCalled();
  });

  it.each(['record', 'demo', 'first', 'all'])('reads the gate of the step %s', async (step) => {
    const { respond, fetchGate } = setup();
    expect((await respond(request({ ...RECORD, step, health_percent: '99.5' }))).status).toBe(200);
    expect(fetchGate).toHaveBeenCalledWith('punch_reminders', step, { health_percent: 99.5, secrets_ok: true });
  });

  it('gives no health value when the request has none', async () => {
    const { respond, fetchGate } = setup();
    await respond(request(RECORD));
    expect(fetchGate).toHaveBeenCalledWith('punch_reminders', 'record', { health_percent: null, secrets_ok: true });
  });
});

describe('factory gate report: output', () => {
  it('gives the fields of the gate only', async () => {
    const { respond } = setup({ result: { ...gate, restaurant_id: 'an-id', mode: 'record', name: 'a name' } });
    const response = await respond(request(RECORD));
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(await response.json()).toEqual(gate);
  });

  it('gives null for a count that the gate does not have', async () => {
    const { respond } = setup({ result: { step: 'record', ok: false, problems: ['the mode is not record'] } });
    expect(await (await respond(request(RECORD))).json()).toMatchObject({ ok: false, records: null, mode_since: null });
  });

  it.each<[string, () => Promise<unknown>]>([
    ['the query fails', () => Promise.reject(new Error('a detail of the database'))],
    ['the query gives no result', () => Promise.resolve(null)],
  ])('gives 500 with no detail when %s', async (_name, fetchGate) => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const response = await createGateReportResponder({ secret: SECRET, fetchGate, readEnv })(request(RECORD));
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: 'report_failed' });
    log.mockRestore();
  });
});

describe('factory gate report: secrets_ok', () => {
  const report = async (env: Record<string, string | undefined>, feature = 'punch_reminders') => {
    const respond = createGateReportResponder({
      secret: SECRET,
      fetchGate: async (_feature, _step, evidence) => ({ ...gate, ...evidence }),
      readEnv: (name) => env[name],
    });
    return (await respond(request({ ...RECORD, feature }))).text();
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

  it('does not ask for an email secret for a feature that sends nothing', async () => {
    const env = { SUPABASE_URL: 'a', SUPABASE_SERVICE_ROLE_KEY: 'b' };
    expect(JSON.parse(await report(env, 'auto_bank_transfers')).secrets_ok).toBe(true);
    expect(JSON.parse(await report(env)).secrets_ok).toBe(false);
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
