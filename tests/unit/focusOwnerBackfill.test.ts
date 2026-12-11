/**
 * focusOwnerBackfill.test.ts
 *
 * Unit tests for supabase/functions/_shared/focusOwnerBackfill.ts (design D2).
 *
 * The second backfill loop re-reads the 90 old days of each Focus connection
 * after the first backfill ends, so the upsert fills the POS login on old lines.
 * TLA+ model: specs/tla/focus-owner-backfill/FocusOwnerBackfill.tla.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  runOwnerBackfill,
  OWNER_BACKFILL_LIMIT,
  OWNER_BACKFILL_MIN_MS,
  type OwnerBackfillDeps,
} from '../../supabase/functions/_shared/focusOwnerBackfill';
import { TARGET_DAYS } from '../../supabase/functions/_shared/focusBackfillBatch';

const ROW_1 = {
  id: 'conn-1',
  restaurant_id: '00000000-0000-0000-0000-000000000001',
  store_id: 'store-1',
  timezone: 'America/Chicago',
  owner_backfill_cursor: 10,
  api_key: 'key-1',
  api_secret_encrypted: 'enc-1',
  environment: 'production',
};

const ROW_2 = {
  ...ROW_1,
  id: 'conn-2',
  restaurant_id: '00000000-0000-0000-0000-000000000002',
  owner_backfill_cursor: 0,
};

function makeClient(opts: {
  rows?: unknown[] | null;
  queryError?: { message: string } | null;
  casRowCount?: number;
} = {}) {
  // Keep an explicit null: a successful query can return data = null.
  const rows = opts.rows === undefined ? [ROW_1] : opts.rows;
  const limit = vi.fn().mockResolvedValue({ data: rows, error: opts.queryError ?? null });
  const order = vi.fn().mockReturnValue({ limit });
  const neqStatus = vi.fn().mockReturnValue({ order });
  const not = vi.fn().mockReturnValue({ neq: neqStatus });
  const eqDone = vi.fn().mockReturnValue({ not });
  const eqInitial = vi.fn().mockReturnValue({ eq: eqDone });
  const eqActive = vi.fn().mockReturnValue({ eq: eqInitial });
  const select = vi.fn().mockReturnValue({ eq: eqActive });

  const casSelect = vi.fn().mockResolvedValue({
    data: (opts.casRowCount ?? 1) === 0 ? [] : [{ id: 'x' }],
    error: null,
  });
  const casEq3 = vi.fn().mockReturnValue({ select: casSelect });
  const casEq2 = vi.fn().mockReturnValue({ eq: casEq3 });
  const casEq1 = vi.fn().mockReturnValue({ eq: casEq2 });
  const update = vi.fn().mockReturnValue({ eq: casEq1 });

  const from = vi.fn().mockReturnValue({ select, update });
  return {
    client: { from },
    m: { from, select, eqActive, eqInitial, eqDone, not, neqStatus, order, limit, update, casEq1, casEq2, casEq3, casSelect },
  };
}

function makeDeps(opts: {
  client?: ReturnType<typeof makeClient>;
  batch?: ReturnType<typeof vi.fn>;
  decrypt?: ReturnType<typeof vi.fn>;
  now?: () => number;
} = {}) {
  const client = opts.client ?? makeClient();
  const batch =
    opts.batch ??
    vi.fn().mockImplementation(async (_d, _c, o: { syncCursor: number }) => ({
      syncCursor: o.syncCursor + 5,
      initialSyncDone: false,
      daysProcessed: 5,
      status: 'ok',
    }));
  const decrypt = opts.decrypt ?? vi.fn().mockResolvedValue('secret');
  const deps: OwnerBackfillDeps = {
    serviceClient: client.client as unknown as OwnerBackfillDeps['serviceClient'],
    now: opts.now ?? (() => 1_000_000),
    decrypt,
    processBackfillBatch: batch as unknown as OwnerBackfillDeps['processBackfillBatch'],
    batchDeps: {} as OwnerBackfillDeps['batchDeps'],
  };
  return { deps, client, batch, decrypt };
}

describe('runOwnerBackfill', () => {
  beforeEach(() => vi.clearAllMocks());

  it('reads only active, initial-sync-done rows with NOT owner_backfill_done', async () => {
    const { deps, client } = makeDeps();
    await runOwnerBackfill(deps, { remainingMs: 30_000 });

    expect(client.m.from).toHaveBeenCalledWith('focus_connections');
    const cols = client.m.select.mock.calls[0][0] as string;
    expect(cols).toContain('owner_backfill_cursor');
    expect(client.m.eqActive).toHaveBeenCalledWith('is_active', true);
    expect(client.m.eqInitial).toHaveBeenCalledWith('initial_sync_done', true);
    expect(client.m.eqDone).toHaveBeenCalledWith('owner_backfill_done', false);
    expect(client.m.not).toHaveBeenCalledWith('api_key', 'is', null);
    // A connection in error keeps an old last_sync_time and makes no progress.
    // Without this skip, two such rows hold both slots on every tick.
    expect(client.m.neqStatus).toHaveBeenCalledWith('connection_status', 'error');
    expect(client.m.order).toHaveBeenCalledWith('last_sync_time', {
      ascending: true,
      nullsFirst: true,
    });
    expect(client.m.limit).toHaveBeenCalledWith(2);
    expect(OWNER_BACKFILL_LIMIT).toBe(2);
  });

  it('runs the batch from owner_backfill_cursor and writes only the owner columns with a CAS', async () => {
    const { deps, client, batch } = makeDeps();
    const res = await runOwnerBackfill(deps, { remainingMs: 30_000 });

    expect(batch).toHaveBeenCalledTimes(1);
    const opts = batch.mock.calls[0][2];
    expect(opts.syncCursor).toBe(10);
    expect(opts.budgetMs).toBeLessThanOrEqual(30_000);
    expect(opts.timezone).toBe('America/Chicago');

    expect(client.m.update).toHaveBeenCalledTimes(1);
    const payload = client.m.update.mock.calls[0][0];
    expect(payload).toEqual({ owner_backfill_cursor: 15, owner_backfill_done: false });
    expect(client.m.casEq1).toHaveBeenCalledWith('id', 'conn-1');
    expect(client.m.casEq2).toHaveBeenCalledWith('restaurant_id', ROW_1.restaurant_id);
    expect(client.m.casEq3).toHaveBeenCalledWith('owner_backfill_cursor', 10);
    expect(res.processed).toBe(1);
  });

  it('does not set done when the cursor reaches the end; the next step re-reads cursor 0', async () => {
    const batch = vi.fn().mockResolvedValue({
      syncCursor: TARGET_DAYS,
      initialSyncDone: true,
      daysProcessed: 5,
      status: 'ok',
    });
    const { deps, client } = makeDeps({
      client: makeClient({ rows: [{ ...ROW_1, owner_backfill_cursor: TARGET_DAYS - 5 }] }),
      batch,
    });
    await runOwnerBackfill(deps, { remainingMs: 30_000 });

    expect(client.m.update.mock.calls[0][0]).toEqual({
      owner_backfill_cursor: TARGET_DAYS,
      owner_backfill_done: false,
    });
  });

  it('final pass: at cursor 90 it re-reads cursor 0 (yesterday) and then sets done', async () => {
    const batch = vi.fn().mockResolvedValue({
      syncCursor: 1,
      initialSyncDone: true,
      daysProcessed: 1,
      status: 'ok',
    });
    const { deps, client } = makeDeps({
      client: makeClient({ rows: [{ ...ROW_1, owner_backfill_cursor: TARGET_DAYS }] }),
      batch,
    });
    await runOwnerBackfill(deps, { remainingMs: 30_000 });

    const opts = batch.mock.calls[0][2];
    expect(opts.syncCursor).toBe(0);
    expect(opts.maxDays).toBe(1);
    expect(opts.targetDays).toBe(1);
    expect(client.m.update.mock.calls[0][0]).toEqual({
      owner_backfill_cursor: TARGET_DAYS + 1,
      owner_backfill_done: true,
    });
    expect(client.m.casEq3).toHaveBeenCalledWith('owner_backfill_cursor', TARGET_DAYS);
  });

  it('final pass that fails does not set done', async () => {
    const batch = vi.fn().mockResolvedValue({
      syncCursor: 0,
      initialSyncDone: false,
      daysProcessed: 0,
      status: 'error',
      lastError: 'boom',
    });
    const { deps, client } = makeDeps({
      client: makeClient({ rows: [{ ...ROW_1, owner_backfill_cursor: TARGET_DAYS }] }),
      batch,
    });
    const res = await runOwnerBackfill(deps, { remainingMs: 30_000 });
    expect(client.m.update).not.toHaveBeenCalled();
    expect(res.errors).toHaveLength(1);
  });

  it('a lost CAS writes nothing more and does not count the row', async () => {
    const { deps, client } = makeDeps({ client: makeClient({ casRowCount: 0 }) });
    const res = await runOwnerBackfill(deps, { remainingMs: 30_000 });
    expect(client.m.update).toHaveBeenCalledTimes(1);
    expect(res.processed).toBe(0);
  });

  it('an error on the first day does not move the cursor and writes no connection_status', async () => {
    const batch = vi.fn().mockResolvedValue({
      syncCursor: 10,
      initialSyncDone: false,
      daysProcessed: 0,
      status: 'error',
      lastError: 'Focus down',
    });
    const { deps, client } = makeDeps({ batch });
    const res = await runOwnerBackfill(deps, { remainingMs: 30_000 });
    expect(client.m.update).not.toHaveBeenCalled();
    expect(res.errors[0]).toContain('Focus down');
  });

  it('a thrown error (decrypt) writes nothing and continues to the next row', async () => {
    const decrypt = vi
      .fn()
      .mockRejectedValueOnce(new Error('bad key'))
      .mockResolvedValueOnce('secret');
    const { deps, client, batch } = makeDeps({
      client: makeClient({ rows: [ROW_1, ROW_2] }),
      decrypt,
    });
    const res = await runOwnerBackfill(deps, { remainingMs: 60_000 });
    expect(batch).toHaveBeenCalledTimes(1);
    expect(client.m.update).toHaveBeenCalledTimes(1);
    for (const call of client.m.update.mock.calls) {
      expect(Object.keys(call[0]).sort()).toEqual(['owner_backfill_cursor', 'owner_backfill_done']);
    }
    expect(res.errors[0]).toContain('bad key');
    expect(res.processed).toBe(1);
  });

  it('does not run when no time is left', async () => {
    const { deps, client, batch } = makeDeps();
    const res = await runOwnerBackfill(deps, { remainingMs: OWNER_BACKFILL_MIN_MS - 1 });
    expect(client.m.from).not.toHaveBeenCalled();
    expect(batch).not.toHaveBeenCalled();
    expect(res).toEqual({ processed: 0, errors: [] });
  });

  it.each([0, -1])('does not run when the budget is %i ms', async (remainingMs) => {
    const { deps, client, batch } = makeDeps();
    const res = await runOwnerBackfill(deps, { remainingMs });
    expect(client.m.from).not.toHaveBeenCalled();
    expect(batch).not.toHaveBeenCalled();
    expect(res).toEqual({ processed: 0, errors: [] });
  });

  it.each([
    ['an empty list', []],
    ['null', null],
  ])('processes no row when the query returns %s', async (_label, rows) => {
    const { deps, client, batch } = makeDeps({ client: makeClient({ rows }) });
    const res = await runOwnerBackfill(deps, { remainingMs: 60_000 });
    expect(batch).not.toHaveBeenCalled();
    expect(client.m.update).not.toHaveBeenCalled();
    expect(res).toEqual({ processed: 0, errors: [] });
  });

  it('stops before the next row when the time runs out', async () => {
    let t = 0;
    const now = () => t;
    const batch = vi.fn().mockImplementation(async (_d, _c, o: { syncCursor: number }) => {
      t += 25_000;
      return { syncCursor: o.syncCursor + 1, initialSyncDone: false, daysProcessed: 1, status: 'ok' };
    });
    const { deps } = makeDeps({ client: makeClient({ rows: [ROW_1, ROW_2] }), batch, now });
    await runOwnerBackfill(deps, { remainingMs: 30_000 });
    expect(batch).toHaveBeenCalledTimes(1);
  });

  it('a query error returns an error and writes nothing', async () => {
    const { deps, client } = makeDeps({
      client: makeClient({ queryError: { message: 'db down' } }),
    });
    const res = await runOwnerBackfill(deps, { remainingMs: 30_000 });
    expect(client.m.update).not.toHaveBeenCalled();
    expect(res.errors[0]).toContain('db down');
  });
});
