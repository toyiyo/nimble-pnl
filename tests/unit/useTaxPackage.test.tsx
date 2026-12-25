import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const db = vi.hoisted(() => ({
  rpc: vi.fn(), results: [] as unknown[], calls: [] as [string, unknown[]][],
  loadTaxPackage: vi.fn(), buildArchiveInWorker: vi.fn(), saveFile: vi.fn(),
}));
vi.mock('@/integrations/supabase/client', () => {
  const builder: Record<string, unknown> = {};
  for (const name of ['select', 'eq', 'lt', 'order', 'limit', 'maybeSingle']) {
    builder[name] = (...args: unknown[]) => { db.calls.push([name, args]); return builder; };
  }
  builder.then = (resolve: (value: unknown) => void) => resolve(db.results.shift());
  return { supabase: { rpc: db.rpc, from: (table: string) => { db.calls.push(['from', [table]]); return builder; } } };
});
vi.mock('@/lib/taxPackage/download', () => ({
  loadTaxPackage: db.loadTaxPackage, buildArchiveInWorker: db.buildArchiveInWorker, saveFile: db.saveFile,
}));

import {
  fetchTaxPage, hiddenTaxSections, HISTORY_PAGE_SIZE, LEDGER_PAGE_SIZE, useCreateTaxPackage, useGeneralLedger, useLedgerHistory, useLockTaxPackage,
  useSalesTaxDifferences, useSaveTaxLine, useTaxPackageChanges, useTaxPackageDownload, useTaxPackages, useTaxReport,
} from '@/hooks/useTaxPackage';
import type { TaxPackageHeader } from '@/lib/taxPackage/types';

const PERIOD = { start: '2026-01-01', end: '2026-12-31' };
let client: QueryClient;
const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;

beforeEach(() => {
  vi.resetAllMocks();
  db.results.length = 0;
  db.calls.length = 0;
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});

describe('the reports of the tax package page', () => {
  it.each([
    ['balance_sheet', 'get_balance_sheet', { p_as_of: PERIOD.end }],
    ['income_statement', 'get_income_statement', { p_start: PERIOD.start, p_end: PERIOD.end }],
  ] as const)('%s reads one restaurant', async (section, name, dates) => {
    db.rpc.mockResolvedValue({ data: null, error: null });
    const { result } = renderHook(() => useTaxReport('r1', section, PERIOD), { wrapper });
    await waitFor(() => expect(result.current.data).toEqual([]));
    expect(db.rpc).toHaveBeenCalledWith(name, { p_restaurant_id: 'r1', ...dates });
  });

  it('a period that ends before it starts does not read', () => {
    const wrong = { start: '2026-12-31', end: '2026-01-01' };
    renderHook(() => useTaxReport('r1', 'tax_lines', wrong), { wrapper });
    renderHook(() => useSalesTaxDifferences('r1', wrong), { wrapper });
    expect(db.rpc).not.toHaveBeenCalled();
  });

  it('a report error shows', async () => {
    db.rpc.mockResolvedValue({ data: null, error: new Error('no report') });
    const { result } = renderHook(() => useSalesTaxDifferences('r1', PERIOD), { wrapper });
    await waitFor(() => expect(result.current.error?.message).toBe('no report'));
  });

  it('page 3 of the ledger starts after two full pages', async () => {
    db.rpc.mockResolvedValue({ data: [], error: null });
    const { result } = renderHook(() => useGeneralLedger('r1', PERIOD, 'a1', 2), { wrapper });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(db.rpc).toHaveBeenCalledWith('get_general_ledger', expect.objectContaining({
      p_restaurant_id: 'r1', p_account_id: 'a1', p_limit: LEDGER_PAGE_SIZE, p_offset: 2 * LEDGER_PAGE_SIZE,
    }));
  });
});

describe('useLedgerHistory', () => {
  it('uses the last id as the cursor and stops at a short page', async () => {
    db.results.push(
      { data: Array.from({ length: HISTORY_PAGE_SIZE }, (_, i) => ({ id: 100 - i })), error: null },
      { data: [{ id: 7 }], error: null },
    );
    const { result } = renderHook(() => useLedgerHistory('r1'), { wrapper });
    await waitFor(() => expect(result.current.hasNextPage).toBe(true));
    expect(db.calls.some(([name]) => name === 'lt')).toBe(false);
    await act(async () => { await result.current.fetchNextPage(); });
    expect(db.calls).toContainEqual(['lt', ['id', 100 - HISTORY_PAGE_SIZE + 1]]);
    expect(db.calls.filter(([name, args]) => name === 'eq' && args[0] === 'restaurant_id')).toHaveLength(2);
    await waitFor(() => expect(result.current.hasNextPage).toBe(false));
  });
});

describe('the stored packages', () => {
  it('reads the packages of the restaurant and the period', async () => {
    db.results.push({ data: [{ id: 'p1' }], error: null });
    const { result } = renderHook(() => useTaxPackages('r1', PERIOD), { wrapper });
    await waitFor(() => expect(result.current.data).toEqual([{ id: 'p1' }]));
    expect(db.calls.filter(([name]) => name === 'eq').map(([, args]) => args)).toEqual([
      ['restaurant_id', 'r1'], ['period_start', PERIOD.start], ['period_end', PERIOD.end],
    ]);
  });

  it('counts the changes as a number, and does not read with no package', async () => {
    db.rpc.mockResolvedValue({ data: '3', error: null });
    renderHook(() => useTaxPackageChanges('r1', undefined), { wrapper });
    expect(db.rpc).not.toHaveBeenCalled();
    const { result } = renderHook(() => useTaxPackageChanges('r1', 'p1'), { wrapper });
    await waitFor(() => expect(result.current.data).toBe(3));
  });

  it('create and lock send their values and show a refusal', async () => {
    const create = renderHook(() => useCreateTaxPackage('r1'), { wrapper }).result;
    const lock = renderHook(() => useLockTaxPackage('r1'), { wrapper }).result;
    db.rpc.mockResolvedValue({ error: null });
    await act(async () => { await create.current.mutateAsync(PERIOD); });
    expect(db.rpc).toHaveBeenLastCalledWith('create_tax_package', { p_restaurant_id: 'r1', p_start: PERIOD.start, p_end: PERIOD.end });
    await act(async () => { await lock.current.mutateAsync({ packageId: 'p1', locked: true }); });
    expect(db.rpc).toHaveBeenLastCalledWith('set_tax_package_lock', { p_package_id: 'p1', p_locked: true });
    db.rpc.mockResolvedValue({ error: new Error('not allowed') });
    await act(async () => { await expect(create.current.mutateAsync(PERIOD)).rejects.toThrow('not allowed'); });
    await act(async () => { await expect(lock.current.mutateAsync({ packageId: 'p1', locked: false })).rejects.toThrow('not allowed'); });
  });

  it('reads one page of one section', async () => {
    db.results.push({ data: { rows: [{ a: 1 }] }, error: null }, { data: null, error: new Error('no page') });
    await expect(fetchTaxPage('p1', 'loans', 4)).resolves.toEqual({ rows: [{ a: 1 }] });
    expect(db.calls).toContainEqual(['eq', ['page', 4]]);
    await expect(fetchTaxPage('p1', 'loans', 5)).rejects.toThrow('no page');
  });

  it('hides the sections that need a right the user does not have', () => {
    expect(hiddenTaxSections(() => true)).toEqual([]);
    expect(hiddenTaxSections((right) => right !== 'view:assets')).toEqual(['equipment']);
    expect(hiddenTaxSections(() => false)).toEqual(['equipment', 'loans', 'bank_reconciliations']);
  });
});

describe('useTaxPackageDownload', () => {
  const header = { id: 'p1' } as TaxPackageHeader;

  it('saves the file that the worker makes', async () => {
    db.loadTaxPackage.mockResolvedValue('loaded');
    db.buildArchiveInWorker.mockResolvedValue('archive');
    const { result } = renderHook(() => useTaxPackageDownload(), { wrapper });
    await act(async () => { await result.current.download(header, ['loans']); });
    expect(db.loadTaxPackage).toHaveBeenCalledWith(header, fetchTaxPage, expect.any(Function), ['loans']);
    expect(db.buildArchiveInWorker).toHaveBeenCalledWith('loaded');
    expect(db.saveFile).toHaveBeenCalledWith('archive');
    expect(result.current.state).toEqual({ step: 'idle' });
  });

  it('goes back to idle and saves no file when a page fails', async () => {
    db.loadTaxPackage.mockRejectedValue(new Error('page 2 is missing'));
    const { result } = renderHook(() => useTaxPackageDownload(), { wrapper });
    await act(async () => { await expect(result.current.download(header, [])).rejects.toThrow('page 2 is missing'); });
    expect(db.saveFile).not.toHaveBeenCalled();
    expect(result.current.state).toEqual({ step: 'idle' });
  });
});

describe('useSaveTaxLine', () => {
  const old = { tax_line: '', tax_form: '1120-S', note: '' };
  const key = ['tax-report', 'r1', 'tax_lines', PERIOD.start, PERIOD.end];

  it('sends only the changed field, and the cache shows it', async () => {
    client.setQueryData(key, [{ account_id: 'a1', tax_line: null, tax_form: '1120-S' }, { account_id: 'a2', tax_line: '9' }]);
    db.rpc.mockResolvedValue({ error: null });
    const { result } = renderHook(() => useSaveTaxLine('r1'), { wrapper });
    await act(async () => { await result.current('a1', { ...old, tax_line: ' 12 ' }, old); });
    expect(db.rpc).toHaveBeenCalledWith('set_tax_line', {
      p_restaurant_id: 'r1', p_account_id: 'a1', p_tax_line: ' 12 ', p_tax_form: null, p_note: null,
    });
    expect(client.getQueryData(key)).toEqual([
      { account_id: 'a1', tax_line: '12', tax_form: '1120-S', note: null }, { account_id: 'a2', tax_line: '9' },
    ]);
  });

  it('a refusal keeps the old value in the cache', async () => {
    client.setQueryData(key, [{ account_id: 'a1', tax_line: '5' }]);
    db.rpc.mockResolvedValue({ error: new Error('not allowed') });
    const { result } = renderHook(() => useSaveTaxLine('r1'), { wrapper });
    await expect(result.current('a1', { ...old, tax_line: '12' }, old)).rejects.toThrow('not allowed');
    expect(client.getQueryData(key)).toEqual([{ account_id: 'a1', tax_line: '5' }]);
  });
});
