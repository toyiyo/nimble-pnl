import { describe, it, expect, vi } from 'vitest';
import {
  toastDisplayName,
  shouldSyncEmployees,
  syncToastEmployees,
} from '../../supabase/functions/_shared/toastEmployeeSync';

const NOW = new Date('2026-12-17T12:00:00.000Z');
const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString();
const H = 3600 * 1000;

describe('toastDisplayName', () => {
  it('prefers chosenName with last name', () => {
    expect(toastDisplayName({ chosenName: 'Jo', firstName: 'Joanna', lastName: 'Ruiz' })).toBe('Jo Ruiz');
  });
  it('trims and skips null parts', () => {
    expect(toastDisplayName({ firstName: ' Ana ', lastName: null })).toBe('Ana');
  });
  it('returns null for blank names', () => {
    expect(toastDisplayName({ firstName: '  ', lastName: '' })).toBeNull();
  });
});

describe('shouldSyncEmployees', () => {
  it('syncs when never synced', () => {
    expect(shouldSyncEmployees(NOW, null, null)).toBe(true);
  });
  it('ok: waits 24 h', () => {
    expect(shouldSyncEmployees(NOW, ago(23 * H), 'ok')).toBe(false);
    expect(shouldSyncEmployees(NOW, ago(25 * H), 'ok')).toBe(true);
  });
  it('no_access: waits 24 h', () => {
    expect(shouldSyncEmployees(NOW, ago(23 * H), 'no_access')).toBe(false);
  });
  it('error: waits 1 h', () => {
    expect(shouldSyncEmployees(NOW, ago(59 * 60000), 'error')).toBe(false);
    expect(shouldSyncEmployees(NOW, ago(61 * 60000), 'error')).toBe(true);
  });
});

function makeSupabase() {
  const upsert = vi.fn().mockResolvedValue({ error: null });
  const eq = vi.fn().mockResolvedValue({ error: null });
  const update = vi.fn().mockReturnValue({ eq });
  const from = vi.fn((table: string) =>
    table === 'toast_employees' ? { upsert } : { update },
  );
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { supabase: { from } as any, upsert, update, eq, from };
}

const baseArgs = {
  connectionId: 'conn-1',
  restaurantId: 'rest-1',
  toastRestaurantGuid: 'guid-1',
  accessToken: 'tok',
  syncedAt: null,
  status: null,
  now: NOW,
};

describe('syncToastEmployees', () => {
  it('upserts employees on 200', async () => {
    const m = makeSupabase();
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => [
        { guid: 'e1', firstName: 'Ana', lastName: 'Lopez', deleted: false },
        { guid: 'e2', firstName: ' ', lastName: '', deleted: true },
      ],
    });
    const r = await syncToastEmployees({ ...baseArgs, supabase: m.supabase, fetchImpl });
    expect(r).toEqual({ skipped: false, status: 'ok', count: 2 });
    expect(m.upsert).toHaveBeenCalledTimes(1);
    const [rows, opts] = m.upsert.mock.calls[0];
    expect(rows).toHaveLength(2);
    expect(rows[1].display_name).toBeNull();
    expect(opts).toEqual({ onConflict: 'restaurant_id,toast_employee_guid' });
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe('https://ws-api.toasttab.com/labor/v1/employees');
    expect(init.headers['Toast-Restaurant-External-ID']).toBe('guid-1');
    expect(m.update.mock.calls[0][0]).toMatchObject({ employees_sync_status: 'ok' });
    expect(m.update.mock.calls[0][0].employees_synced_at).toBeTruthy();
  });

  it.each([
    [403, 'no_access'],
    [401, 'error'],
    [500, 'error'],
  ])('maps HTTP %i to %s without upsert', async (code, status) => {
    const m = makeSupabase();
    const fetchImpl = vi.fn().mockResolvedValue({ ok: false, status: code, json: async () => ({}) });
    const r = await syncToastEmployees({ ...baseArgs, supabase: m.supabase, fetchImpl });
    expect(r.status).toBe(status);
    expect(m.upsert).not.toHaveBeenCalled();
    expect(m.update.mock.calls[0][0]).toMatchObject({ employees_sync_status: status });
    expect(m.update.mock.calls[0][0].employees_synced_at).toBeTruthy();
  });

  it('returns error when fetch rejects', async () => {
    const m = makeSupabase();
    const fetchImpl = vi.fn().mockRejectedValue(new Error('aborted'));
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const r = await syncToastEmployees({ ...baseArgs, supabase: m.supabase, fetchImpl });
    spy.mockRestore();
    expect(r.status).toBe('error');
    expect(m.upsert).not.toHaveBeenCalled();
    expect(m.update.mock.calls[0][0]).toMatchObject({ employees_sync_status: 'error' });
  });

  it('keeps the abort timer active while the body is read', async () => {
    vi.useFakeTimers();
    try {
      const m = makeSupabase();
      const fetchImpl = vi.fn().mockImplementation(async (_u: string, init: RequestInit) => ({
        ok: true,
        status: 200,
        json: () =>
          new Promise((_resolve, reject) => {
            init.signal?.addEventListener('abort', () => reject(new Error('aborted')));
          }),
      }));
      const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const p = syncToastEmployees({ ...baseArgs, supabase: m.supabase, fetchImpl });
      await vi.advanceTimersByTimeAsync(6000);
      const r = await p;
      spy.mockRestore();
      expect(r.status).toBe('error');
      expect(m.upsert).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('skips when synced recently', async () => {
    const m = makeSupabase();
    const fetchImpl = vi.fn();
    const r = await syncToastEmployees({
      ...baseArgs, supabase: m.supabase, fetchImpl, syncedAt: ago(1 * H), status: 'ok',
    });
    expect(r).toEqual({ skipped: true });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
