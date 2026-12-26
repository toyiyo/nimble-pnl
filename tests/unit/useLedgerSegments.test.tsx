import type { ReactNode } from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import {
  fetchDefaultLayout, fetchFranchiseExport, segmentKind, useDeleteExportLayout, useExportLayouts, useLedgerSegments, useRetag, useRetagPreview,
  useSaveExportLayout, useSaveSegment, useSegmentAccounts, useSegmentCandidates, useSegmentRules, useSegmentStatement, useSetAccountSegment,
  useSetItemSegment, useSetRuleSegment, useSetSegmentKind, useSetTransactionSegment, useTransactionSegments, type SegmentCandidate,
} from '@/hooks/useLedgerSegments';
import { monthRanges } from '@/lib/accounting/monthRanges';

const db = vi.hoisted(() => ({
  rpc: vi.fn(), result: { data: [] as unknown, error: null as unknown }, calls: [] as [string, unknown[]][], toast: vi.fn(),
}));

vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: db.toast }) }));
vi.mock('@/integrations/supabase/client', () => {
  const builder: Record<string, unknown> = {};
  for (const name of ['insert', 'update', 'upsert', 'delete', 'match', 'eq', 'in', 'order', 'select']) {
    builder[name] = (...args: unknown[]) => { db.calls.push([name, args]); return builder; };
  }
  builder.then = (resolve: (value: unknown) => void) => resolve(db.result);
  return { supabase: { rpc: db.rpc, from: () => builder } };
});

function wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}
const batch = (changed: number, remaining: number) => ({ data: { to_change: 3, changed, remaining, closed: 1, blocked: 0 }, error: null });

describe('useLedgerSegments', () => {
  beforeEach(() => {
    db.rpc.mockReset();
    db.toast.mockReset();
    db.calls.length = 0;
    db.result = { data: [{ id: 'x' }], error: null };
  });

  it('cuts a period into calendar months', () => {
    expect(monthRanges('2027-12-15', '2028-02-10')).toEqual([
      { start: '2027-12-15', end: '2027-12-31' }, { start: '2028-01-01', end: '2028-01-31' }, { start: '2028-02-01', end: '2028-02-10' },
    ]);
    expect(monthRanges('2028-02-01', '2028-02-29')).toEqual([{ start: '2028-02-01', end: '2028-02-29' }]);
    expect(monthRanges('2028-03-01', '2028-02-01')).toEqual([]);
  });

  it('the retag calls each month again until nothing remains', async () => {
    db.rpc.mockResolvedValueOnce(batch(200, 5)).mockResolvedValueOnce(batch(5, 0)).mockResolvedValueOnce(batch(1, 0));
    const { result } = renderHook(() => useRetag('r1', '2026-03-01', '2026-04-30'), { wrapper });
    let changed: number | undefined;
    await act(async () => { changed = await result.current.mutateAsync(undefined); });
    expect(changed).toBe(206);
    expect(db.rpc.mock.calls.map(([, args]) => [args.p_start, args.p_confirm])).toEqual([
      ['2026-03-01', true], ['2026-03-01', true], ['2026-04-01', true],
    ]);
  });

  it('the preview adds the months and never confirms', async () => {
    db.rpc.mockResolvedValue(batch(0, 3));
    const { result } = renderHook(() => useRetagPreview('r1', '2026-03-01', '2026-04-30'), { wrapper });
    await waitFor(() => expect(result.current.data?.to_change).toBe(6));
    expect(result.current.data?.closed).toBe(2);
    expect(db.rpc.mock.calls.every(([, args]) => args.p_confirm === false)).toBe(true);
  });

  it('a change that reaches no row is an error', async () => {
    db.result = { data: [], error: null };
    const { result } = renderHook(() => useSetAccountSegment('r1'), { wrapper });
    act(() => result.current.mutate({ id: 'a1', default_segment_id: 's1' }));
    await waitFor(() => expect(result.current.error?.message).toBe('You cannot change this setting.'));
    expect(db.toast).toHaveBeenCalled();
  });

  it('a register item: undefined deletes the row, null stores Shared', async () => {
    const item: SegmentCandidate = { match_type: 'item', match_value: 'ramen', label: 'Ramen', pos_category: null, sale_count: 1, is_set: true, segment_id: null };
    const { result } = renderHook(() => useSetItemSegment('r1'), { wrapper });
    await act(async () => { await result.current.mutateAsync({ item, segmentId: undefined }); });
    expect(db.calls.map(([name]) => name)).toEqual(['delete', 'match']);
    db.calls.length = 0;
    await act(async () => { await result.current.mutateAsync({ item, segmentId: null }); });
    expect(db.calls[0]).toEqual(['upsert', [expect.objectContaining({ match_value: 'ramen', segment_id: null }), expect.anything()]]);
  });

  it('a closed month gives a clear message', async () => {
    db.rpc.mockResolvedValue({ data: null, error: { code: 'LG002', message: 'The date 2026-03-05 is in a closed fiscal period' } });
    const { result } = renderHook(() => useSetTransactionSegment('t1'), { wrapper });
    act(() => result.current.mutate({ accountId: null, segmentId: undefined }));
    await waitFor(() => expect(result.current.error?.message).toBe('This month is closed. Open the month first.'));
    expect(db.rpc.mock.calls[0][1]).toMatchObject({ p_transaction_id: 't1', p_clear: true });
  });

  const forRestaurant = ['eq', ['restaurant_id', 'r1']];

  it.each([
    ['segments', useLedgerSegments], ['accounts', useSegmentAccounts], ['rules', useSegmentRules], ['layouts', useExportLayouts],
  ] as const)('the %s read has the restaurant filter and shows its error', async (_name, useRead) => {
    const { result } = renderHook(() => useRead('r1'), { wrapper });
    await waitFor(() => expect(result.current.data).toEqual([{ id: 'x' }]));
    expect(db.calls).toContainEqual(forRestaurant);
    db.result = { data: null, error: new Error('no read') };
    const failed = renderHook(() => useRead('r1'), { wrapper });
    await waitFor(() => expect(failed.result.current.error?.message).toBe('no read'));
  });

  it('the register items and the transaction segments send their arguments', async () => {
    db.rpc.mockResolvedValue({ data: [], error: null });
    const items = renderHook(() => useSegmentCandidates('r1', 'ramen', 50), { wrapper });
    await waitFor(() => expect(items.result.current.isSuccess).toBe(true));
    expect(db.rpc).toHaveBeenLastCalledWith('get_segment_pos_candidates', { p_restaurant_id: 'r1', p_search: 'ramen', p_limit: 50 });
    const lines = renderHook(() => useTransactionSegments('r1', 't1', true), { wrapper });
    await waitFor(() => expect(lines.result.current.isSuccess).toBe(true));
    expect(db.rpc).toHaveBeenLastCalledWith('get_transaction_segments', { p_restaurant_id: 'r1', p_transaction_ids: ['t1'] });
  });

  it('a new segment gets the restaurant, and a change stays in the restaurant', async () => {
    const { result } = renderHook(() => useSaveSegment('r1'), { wrapper });
    await act(async () => { await result.current.mutateAsync({ name: 'Brand A', kind: 'brand', sort_order: 1 }); });
    expect(db.calls).toEqual([['insert', [{ name: 'Brand A', kind: 'brand', sort_order: 1, restaurant_id: 'r1' }]]]);
    db.calls.length = 0;
    await act(async () => { await result.current.mutateAsync({ id: 's1', is_active: false }); });
    expect(db.calls[0]).toEqual(['update', [{ is_active: false, updated_at: expect.any(String) }]]);
    expect(db.calls).toContainEqual(['eq', ['id', 's1']]);
    expect(db.calls).toContainEqual(forRestaurant);
  });

  it('the kind, a rule and a delete stay in the restaurant, and refuse when no row changes', async () => {
    const kind = renderHook(() => useSetSegmentKind('r1'), { wrapper }).result;
    const rule = renderHook(() => useSetRuleSegment('r1'), { wrapper }).result;
    const layout = renderHook(() => useDeleteExportLayout('r1'), { wrapper }).result;
    const writes = [
      () => kind.current.mutateAsync('location'),
      () => rule.current.mutateAsync({ id: 'c1', segmentId: null }),
      () => layout.current.mutateAsync('l1'),
    ];
    for (const write of writes) {
      db.calls.length = 0;
      db.result = { data: [{ id: 'x' }], error: null };
      await act(async () => { await write(); });
      expect(db.calls).toContainEqual(forRestaurant);
      db.result = { data: [], error: null };
      await act(async () => { await expect(write()).rejects.toThrow('You cannot change this setting.'); });
    }
  });

  it('a layout with a problem does not save, and a used name gives a clear message', async () => {
    const definition = await (async () => { db.rpc.mockResolvedValueOnce({ data: { lines: [] }, error: null }); return fetchDefaultLayout(); })();
    const { result } = renderHook(() => useSaveExportLayout('r1'), { wrapper });
    const save = (id: string | null) => result.current.mutateAsync({ id, name: ' Report ', segmentId: 's1', definition });
    db.rpc.mockResolvedValueOnce({ data: 'Line 2 has no code', error: null });
    await act(async () => { await expect(save(null)).rejects.toThrow('Line 2 has no code'); });
    expect(db.calls).toEqual([]);

    db.rpc.mockResolvedValue({ data: null, error: null });
    await act(async () => { await save(null); });
    expect(db.calls[0]).toEqual(['insert', [expect.objectContaining({ name: 'Report', segment_id: 's1', restaurant_id: 'r1' })]]);
    db.calls.length = 0;
    await act(async () => { await save('l1'); });
    expect(db.calls[0][0]).toBe('update');
    expect(db.calls).toContainEqual(forRestaurant);
    db.result = { data: null, error: { code: '23505', message: 'duplicate key' } };
    await act(async () => { await expect(save(null)).rejects.toThrow('This name or this brand already has a layout.'); });
  });

  it('the report and the export keep the amounts of SQL', async () => {
    const row = {
      row_order: 1, row_type: 'account', code: '4000', label: 'Sales', account_id: 'a1', line_key: null,
      column_order: 1, column_type: 'segment', segment_id: 's1', segment_name: 'Brand A', amount: 100.25, direct_amount: 100.25,
    };
    db.rpc.mockResolvedValue({ data: [row], error: null });
    const { result } = renderHook(() => useSegmentStatement('r1', '2026-03-01', '2026-03-31', null), { wrapper });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(JSON.stringify(result.current.data)).toContain('100.25');
    db.rpc.mockResolvedValue({ data: { layouts: [{ name: 'L', segment_name: 'Brand A', rows: [row] }], reconciliation: [row] }, error: null });
    const file = await fetchFranchiseExport('r1', '2026-03-01', '2026-03-31');
    expect(file.layouts).toEqual([{ name: 'L', segment_name: 'Brand A', statement: result.current.data }]);
    expect(file.reconciliation).toEqual(result.current.data);
    db.rpc.mockResolvedValue({ data: null, error: new Error('no export') });
    await expect(fetchFranchiseExport('r1', '2026-03-01', '2026-03-31')).rejects.toThrow('no export');
    await expect(fetchDefaultLayout()).rejects.toThrow('no export');
  });

  it('the kind is a brand before the first segment', () => {
    expect(segmentKind([])).toBe('brand');
    expect(segmentKind([{ id: 's1', kind: 'location', name: 'North', sort_order: 1, is_active: true }])).toBe('location');
  });
});
