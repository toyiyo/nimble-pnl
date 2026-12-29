import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import {
  countChanges, useApplyToPastEntries, useSaveSetupState, useSegmentBankAccounts, useSegmentCosts, useSegmentPreview, useSegmentRegisters,
  useSetBankAccountSegment, useSetCostSegments, useSetRegisterSegment, useSetupState,
} from '@/hooks/useSegmentSetup';

const db = vi.hoisted(() => ({
  rpc: vi.fn(), result: { data: [] as unknown, error: null as unknown }, calls: [] as [string, unknown[]][], toast: vi.fn(),
}));

vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: db.toast }) }));
vi.mock('@/integrations/supabase/client', () => {
  const builder: Record<string, unknown> = {};
  for (const name of ['update', 'upsert', 'delete', 'match', 'eq', 'select', 'maybeSingle']) {
    builder[name] = (...args: unknown[]) => { db.calls.push([name, args]); return builder; };
  }
  builder.then = (resolve: (value: unknown) => void) => resolve(db.result);
  return { supabase: { rpc: db.rpc, from: (table: string) => { db.calls.push(['from', [table]]); return builder; } } };
});

function wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}
const batch = (changed: number, remaining: number) => ({ data: { changed, remaining }, error: null });
const count = (to_change: number) => ({ to_change, closed: 1, blocked: 0 });
const names = () => db.calls.map(([name]) => name);

describe('useSegmentSetup', () => {
  beforeEach(() => {
    db.rpc.mockReset();
    db.toast.mockReset();
    db.calls.length = 0;
    db.result = { data: [{ id: 'x' }], error: null };
  });

  it('the change of past entries calls each part again until nothing remains: bank entries by month, register days by week', async () => {
    let first = true;
    db.rpc.mockImplementation((name: string, args: { p_start: string }) => {
      const isFirst = first && name === 'retag_ledger_segments' && args.p_start === '2026-03-01';
      if (isFirst) first = false;
      return Promise.resolve(batch(name === 'retag_ledger_segments' ? 5 : 2, isFirst ? 7 : 0));
    });
    const { result } = renderHook(() => useApplyToPastEntries('r1'), { wrapper });
    const months: number[] = [];
    let changed: unknown;
    await act(async () => {
      changed = await result.current.mutateAsync({ start: '2026-03-01', end: '2026-04-10', onMonth: (done) => months.push(done) });
    });
    expect(changed).toEqual({ bank: 15, sales: 14 });
    expect(months).toEqual([0, 1]);
    expect(db.rpc.mock.calls.every(([, args]) => args.p_confirm === true)).toBe(true);
    expect(db.rpc.mock.calls.map(([name, args]) => [name, args.p_start, args.p_end])).toEqual([
      ['retag_ledger_segments', '2026-03-01', '2026-03-31'], ['retag_ledger_segments', '2026-03-01', '2026-03-31'],
      ['retag_sales_days', '2026-03-01', '2026-03-07'], ['retag_sales_days', '2026-03-08', '2026-03-14'], ['retag_sales_days', '2026-03-15', '2026-03-21'],
      ['retag_sales_days', '2026-03-22', '2026-03-28'], ['retag_sales_days', '2026-03-29', '2026-03-31'],
      ['retag_ledger_segments', '2026-04-01', '2026-04-10'], ['retag_sales_days', '2026-04-01', '2026-04-07'], ['retag_sales_days', '2026-04-08', '2026-04-10'],
    ]);
  });

  it('an error stops the change of past entries and shows', async () => {
    db.rpc.mockResolvedValue({ data: null, error: new Error('no change') });
    const { result } = renderHook(() => useApplyToPastEntries('r1'), { wrapper });
    await act(async () => { await expect(result.current.mutateAsync({ start: '2026-03-01', end: '2026-03-31' })).rejects.toThrow('no change'); });
    expect(db.rpc).toHaveBeenCalledTimes(1);
    expect(db.toast).toHaveBeenCalled();
  });

  it('does not say "Done" when entries remain after the last batch', async () => {
    db.rpc.mockResolvedValue(batch(200, 1));
    const { result } = renderHook(() => useApplyToPastEntries('r1'), { wrapper });
    await act(async () => { await expect(result.current.mutateAsync({ start: '2026-03-01', end: '2026-03-31' })).rejects.toThrow('too many entries'); });
    expect(db.rpc).toHaveBeenCalledTimes(50);
  });

  it('the preview reads one month for each call, the newest first, and changes nothing', async () => {
    db.rpc.mockResolvedValue({ data: { bank: count(3), sales: count(2), columns: [] }, error: null });
    const { result } = renderHook(() => useSegmentPreview('r1', '2026-03-10', '2026-04-05'), { wrapper });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data!.map((month) => month.start)).toEqual(['2026-04-01', '2026-03-10']);
    expect(countChanges(result.current.data!)).toEqual({ bank: { to_change: 6, closed: 2, blocked: 0 }, sales: { to_change: 4, closed: 2, blocked: 0 } });
    expect(db.rpc.mock.calls.every(([name]) => name === 'preview_ledger_segments')).toBe(true);
  });

  it('a read that started before a change does not stay in the preview', async () => {
    const waits: ((value: unknown) => void)[] = [];
    const answer = (to_change: number) => ({ data: { bank: count(to_change), sales: count(0), columns: [] }, error: null });
    db.rpc.mockImplementationOnce(() => new Promise((resolve) => { waits.push(resolve); })).mockResolvedValue(answer(9));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const shared = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
    // The panel closes while the first month loads, and the owner changes a register.
    const first = renderHook(() => useSegmentPreview('r1', '2026-03-01', '2026-03-31'), { wrapper: shared });
    await waitFor(() => expect(waits).toHaveLength(1));
    first.unmount();
    const register = renderHook(() => useSetRegisterSegment('r1'), { wrapper: shared });
    await act(async () => { await register.result.current.mutateAsync({ posSystem: 'toast', segmentId: 's1' }); });
    await act(async () => { waits[0](answer(1)); });
    const second = renderHook(() => useSegmentPreview('r1', '2026-03-01', '2026-03-31'), { wrapper: shared });
    await waitFor(() => expect(second.result.current.data?.[0].bank.to_change).toBe(9));
  });

  it('a register has one row, and "more than one" is an empty brand', async () => {
    const { result } = renderHook(() => useSetRegisterSegment('r1'), { wrapper });
    await act(async () => { await result.current.mutateAsync({ posSystem: 'toast', segmentId: null }); });
    expect(db.calls[1]).toEqual(['upsert', [
      expect.objectContaining({ restaurant_id: 'r1', match_type: 'register', match_value: '*', pos_system: 'toast', segment_id: null }), expect.anything(),
    ]]);
  });

  it('a bank account keeps its brand and the kind of money, and a clear deletes the row', async () => {
    const { result } = renderHook(() => useSetBankAccountSegment('r1'), { wrapper });
    await act(async () => { await result.current.mutateAsync({ bankId: 'b1', segmentId: 's1', moneyInOnly: true }); });
    expect(db.calls[1][1][0]).toMatchObject({ connected_bank_id: 'b1', payee: null, segment_id: 's1', money_in_only: true });
    db.calls.length = 0;
    await act(async () => { await result.current.mutateAsync({ bankId: 'b1', segmentId: undefined, moneyInOnly: false }); });
    expect(names()).toEqual(['from', 'delete', 'match']);
    expect(db.calls[2][1][0]).toEqual({ restaurant_id: 'r1', connected_bank_id: 'b1' });
  });

  it('all suggestions save together: the suppliers in one request, and a rule in its own table', async () => {
    const { result } = renderHook(() => useSetCostSegments('r1'), { wrapper });
    await act(async () => {
      await result.current.mutateAsync([
        { cost: { source: 'payee', source_key: 'noodle royalty' }, segmentId: 's1' },
        { cost: { source: 'payee', source_key: 'landlord' }, segmentId: null },
        { cost: { source: 'rule', source_key: 'rule-1' }, segmentId: 's2' },
      ]);
    });
    expect(db.calls[1][1][0]).toEqual([
      expect.objectContaining({ payee: 'noodle royalty', segment_id: 's1' }), expect.objectContaining({ payee: 'landlord', segment_id: null }),
    ]);
    expect(db.calls).toContainEqual(['from', ['categorization_rules']]);
    expect(db.calls).toContainEqual(['eq', ['restaurant_id', 'r1']]);
    db.calls.length = 0;
    await act(async () => { await result.current.mutateAsync([{ cost: { source: 'payee', source_key: 'landlord' }, segmentId: undefined }]); });
    expect(names()).toEqual(['from', 'delete', 'match']);
  });

  it('a rule that the user cannot change is an error', async () => {
    db.result = { data: [], error: null };
    const { result } = renderHook(() => useSetCostSegments('r1'), { wrapper });
    await act(async () => {
      await expect(result.current.mutateAsync([{ cost: { source: 'rule', source_key: 'rule-1' }, segmentId: 's2' }])).rejects.toThrow('You cannot change this setting.');
    });
  });

  it('the step saves with the state of the guide', async () => {
    const { result } = renderHook(() => useSaveSetupState('r1'), { wrapper });
    await act(async () => { await result.current.mutateAsync({ step: 'costs', isFinished: false }); });
    expect(db.calls[1][1][0]).toMatchObject({ restaurant_id: 'r1', step: 'costs', finished_at: null });
    await act(async () => { await result.current.mutateAsync({ step: 'check', isFinished: true }); });
    expect(db.calls[3][1][0]).toMatchObject({ step: 'check', finished_at: expect.any(String) });
  });

  it('a read error of the step shows, and each write error too', async () => {
    db.result = { data: null, error: new Error('no database') };
    const { result } = renderHook(() => useSetupState('r1'), { wrapper });
    await waitFor(() => expect(result.current.error?.message).toBe('no database'));
    const step = renderHook(() => useSaveSetupState('r1'), { wrapper }).result;
    const register = renderHook(() => useSetRegisterSegment('r1'), { wrapper }).result;
    const bank = renderHook(() => useSetBankAccountSegment('r1'), { wrapper }).result;
    const cost = renderHook(() => useSetCostSegments('r1'), { wrapper }).result;
    const writes = [
      () => step.current.mutateAsync({ step: 'costs', isFinished: false }),
      () => register.current.mutateAsync({ posSystem: 'toast', segmentId: 's1' }),
      () => bank.current.mutateAsync({ bankId: 'b1', segmentId: 's1', moneyInOnly: false }),
      () => cost.current.mutateAsync([{ cost: { source: 'payee', source_key: 'x' }, segmentId: 's1' }]),
      () => cost.current.mutateAsync([{ cost: { source: 'payee', source_key: 'x' }, segmentId: undefined }]),
      () => cost.current.mutateAsync([{ cost: { source: 'rule', source_key: 'x' }, segmentId: 's1' }]),
    ];
    for (const write of writes) await act(async () => { await expect(write()).rejects.toThrow('no database'); });
  });

  it.each([
    ['get_segment_registers', () => useSegmentRegisters('r1')],
    ['get_segment_bank_accounts', () => useSegmentBankAccounts('r1')],
    ['get_segment_cost_candidates', () => useSegmentCosts('r1', 'royalty', 30)],
  ] as const)('%s reads one restaurant and shows its error', async (name, useRead) => {
    db.rpc.mockResolvedValue({ data: [], error: null });
    const { result } = renderHook(useRead, { wrapper });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(db.rpc).toHaveBeenLastCalledWith(name, expect.objectContaining({ p_restaurant_id: 'r1' }));
    db.rpc.mockResolvedValue({ data: null, error: new Error('no read') });
    const failed = renderHook(useRead, { wrapper });
    await waitFor(() => expect(failed.result.current.error?.message).toBe('no read'));
  });
});
