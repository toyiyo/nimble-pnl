import type { ReactNode } from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import {
  useRetag, useRetagPreview, useSetAccountSegment, useSetItemSegment, useSetTransactionSegment, type SegmentCandidate,
} from '@/hooks/useLedgerSegments';
import { monthRanges } from '@/lib/accounting/monthRanges';

const db = vi.hoisted(() => ({
  rpc: vi.fn(), result: { data: [] as unknown, error: null as unknown }, calls: [] as [string, unknown[]][], toast: vi.fn(),
}));

vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: db.toast }) }));
vi.mock('@/integrations/supabase/client', () => {
  const builder: Record<string, unknown> = {};
  for (const name of ['update', 'upsert', 'delete', 'match', 'eq', 'select']) {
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
});
