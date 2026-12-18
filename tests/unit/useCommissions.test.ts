import React, { ReactNode } from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, waitFor, act } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const mockSupabase = vi.hoisted(() => ({
  from: vi.fn(),
  rpc: vi.fn(),
}));

vi.mock('@/integrations/supabase/client', () => ({
  supabase: mockSupabase,
}));

import {
  commissionKeys,
  useCommissionRules,
  usePosLogins,
  useCommissionLines,
  useCommissionPreview,
  useCommissionItemCandidates,
  useSaveCommissionRules,
  useSavePosLink,
  useRestaurantHasCommissions,
  PREVIEW_RULES_MAX,
  retryCommissionQuery,
} from '@/hooks/useCommissions';
import { CommissionSaveConflictError } from '@/lib/commissions/versionGuard';

const RID = 'rest-1';

function createClient() {
  return new QueryClient({
    // The commission reads set their own retry rule, so retries run at once here.
    defaultOptions: { queries: { retry: false, retryDelay: 0 }, mutations: { retry: false } },
  });
}

function wrapperFor(client: QueryClient) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return React.createElement(QueryClientProvider, { client }, children);
  };
}

/**
 * A `commission_rules` read stub. Each call of `range` returns the next page.
 * One `data` value gives one page.
 */
function rulesStub(data: unknown, error: unknown = null, pages?: unknown[][]) {
  const queue = pages ? [...pages] : [data as unknown[]];
  const range = vi.fn(async () => ({ data: error ? null : (queue.shift() ?? []), error }));
  const order3 = vi.fn(() => ({ range }));
  const order2 = vi.fn(() => ({ order: order3 }));
  const order1 = vi.fn(() => ({ order: order2 }));
  const eq = vi.fn(() => ({ order: order1 }));
  const select = vi.fn(() => ({ eq }));
  return { stub: { select }, select, eq, order3, range };
}

/**
 * A write stub for the guarded saves. `upsert` and `update` start the chain,
 * `eq` and `is` add filters, and `select` returns the rows that the write
 * changed: `inserted` after an upsert, `updated` after an update.
 */
function writeStub(opts: { inserted?: unknown[]; updated?: unknown[]; error?: unknown }) {
  let mode: 'insert' | 'update' = 'insert';
  const chain = {
    upsert: vi.fn((..._args: unknown[]) => {
      mode = 'insert';
      return chain;
    }),
    update: vi.fn((..._args: unknown[]) => {
      mode = 'update';
      return chain;
    }),
    eq: vi.fn((..._args: unknown[]) => chain),
    is: vi.fn((..._args: unknown[]) => chain),
    select: vi.fn(async (..._args: unknown[]) => {
      if (opts.error) return { data: null, error: opts.error };
      return { data: (mode === 'insert' ? opts.inserted : opts.updated) ?? [], error: null };
    }),
  };
  return chain;
}

describe('retryCommissionQuery', () => {
  it('does not retry a bad argument, a missing capability or a timeout', () => {
    expect(retryCommissionQuery(0, { code: '22023' })).toBe(false);
    expect(retryCommissionQuery(0, { code: '42501' })).toBe(false);
    expect(retryCommissionQuery(0, { code: '57014' })).toBe(false);
  });

  it('retries other errors up to 3 times, as the app default', () => {
    expect(retryCommissionQuery(0, new Error('Failed to fetch'))).toBe(true);
    expect(retryCommissionQuery(2, { code: '08006' })).toBe(true);
    expect(retryCommissionQuery(3, { code: '08006' })).toBe(false);
    expect(retryCommissionQuery(0, null)).toBe(true);
  });
});

describe('commissionKeys', () => {
  it('puts every key under the commissions root for the restaurant', () => {
    expect(commissionKeys.all(RID)).toEqual(['commissions', RID]);
    expect(commissionKeys.rules(RID)).toEqual(['commissions', RID, 'rules']);
    expect(commissionKeys.logins(RID, '2026-11-14', ['A'])).toEqual([
      'commissions', RID, 'logins', '2026-11-14', ['A'],
    ]);
    expect(commissionKeys.logins(RID, '2026-11-14')).toEqual([
      'commissions', RID, 'logins', '2026-11-14', null,
    ]);
    expect(commissionKeys.lines(RID, '2026-12-01', '2026-12-07')).toEqual([
      'commissions', RID, 'lines', '2026-12-01', '2026-12-07',
    ]);
    expect(commissionKeys.candidates(RID, '2026-11-14', 'rnd')).toEqual([
      'commissions', RID, 'candidates', '2026-11-14', 'rnd',
    ]);
    expect(commissionKeys.enabled(RID)).toEqual(['commissions', RID, 'enabled']);
  });

  it('uses a stable JSON of the rules in the preview key', () => {
    const a = commissionKeys.preview(RID, '2026-11-30', '2026-12-06', [
      { item_name: 'X', rate_type: 'flat', rate: 3 },
    ]);
    const b = commissionKeys.preview(RID, '2026-11-30', '2026-12-06', [
      { rate: 3, rate_type: 'flat', item_name: 'X' },
    ]);
    expect(a.slice(0, 5)).toEqual(['commissions', RID, 'preview', '2026-11-30', '2026-12-06']);
    expect(a).toEqual(b);
  });
});

describe('useCommissionRules', () => {
  beforeEach(() => {
    mockSupabase.from.mockReset();
    mockSupabase.rpc.mockReset();
  });

  it('does not fetch without a restaurant', async () => {
    const client = createClient();
    const { result } = renderHook(() => useCommissionRules(undefined), {
      wrapper: wrapperFor(client),
    });
    await waitFor(() => expect(result.current.isFetching).toBe(false));
    expect(mockSupabase.from).not.toHaveBeenCalled();
  });

  it('reads commission_rules for the restaurant', async () => {
    const rows = [{ id: 'r1', item_name: 'Sm Rnd Custom', rate_type: 'flat', rate: 3, effective_from: '2026-12-07' }];
    const { stub, eq } = rulesStub(rows);
    mockSupabase.from.mockReturnValue(stub);
    const client = createClient();
    const { result } = renderHook(() => useCommissionRules(RID), {
      wrapper: wrapperFor(client),
    });
    await waitFor(() => expect(result.current.data).toEqual(rows));
    expect(mockSupabase.from).toHaveBeenCalledWith('commission_rules');
    expect(eq).toHaveBeenCalledWith('restaurant_id', RID);
    expect(client.getQueryState(['commissions', RID, 'rules'])).toBeDefined();
  });

  it('reads every page of the rule history (more than 1,000 rows)', async () => {
    const row = (i: number) => ({
      id: `r${i}`,
      item_name: `Item ${String(i).padStart(4, '0')}`,
      item_key: null,
      rate_type: 'flat',
      rate: 1,
      effective_from: '2026-12-07',
    });
    const page1 = Array.from({ length: 1000 }, (_, i) => row(i));
    const page2 = [row(1000), row(1001)];
    const { stub, order3, range } = rulesStub(null, null, [page1, page2]);
    mockSupabase.from.mockReturnValue(stub);
    const client = createClient();
    const { result } = renderHook(() => useCommissionRules(RID), {
      wrapper: wrapperFor(client),
    });
    await waitFor(() => expect(result.current.data).toHaveLength(1002));
    expect(result.current.data?.[1001].id).toBe('r1001');
    expect(order3).toHaveBeenCalledWith('id', { ascending: true });
    expect(range).toHaveBeenNthCalledWith(1, 0, 999);
    expect(range).toHaveBeenNthCalledWith(2, 1000, 1999);
  });

  it('throws when the rule history hits the page cap', async () => {
    const full = Array.from({ length: 1000 }, (_, i) => ({ id: `r${i}` }));
    const { stub } = rulesStub(null, null, Array.from({ length: 20 }, () => full));
    mockSupabase.from.mockReturnValue(stub);
    const client = createClient();
    const { result } = renderHook(() => useCommissionRules(RID), {
      wrapper: wrapperFor(client),
    });
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect((result.current.error as { code?: string }).code).toBe('RULES_PAGE_CAP');
  });

  it('throws the read error', async () => {
    const { stub } = rulesStub(null, { message: 'boom' });
    mockSupabase.from.mockReturnValue(stub);
    const client = createClient();
    const { result } = renderHook(() => useCommissionRules(RID), {
      wrapper: wrapperFor(client),
    });
    await waitFor(() => expect(result.current.isError).toBe(true));
  });
});

const LINE = {
  business_date: '2026-12-01',
  pos_system: 'focus' as const,
  pos_employee_id: '17',
  pos_employee_name: 'ANA',
  employee_id: 'e1',
  status: 'paid' as const,
  item_name: 'Sm Rnd Custom',
  quantity: 1,
  net_sales: 10,
  commission_cents: 100,
};

function linesResult(lines: (typeof LINE)[] = [], paidCents = 0) {
  return {
    enabled: true,
    focus_connected: true,
    focus_item_feed: true,
    lines,
    totals: { paid_cents: paidCents, unmatched_cents: 0, excluded_cents: 0, unknown_login_cents: 0 },
  };
}

describe('RPC read hooks', () => {
  beforeEach(() => {
    mockSupabase.from.mockReset();
    mockSupabase.rpc.mockReset();
    mockSupabase.rpc.mockResolvedValue({ data: { ok: true }, error: null });
  });

  it('usePosLogins calls list_pos_logins with the item names', async () => {
    const client = createClient();
    const { result } = renderHook(() => usePosLogins(RID, '2026-11-14', ['Sm Rnd Custom']), {
      wrapper: wrapperFor(client),
    });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(mockSupabase.rpc).toHaveBeenCalledWith('list_pos_logins', {
      p_restaurant_id: RID,
      p_since: '2026-11-14',
      p_item_names: ['Sm Rnd Custom'],
    });
  });

  it('usePosLogins sends p_today when the page gives the restaurant date', async () => {
    const client = createClient();
    const { result } = renderHook(() => usePosLogins(RID, '2026-11-14', undefined, '2026-12-15'), {
      wrapper: wrapperFor(client),
    });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(mockSupabase.rpc).toHaveBeenCalledWith('list_pos_logins', {
      p_restaurant_id: RID,
      p_since: '2026-11-14',
      p_today: '2026-12-15',
    });
  });

  it('usePosLogins omits p_item_names when none are given', async () => {
    const client = createClient();
    const { result } = renderHook(() => usePosLogins(RID, '2026-11-14'), {
      wrapper: wrapperFor(client),
    });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(mockSupabase.rpc).toHaveBeenCalledWith('list_pos_logins', {
      p_restaurant_id: RID,
      p_since: '2026-11-14',
    });
  });

  it('useCommissionLines calls get_commission_lines without preview rules', async () => {
    mockSupabase.rpc.mockResolvedValue({ data: linesResult(), error: null });
    const client = createClient();
    const { result } = renderHook(() => useCommissionLines(RID, '2026-12-01', '2026-12-07'), {
      wrapper: wrapperFor(client),
    });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(mockSupabase.rpc).toHaveBeenCalledWith('get_commission_lines', {
      p_restaurant_id: RID,
      p_start: '2026-12-01',
      p_end: '2026-12-07',
    });
  });

  it('calls rpc with the supabase client as this (the real client reads this.rest)', async () => {
    const thisValues: unknown[] = [];
    mockSupabase.rpc.mockImplementation(function (this: unknown) {
      thisValues.push(this);
      return Promise.resolve({ data: linesResult(), error: null });
    });
    const client = createClient();
    const { result } = renderHook(() => useCommissionLines(RID, '2026-12-01', '2026-12-07'), {
      wrapper: wrapperFor(client),
    });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(thisValues).toEqual([mockSupabase]);
  });

  it('useCommissionLines splits a range of more than 93 days and merges the windows (F28)', async () => {
    mockSupabase.rpc.mockImplementation((_fn: string, args: { p_start: string }) =>
      Promise.resolve({
        data: linesResult([{ ...LINE, business_date: args.p_start }], 100),
        error: null,
      }),
    );
    const client = createClient();
    const { result } = renderHook(() => useCommissionLines(RID, '2026-01-01', '2026-04-30'), {
      wrapper: wrapperFor(client),
    });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    const starts = mockSupabase.rpc.mock.calls.map((call) => (call[1] as { p_start: string }).p_start);
    expect(starts).toEqual(['2026-01-01', '2026-04-04']);
    expect(result.current.data?.lines.map((line) => line.business_date)).toEqual(['2026-01-01', '2026-04-04']);
    expect(result.current.data?.totals.paid_cents).toBe(200);
    expect(result.current.data?.enabled).toBe(true);
  });

  it('useCommissionPreview sends the rules as p_preview_rules', async () => {
    mockSupabase.rpc.mockResolvedValue({ data: linesResult(), error: null });
    const client = createClient();
    const rules = [{ item_name: 'X', rate_type: 'flat' as const, rate: 3 }];
    const { result } = renderHook(
      () => useCommissionPreview(RID, '2026-11-30', '2026-12-06', rules),
      { wrapper: wrapperFor(client) },
    );
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(mockSupabase.rpc).toHaveBeenCalledWith('get_commission_lines', {
      p_restaurant_id: RID,
      p_start: '2026-11-30',
      p_end: '2026-12-06',
      p_preview_rules: rules,
    });
  });

  it('useCommissionPreview sends more than PREVIEW_RULES_MAX rules in groups and merges them', async () => {
    mockSupabase.rpc.mockResolvedValue({ data: linesResult([LINE], 100), error: null });
    const client = createClient();
    const rules = Array.from({ length: PREVIEW_RULES_MAX + 1 }, (_, i) => ({
      item_name: `Item ${i}`,
      rate_type: 'flat' as const,
      rate: 1,
    }));
    const { result } = renderHook(
      () => useCommissionPreview(RID, '2026-11-30', '2026-12-06', rules),
      { wrapper: wrapperFor(client) },
    );
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    const sent = mockSupabase.rpc.mock.calls.map(
      (call) => (call[1] as { p_preview_rules: unknown[] }).p_preview_rules.length,
    );
    expect(sent).toEqual([PREVIEW_RULES_MAX, 1]);
    expect(result.current.data?.lines).toHaveLength(2);
    expect(result.current.data?.totals.paid_cents).toBe(200);
  });

  it('useCommissionPreview does not run with no rules', async () => {
    const client = createClient();
    const { result } = renderHook(
      () => useCommissionPreview(RID, '2026-11-30', '2026-12-06', []),
      { wrapper: wrapperFor(client) },
    );
    await waitFor(() => expect(result.current.isFetching).toBe(false));
    expect(mockSupabase.rpc).not.toHaveBeenCalled();
  });

  it('useCommissionItemCandidates does not run without edit rights', async () => {
    const client = createClient();
    const { result } = renderHook(
      () => useCommissionItemCandidates(RID, '2026-11-14', '', false),
      { wrapper: wrapperFor(client) },
    );
    await waitFor(() => expect(result.current.isFetching).toBe(false));
    expect(mockSupabase.rpc).not.toHaveBeenCalled();
  });

  it('useCommissionItemCandidates omits the search for an empty string (NULL in SQL)', async () => {
    const client = createClient();
    const { result } = renderHook(
      () => useCommissionItemCandidates(RID, '2026-11-14', '  ', true),
      { wrapper: wrapperFor(client) },
    );
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(mockSupabase.rpc).toHaveBeenCalledWith('list_commission_item_candidates', {
      p_restaurant_id: RID,
      p_since: '2026-11-14',
    });
  });

  it('useCommissionItemCandidates sends the trimmed search', async () => {
    const client = createClient();
    const { result } = renderHook(
      () => useCommissionItemCandidates(RID, '2026-11-14', ' rnd ', true),
      { wrapper: wrapperFor(client) },
    );
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(mockSupabase.rpc).toHaveBeenCalledWith('list_commission_item_candidates', {
      p_restaurant_id: RID,
      p_since: '2026-11-14',
      p_search: 'rnd',
    });
  });

  it('useRestaurantHasCommissions calls restaurant_has_commissions', async () => {
    mockSupabase.rpc.mockResolvedValue({ data: true, error: null });
    const client = createClient();
    const { result } = renderHook(() => useRestaurantHasCommissions(RID), {
      wrapper: wrapperFor(client),
    });
    await waitFor(() => expect(result.current.data).toBe(true));
    expect(mockSupabase.rpc).toHaveBeenCalledWith('restaurant_has_commissions', {
      p_restaurant_id: RID,
    });
  });

  it('throws the RPC error', async () => {
    mockSupabase.rpc.mockResolvedValue({ data: null, error: { code: '42501', message: 'no' } });
    const client = createClient();
    const { result } = renderHook(() => useCommissionLines(RID, '2026-12-01', '2026-12-07'), {
      wrapper: wrapperFor(client),
    });
    await waitFor(() => expect(result.current.isError).toBe(true));
  });
});

describe('save hooks', () => {
  beforeEach(() => {
    mockSupabase.from.mockReset();
    mockSupabase.rpc.mockReset();
  });

  it('useSaveCommissionRules inserts new versions with ON CONFLICT DO NOTHING and invalidates both prefixes', async () => {
    const chain = writeStub({ inserted: [
      { item_name: 'Sm Rnd Custom', effective_from: '2026-12-07' },
      { item_name: 'Lg Rnd Custom', effective_from: '2026-12-07' },
    ] });
    mockSupabase.from.mockReturnValue(chain);
    const client = createClient();
    const spy = vi.spyOn(client, 'invalidateQueries');
    const { result } = renderHook(() => useSaveCommissionRules(RID), {
      wrapper: wrapperFor(client),
    });
    await act(async () => {
      await result.current.mutateAsync({
        rules: [
          { item_name: 'Sm Rnd Custom', rate_type: 'flat', rate: 3, effective_from: '2026-12-07' },
          { item_name: 'Lg Rnd Custom', rate_type: 'percent', rate: 5, effective_from: '2026-12-07' },
        ],
        known: [],
      });
    });
    expect(mockSupabase.from).toHaveBeenCalledWith('commission_rules');
    expect(chain.upsert).toHaveBeenCalledTimes(1);
    expect(chain.upsert).toHaveBeenCalledWith(
      [
        { restaurant_id: RID, item_name: 'Sm Rnd Custom', rate_type: 'flat', rate: 3, effective_from: '2026-12-07' },
        { restaurant_id: RID, item_name: 'Lg Rnd Custom', rate_type: 'percent', rate: 5, effective_from: '2026-12-07' },
      ],
      { onConflict: 'restaurant_id,item_key,effective_from', ignoreDuplicates: true },
    );
    expect(chain.select).toHaveBeenCalledWith('item_name, effective_from');
    expect(chain.update).not.toHaveBeenCalled();
    expect(spy).toHaveBeenCalledWith({ queryKey: ['commissions', RID] });
    expect(spy).toHaveBeenCalledWith({ queryKey: ['payroll', RID] });
  });

  it('useSaveCommissionRules reports a conflict when another manager saved the same date first', async () => {
    const chain = writeStub({ inserted: [{ item_name: 'Sm Rnd Custom', effective_from: '2026-12-07' }] });
    mockSupabase.from.mockReturnValue(chain);
    const client = createClient();
    const spy = vi.spyOn(client, 'invalidateQueries');
    const { result } = renderHook(() => useSaveCommissionRules(RID), {
      wrapper: wrapperFor(client),
    });
    let caught: unknown;
    await act(async () => {
      try {
        await result.current.mutateAsync({
          rules: [
            { item_name: 'Sm Rnd Custom', rate_type: 'flat', rate: 3, effective_from: '2026-12-07' },
            { item_name: 'Lg Rnd Custom', rate_type: 'flat', rate: 4, effective_from: '2026-12-07' },
          ],
          known: [],
        });
      } catch (error) {
        caught = error;
      }
    });
    expect(caught).toBeInstanceOf(CommissionSaveConflictError);
    expect((caught as CommissionSaveConflictError).keys).toEqual(['Lg Rnd Custom']);
    // The page reads the latest versions, so the manager sees the other change.
    expect(spy).toHaveBeenCalledWith({ queryKey: ['commissions', RID] });
  });

  it('useSaveCommissionRules replaces a seen version only when it still has the seen rate', async () => {
    const chain = writeStub({ updated: [{ id: 'r-1' }] });
    mockSupabase.from.mockReturnValue(chain);
    const client = createClient();
    const { result } = renderHook(() => useSaveCommissionRules(RID), {
      wrapper: wrapperFor(client),
    });
    await act(async () => {
      await result.current.mutateAsync({
        rules: [{ item_name: 'Sm Rnd Custom', rate_type: 'flat', rate: 4, effective_from: '2026-12-07' }],
        known: [
          { id: 'r-1', item_name: 'Sm Rnd Custom', item_key: 'sm rnd custom', rate_type: 'flat', rate: 3, effective_from: '2026-12-07' },
        ],
      });
    });
    expect(chain.upsert).not.toHaveBeenCalled();
    expect(chain.update).toHaveBeenCalledWith({ rate_type: 'flat', rate: 4 });
    expect(chain.eq.mock.calls).toEqual([
      ['restaurant_id', RID],
      ['id', 'r-1'],
      ['rate_type', 'flat'],
      ['rate', 3],
    ]);
    expect(chain.select).toHaveBeenCalledWith('id');
  });

  it('useSaveCommissionRules reports a conflict when the seen version changed', async () => {
    const chain = writeStub({ updated: [] });
    mockSupabase.from.mockReturnValue(chain);
    const client = createClient();
    const { result } = renderHook(() => useSaveCommissionRules(RID), {
      wrapper: wrapperFor(client),
    });
    await act(async () => {
      await expect(
        result.current.mutateAsync({
          rules: [{ item_name: 'Sm Rnd Custom', rate_type: 'flat', rate: 4, effective_from: '2026-12-07' }],
          known: [
            { id: 'r-1', item_name: 'Sm Rnd Custom', item_key: 'sm rnd custom', rate_type: 'flat', rate: 3, effective_from: '2026-12-07' },
          ],
        }),
      ).rejects.toBeInstanceOf(CommissionSaveConflictError);
    });
  });

  it('useSaveCommissionRules throws the write error and does not invalidate', async () => {
    const chain = writeStub({ error: { message: 'denied' } });
    mockSupabase.from.mockReturnValue(chain);
    const client = createClient();
    const spy = vi.spyOn(client, 'invalidateQueries');
    const { result } = renderHook(() => useSaveCommissionRules(RID), {
      wrapper: wrapperFor(client),
    });
    let caught: unknown;
    await act(async () => {
      try {
        await result.current.mutateAsync({
          rules: [{ item_name: 'X', rate_type: 'flat', rate: 3, effective_from: '2026-12-07' }],
          known: [],
        });
      } catch (error) {
        caught = error;
      }
    });
    expect(caught).toEqual({ message: 'denied' });
    expect(spy).not.toHaveBeenCalled();
  });

  it('useSavePosLink inserts a first focus link version and invalidates both prefixes', async () => {
    const chain = writeStub({ inserted: [{ pos_system: 'focus', pos_employee_id: '17' }] });
    mockSupabase.from.mockReturnValue(chain);
    const client = createClient();
    const spy = vi.spyOn(client, 'invalidateQueries');
    const { result } = renderHook(() => useSavePosLink(RID), {
      wrapper: wrapperFor(client),
    });
    await act(async () => {
      await result.current.mutateAsync({
        links: [
          {
            pos_system: 'focus' as const,
            pos_employee_id: '17',
            pos_employee_name: 'ANA',
            employee_id: 'emp-1',
            earns_commission: true,
            effective_from: '-infinity',
          },
        ],
        known: [],
      });
    });
    expect(mockSupabase.from).toHaveBeenCalledWith('pos_employee_links');
    expect(chain.upsert).toHaveBeenCalledWith(
      [
        {
          restaurant_id: RID,
          pos_system: 'focus',
          pos_employee_id: '17',
          pos_employee_name: 'ANA',
          employee_id: 'emp-1',
          earns_commission: true,
          effective_from: '-infinity',
        },
      ],
      { onConflict: 'restaurant_id,pos_system,pos_employee_id,effective_from', ignoreDuplicates: true },
    );
    expect(chain.select).toHaveBeenCalledWith('pos_system, pos_employee_id');
    expect(spy).toHaveBeenCalledWith({ queryKey: ['commissions', RID] });
    expect(spy).toHaveBeenCalledWith({ queryKey: ['payroll', RID] });
  });

  it('useSavePosLink names the POS login when another manager matched it first', async () => {
    const chain = writeStub({ inserted: [] });
    mockSupabase.from.mockReturnValue(chain);
    const client = createClient();
    const { result } = renderHook(() => useSavePosLink(RID), {
      wrapper: wrapperFor(client),
    });
    let caught: unknown;
    await act(async () => {
      try {
        await result.current.mutateAsync({
          links: [
            { pos_system: 'focus' as const, pos_employee_id: '17', pos_employee_name: 'ANA', employee_id: 'emp-2', earns_commission: true, effective_from: '-infinity' },
          ],
          known: [],
        });
      } catch (error) {
        caught = error;
      }
    });
    expect(caught).toBeInstanceOf(CommissionSaveConflictError);
    expect((caught as CommissionSaveConflictError).keys).toEqual(['focus:17']);
    expect((caught as Error).message).toContain('ANA');
  });

  it('useSavePosLink replaces the seen version only when it still has the seen match', async () => {
    const chain = writeStub({ updated: [{ pos_system: 'focus', pos_employee_id: '17' }] });
    mockSupabase.from.mockReturnValue(chain);
    const client = createClient();
    const { result } = renderHook(() => useSavePosLink(RID), {
      wrapper: wrapperFor(client),
    });
    await act(async () => {
      await result.current.mutateAsync({
        links: [
          { pos_system: 'focus' as const, pos_employee_id: '17', pos_employee_name: 'ANA', employee_id: 'emp-2', earns_commission: true, effective_from: '-infinity' },
        ],
        known: [
          {
            pos_system: 'focus' as const,
            pos_employee_id: '17',
            pos_employee_name: 'ANA',
            line_count: 3,
            last_sale_date: '2026-12-10',
            employee_id: null,
            earns_commission: true,
            effective_from: '-infinity',
          },
        ],
      });
    });
    expect(chain.upsert).not.toHaveBeenCalled();
    expect(chain.update).toHaveBeenCalledWith({ pos_employee_name: 'ANA', employee_id: 'emp-2', earns_commission: true });
    expect(chain.eq.mock.calls).toEqual([
      ['restaurant_id', RID],
      ['pos_system', 'focus'],
      ['pos_employee_id', '17'],
      ['effective_from', '-infinity'],
      ['earns_commission', true],
    ]);
    expect(chain.is).toHaveBeenCalledWith('employee_id', null);
    expect(chain.select).toHaveBeenCalledWith('pos_employee_id');
  });

  it('useSavePosLink saves many links in one upsert and invalidates one time', async () => {
    const chain = writeStub({ inserted: ['1','2','3'].map((id) => ({ pos_system: 'focus', pos_employee_id: id })) });
    mockSupabase.from.mockReturnValue(chain);
    const client = createClient();
    const spy = vi.spyOn(client, 'invalidateQueries');
    const { result } = renderHook(() => useSavePosLink(RID), {
      wrapper: wrapperFor(client),
    });
    const link = (id: string) => ({
      pos_system: 'focus' as const,
      pos_employee_id: id,
      pos_employee_name: `N${id}`,
      employee_id: `emp-${id}`,
      earns_commission: true,
      effective_from: '-infinity',
    });
    await act(async () => {
      await result.current.mutateAsync({ links: [link('1'), link('2'), link('3')], known: [] });
    });
    expect(chain.upsert).toHaveBeenCalledTimes(1);
    expect((chain.upsert.mock.calls[0] as unknown[])[0]).toHaveLength(3);
    expect(spy).toHaveBeenCalledWith({ queryKey: ['commissions', RID] });
    expect(spy).toHaveBeenCalledWith({ queryKey: ['payroll', RID] });
    // One upsert refreshes the commission reads one time, not one time for each link.
    const commissionCalls = spy.mock.calls.filter(([filters]) => filters?.queryKey?.[0] === 'commissions');
    expect(commissionCalls).toHaveLength(1);
  });
});

describe('useSavePosLink with a Toast row', () => {
  it('sends pos_system toast and filters the update on it', async () => {
    const chain = writeStub({ updated: [{ pos_system: 'toast', pos_employee_id: 'g1' }] });
    mockSupabase.from.mockReturnValue(chain);
    const { result } = renderHook(() => useSavePosLink(RID), { wrapper: wrapperFor(createClient()) });
    const link = { pos_system: 'toast' as const, pos_employee_id: 'g1', pos_employee_name: 'T', employee_id: 'emp-2', earns_commission: true, effective_from: '-infinity' };
    await act(async () => {
      await result.current.mutateAsync({
        links: [link],
        known: [{ ...link, line_count: 1, last_sale_date: null, employee_id: null, earns_commission: true }],
      });
    });
    expect(chain.eq).toHaveBeenCalledWith('pos_system', 'toast');
    const chain2 = writeStub({ inserted: [{ pos_system: 'toast', pos_employee_id: 'g1' }] });
    mockSupabase.from.mockReturnValue(chain2);
    await act(async () => {
      await result.current.mutateAsync({ links: [link], known: [] });
    });
    expect((chain2.upsert.mock.calls[0] as unknown[][])[0][0]).toMatchObject({ pos_system: 'toast' });
  });
});
