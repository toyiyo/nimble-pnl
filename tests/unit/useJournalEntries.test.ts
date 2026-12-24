import React, { type ReactNode } from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import { fetchAllJournalEntries, isClosedMonth, JOURNAL_PAGE_SIZE, useCreateJournalEntry, useJournalEntries, useReverseJournalEntry } from '@/hooks/useJournalEntries';
import { OCCURRENCE_LIMIT, useApproveOccurrence, useOpenOccurrences, useRecurringEntries, useSaveRecurringEntry, useSkipOccurrence } from '@/hooks/useRecurringEntries';
import { useCurrentOpening, useOpeningOverlap, usePostOpeningBalances } from '@/hooks/useOpeningBalances';
import { HISTORY_PAGE_SIZE, useLedgerHistory } from '@/hooks/useLedgerHistory';

const db = vi.hoisted(() => ({ rpc: vi.fn(), from: vi.fn(), rows: [] as unknown[], calls: [] as unknown[][] }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: db }));

function setup<T>(hook: () => T) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const invalidate = vi.spyOn(client, 'invalidateQueries');
  const wrapper = ({ children }: { children: ReactNode }) => React.createElement(QueryClientProvider, { client }, children);
  return { ...renderHook(hook, { wrapper }), invalidated: () => invalidate.mock.calls.map(([arg]) => arg?.queryKey?.[0]) };
}

beforeEach(() => {
  vi.clearAllMocks();
  db.calls = [];
  db.from.mockImplementation((table: string) => {
    let window = [0, Infinity];
    const chain: Record<string, unknown> = {
      maybeSingle: async () => ({ data: db.rows[0] ?? null, error: null }),
      then: (done: (v: unknown) => unknown) => Promise.resolve({ data: db.rows.slice(window[0], window[1] + 1), error: null }).then(done),
    };
    for (const name of ['select', 'eq', 'in', 'is', 'gte', 'lte', 'order', 'limit', 'range', 'or']) {
      chain[name] = (...args: number[]) => {
        db.calls.push([table, name, ...args]);
        // The keyset filter ends with the id of the last row.
        if (name === 'or') window[0] = Number(/id\.gt\."(\d+)"/.exec(String(args[0]))?.[1]) + 1;
        if (name === 'limit') window[1] = window[0] + args[0] - 1;
        if (name === 'range') window = args;
        return chain;
      };
    }
    return chain;
  });
});

const filter = { start: '2026-01-01', end: '2026-12-31', scope: 'own' as const };

describe('useJournalEntries', () => {
  it('reads one restaurant and one page, and says that more rows exist', async () => {
    db.rows = Array.from({ length: JOURNAL_PAGE_SIZE + 1 }, (_, i) => ({ id: String(i) }));
    const { result } = setup(() => useJournalEntries('r1', filter, 0));
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data?.entries).toHaveLength(JOURNAL_PAGE_SIZE);
    expect(result.current.data?.hasMore).toBe(true);
    expect(db.calls).toContainEqual(['journal_entries', 'eq', 'restaurant_id', 'r1']);
  });
  it('reads each page for an export', async () => {
    db.rows = Array.from({ length: 1201 }, (_, i) => ({ id: String(i), entry_date: '2026-01-01' }));
    expect(await fetchAllJournalEntries('r1', filter)).toHaveLength(1201);
  });
});

describe('the writes', () => {
  it('posts with the request id and refreshes the reports', async () => {
    db.rpc.mockResolvedValue({ data: { status: 'posted' }, error: null });
    const { result, invalidated } = setup(() => useCreateJournalEntry('r1'));
    await act(() => result.current.mutateAsync({ requestId: 'q1', date: '2026-03-31', memo: 'Bill', lines: [], autoReverse: true, isAdjusting: true }));
    expect(db.rpc).toHaveBeenCalledWith('create_manual_journal_entry', expect.objectContaining({ p_restaurant_id: 'r1', p_request_id: 'q1', p_auto_reverse: true, p_entry_kind: 'adjusting' }));
    expect(invalidated()).toEqual(expect.arrayContaining(['journal-entries', 'balance-sheet', 'income-statement', 'trial-balance', 'chart-of-accounts', 'ledger-history']));
  });
  it('refreshes the list after an error, because the reply can be lost', async () => {
    const error = Object.assign(new Error('closed'), { code: 'LG002' });
    db.rpc.mockResolvedValue({ data: null, error });
    const { result, invalidated } = setup(() => useReverseJournalEntry());
    await expect(act(() => result.current.mutateAsync({ entryId: 'e1', reason: 'x' }))).rejects.toBe(error);
    expect(isClosedMonth(error)).toBe(true);
    expect(invalidated()).toContain('journal-entries');
  });
  it('sends the version that the person saw', async () => {
    db.rpc.mockResolvedValue({ data: { status: 'posted' }, error: null });
    const { result } = setup(() => useApproveOccurrence());
    await act(() => result.current.mutateAsync({ id: 'o1', version: 3 }));
    expect(db.rpc).toHaveBeenCalledWith('approve_ledger_occurrence', { p_occurrence_id: 'o1', p_version: 3 });
  });
  it('saves a template with its own id', async () => {
    db.rpc.mockResolvedValue({ data: 't1', error: null });
    const { result } = setup(() => useSaveRecurringEntry('r1'));
    await act(() => result.current.mutateAsync({ id: 't1', memo: 'Rent', lines: [], frequency: 'monthly', start_date: '2026-01-01', end_date: null, auto_post: false, is_active: true }));
    expect(db.rpc).toHaveBeenCalledWith('save_recurring_journal_entry', expect.objectContaining({ p_template_id: 't1', p_auto_post: false }));
  });
  it('sends the overlap that the person saw', async () => {
    db.rpc.mockResolvedValue({ data: { status: 'overlap' }, error: null });
    const { result } = setup(() => usePostOpeningBalances('r1'));
    await act(() => result.current.mutateAsync({ date: '2025-12-31', lines: [], overlapSeen: 'abc', fromFile: true }));
    expect(db.rpc).toHaveBeenCalledWith('post_opening_balances', expect.objectContaining({ p_overlap_seen: 'abc', p_source: 'import' }));
  });
});

describe('the other reads', () => {
  it('marks the old single number', async () => {
    db.rows = [{ id: 'e1', entry_date: '2025-01-01', reference_key: '', journal_entry_lines: [{ account_id: 'a', debit_amount: 5, credit_amount: 0, description: null }] }];
    const { result } = setup(() => useCurrentOpening('r1'));
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data).toMatchObject({ isTrialBalance: false, lines: [{ account_id: 'a', debit: 5, credit: 0 }] });
  });
  it('reads the templates and the waiting occurrences of one restaurant', async () => {
    db.rows = Array.from({ length: OCCURRENCE_LIMIT + 1 }, (_, id) => ({ id }));
    const templates = setup(() => useRecurringEntries('r1'));
    const waiting = setup(() => useOpenOccurrences('r1'));
    await waitFor(() => expect(templates.result.current.isSuccess && waiting.result.current.isSuccess).toBe(true));
    expect(waiting.result.current.data?.rows).toHaveLength(OCCURRENCE_LIMIT);
    expect(waiting.result.current.data?.hasMore).toBe(true);
    expect(db.calls).toContainEqual(['recurring_journal_entries', 'eq', 'restaurant_id', 'r1']);
    expect(db.calls).toContainEqual(['ledger_occurrences', 'eq', 'restaurant_id', 'r1']);
  });
  it('reads the overlap only when a date exists', async () => {
    db.rpc.mockResolvedValue({ data: { entry_count: 2 }, error: null });
    setup(() => useOpeningOverlap('r1', ''));
    expect(db.rpc).not.toHaveBeenCalled();
    const { result } = setup(() => useOpeningOverlap('r1', '2025-12-31'));
    await waitFor(() => expect(result.current.data?.entry_count).toBe(2));
  });
  it('sends the reason of a skip', async () => {
    db.rpc.mockResolvedValue({ data: { status: 'skipped' }, error: null });
    const { result } = setup(() => useSkipOccurrence());
    await act(() => result.current.mutateAsync({ id: 'o1', version: 1, reason: 'x' }));
    expect(db.rpc).toHaveBeenCalledWith('skip_ledger_occurrence', { p_occurrence_id: 'o1', p_version: 1, p_reason: 'x' });
  });
  it('reads one history page', async () => {
    db.rpc.mockResolvedValue({ data: Array.from({ length: HISTORY_PAGE_SIZE + 1 }, (_, id) => ({ id })), error: null });
    const { result } = setup(() => useLedgerHistory('r1', 90));
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data?.rows).toHaveLength(HISTORY_PAGE_SIZE);
    expect(db.rpc).toHaveBeenCalledWith('get_ledger_history', { p_restaurant_id: 'r1', p_limit: HISTORY_PAGE_SIZE + 1, p_before_id: 90 });
  });
});
