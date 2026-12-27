/**
 * sendWebPushToUsers: the result tells a failed send apart from "no device".
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const sendNotification = vi.fn();
vi.mock('npm:web-push@3.6.7', () => ({
  setVapidDetails: vi.fn(),
  sendNotification: (...args: unknown[]) => sendNotification(...args),
}));

import { sendWebPushToUsers } from '../../supabase/functions/_shared/webPushHelper';

const payload = { title: 't', body: 'b' };
const sub = (id: string) => ({ id, user_id: 'u1', endpoint: `https://push.example/${id}`, p256dh: 'p', auth: 'a' });

function client(data: unknown[] | null, error: { message: string } | null = null) {
  const deleted: string[][] = [];
  const supabase = {
    from: () => ({
      select: () => ({ eq: () => ({ in: async () => ({ data, error }) }) }),
      delete: () => ({ in: async (_c: string, ids: string[]) => { deleted.push(ids); return { error: null }; } }),
    }),
  };
  return { supabase: supabase as never, deleted };
}

let env: Record<string, string>;

beforeEach(() => {
  env = { VAPID_PUBLIC_KEY: 'pub', VAPID_PRIVATE_KEY: 'priv', VAPID_SUBJECT: 'mailto:a@example.test' };
  vi.stubGlobal('Deno', { env: { get: (k: string) => env[k] } });
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  sendNotification.mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const send = (supabase: never) => sendWebPushToUsers(supabase, ['u1'], 'r1', payload);

describe('sendWebPushToUsers failure data', () => {
  it('reports missing VAPID keys', async () => {
    env = {};
    const result = await send(client([sub('1')]).supabase);
    expect(result).toEqual({ sent: 0, cleaned: 0, skipped: 0, failed: 0, lookupFailed: false, notConfigured: true });
  });

  it('reports a failed subscription read', async () => {
    const result = await send(client(null, { message: 'db down' }).supabase);
    expect(result).toEqual({ sent: 0, cleaned: 0, skipped: 0, failed: 0, lookupFailed: true, notConfigured: false });
  });

  it('counts a refusal and a timeout, not a stale subscription', async () => {
    sendNotification.mockImplementation(async (s: { endpoint: string }) => {
      if (s.endpoint.endsWith('/1')) throw { statusCode: 403 };
      if (s.endpoint.endsWith('/2')) throw new Error('socket timeout');
      if (s.endpoint.endsWith('/3')) throw { statusCode: 410 };
    });
    const { supabase, deleted } = client([sub('1'), sub('2'), sub('3'), sub('4')]);
    const result = await send(supabase);
    expect(result).toEqual({ sent: 1, cleaned: 1, skipped: 0, failed: 2, lookupFailed: false, notConfigured: false });
    expect(deleted).toEqual([['3']]);
  });

  it('gives no failure for a user with no subscription', async () => {
    const result = await send(client([]).supabase);
    expect(result).toEqual({ sent: 0, cleaned: 0, skipped: 0, failed: 0, lookupFailed: false, notConfigured: false });
  });
});
