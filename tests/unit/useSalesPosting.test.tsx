import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';

const { rpc, from, toast } = vi.hoisted(() => ({ rpc: vi.fn(), from: vi.fn(), toast: vi.fn() }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { rpc, from } }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast }) }));

import {
  useCardDepositsToCheck, useDepositsCategorizedAsSales, useGiftCardAccountPreview, useImportCheck, usePosSalesDays, usePosTenderNames,
  useSalesPostingAccounts, useSalesPostingActions, useSalesPostingSettings, useSalesPostingSources,
} from '@/hooks/useSalesPosting';

type Actions = ReturnType<typeof useSalesPostingActions>;

const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    {children}
  </QueryClientProvider>
);

const day = (sale_date: string, status: string) => ({
  sale_date, status, pos_source: 'toast', difference: 0, message: null, journal_entry_id: null,
});

/** One chain for each read. The read that calls `in` is the read of the days that wait. */
function mockDays(recent: object, waiting: object) {
  from.mockImplementation(() => {
    let result = recent;
    const chain = {
      select: () => chain, eq: () => chain, neq: () => chain, order: () => chain,
      in: () => { result = waiting; return chain; },
      limit: () => Promise.resolve(result),
    };
    return chain;
  });
}

describe('usePosSalesDays', () => {
  beforeEach(() => vi.clearAllMocks());

  it('joins the recent days and the older days that wait, without duplicates', async () => {
    mockDays(
      { data: [day('2026-03-05', 'posted'), day('2026-03-04', 'waiting_setup')], error: null },
      { data: [day('2026-01-02', 'waiting_difference'), day('2026-03-04', 'waiting_setup')], error: null },
    );
    const { result } = renderHook(() => usePosSalesDays('r1', true), { wrapper });
    await waitFor(() => expect(result.current.data).toBeDefined());
    expect(result.current.data?.map((d) => d.sale_date)).toEqual(['2026-03-05', '2026-03-04', '2026-01-02']);
  });

  it.each([
    ['recent', { data: null, error: new Error('no recent') }, { data: [], error: null }],
    ['waiting', { data: [], error: null }, { data: null, error: new Error('no waiting') }],
  ])('shows the error of the %s read', async (name, recent, waiting) => {
    mockDays(recent, waiting);
    const { result } = renderHook(() => usePosSalesDays('r1', true), { wrapper });
    await waitFor(() => expect(result.current.error?.message).toBe(`no ${name}`));
  });
});

describe('useSalesPostingActions', () => {
  beforeEach(() => vi.clearAllMocks());

  it('saves all accounts and shows a message when one fails', async () => {
    rpc.mockResolvedValueOnce({ error: null }).mockResolvedValueOnce({ error: new Error('wrong type') });
    const { result } = renderHook(() => useSalesPostingActions('r1'), { wrapper });
    act(() => result.current.saveAccounts.mutate([
      { role: 'sales', qualifier: '', account_id: 'a' },
      { role: 'tips_payable', qualifier: '', account_id: 'b' },
    ]));
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ description: 'wrong type' })));
    expect(rpc).toHaveBeenCalledTimes(2);
  });

  it('sends the difference that the person saw', async () => {
    rpc.mockResolvedValue({ error: null });
    const { result } = renderHook(() => useSalesPostingActions('r1'), { wrapper });
    act(() => result.current.approveDay.mutate({ sale_date: '2026-03-04', pos_source: 'toast', difference: -40 }));
    await waitFor(() => expect(result.current.approveDay.isSuccess).toBe(true));
    expect(rpc).toHaveBeenCalledWith('approve_pos_sales_day', {
      p_restaurant_id: 'r1', p_sale_date: '2026-03-04', p_pos_source: 'toast', p_difference: -40,
    });
  });

  it('sends the token of the preview that the owner saw', async () => {
    rpc.mockResolvedValue({ error: null });
    const { result } = renderHook(() => useSalesPostingActions('r1'), { wrapper });
    act(() => result.current.retireGiftCardAccount.mutate('token-1'));
    await waitFor(() => expect(result.current.retireGiftCardAccount.isSuccess).toBe(true));
    expect(rpc).toHaveBeenCalledWith('retire_gift_card_redemption_account', {
      p_restaurant_id: 'r1', p_confirm: true, p_preview_token: 'token-1',
    });
  });

  it('saves the choice of one register', async () => {
    rpc.mockResolvedValue({ error: null });
    const { result } = renderHook(() => useSalesPostingActions('r1'), { wrapper });
    act(() => result.current.saveSource.mutate({ pos_source: 'shift4', is_on: false }));
    await waitFor(() => expect(result.current.saveSource.isSuccess).toBe(true));
    expect(rpc).toHaveBeenCalledWith('save_sales_posting_source', {
      p_restaurant_id: 'r1', p_pos_source: 'shift4', p_is_on: false,
    });
  });

  it.each([
    ['a confirm', (a: Actions) => a.confirmDepositMatch.mutateAsync('t1')],
    ['a post', (a: Actions) => a.postDeposits.mutateAsync(['t1'])],
  ])('%s of a deposit refreshes the changes from the bank', async (_, write) => {
    rpc.mockResolvedValue({ data: 1, error: null });
    const refresh = vi.spyOn(QueryClient.prototype, 'invalidateQueries');
    const { result } = renderHook(() => useSalesPostingActions('r1'), { wrapper });
    await act(async () => { await write(result.current); });
    expect(refresh).toHaveBeenCalledWith({ queryKey: ['bank-feed-changes'] });
    refresh.mockRestore();
  });

  it('confirms the match of one deposit and returns its status', async () => {
    rpc.mockResolvedValue({ data: 'posted', error: null });
    const { result } = renderHook(() => useSalesPostingActions('r1'), { wrapper });
    act(() => result.current.confirmDepositMatch.mutate('t1'));
    await waitFor(() => expect(result.current.confirmDepositMatch.data).toBe('posted'));
    expect(rpc).toHaveBeenCalledWith('confirm_card_deposit_match', { p_restaurant_id: 'r1', p_transaction_id: 't1' });
  });
});

describe('the reads of the sales posting page', () => {
  beforeEach(() => vi.clearAllMocks());

  const READS = [
    ['suggest_sales_posting_accounts', useSalesPostingAccounts],
    ['get_pos_tender_names', usePosTenderNames],
    ['get_deposits_categorized_as_sales', useDepositsCategorizedAsSales],
    ['get_card_deposits_to_check', useCardDepositsToCheck],
    ['get_sales_posting_sources', useSalesPostingSources],
  ] as const;

  it.each(READS)('%s reads the rows of one restaurant', async (name, useRead) => {
    rpc.mockResolvedValue({ data: [{ id: 'x' }], error: null });
    const { result } = renderHook(() => useRead('r1'), { wrapper });
    await waitFor(() => expect(result.current.data).toEqual([{ id: 'x' }]));
    expect(rpc).toHaveBeenCalledWith(name, { p_restaurant_id: 'r1' });
  });

  it.each(READS)('%s shows its error, and does not read with no restaurant', async (_name, useRead) => {
    rpc.mockResolvedValue({ data: null, error: new Error('no read') });
    renderHook(() => useRead(null), { wrapper });
    expect(rpc).not.toHaveBeenCalled();
    const { result } = renderHook(() => useRead('r1'), { wrapper });
    await waitFor(() => expect(result.current.error?.message).toBe('no read'));
  });

  it('the settings are null before the owner sets a start date', async () => {
    const eq = vi.fn(() => ({ maybeSingle: () => Promise.resolve({ data: null, error: null }) }));
    from.mockReturnValue({ select: () => ({ eq }) });
    const { result } = renderHook(() => useSalesPostingSettings('r1'), { wrapper });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data).toBeNull();
    expect(eq).toHaveBeenCalledWith('restaurant_id', 'r1');
  });

  it('the gift card preview never confirms', async () => {
    rpc.mockResolvedValue({ data: { accounts: 1, preview_token: 't' }, error: null });
    const { result } = renderHook(() => useGiftCardAccountPreview('r1', true), { wrapper });
    await waitFor(() => expect(result.current.data?.preview_token).toBe('t'));
    expect(rpc.mock.calls).toEqual([['retire_gift_card_redemption_account', { p_restaurant_id: 'r1', p_confirm: false }]]);
  });

  it.each([
    ['checks', { data: null, error: new Error('no checks') }, { data: [], error: null }],
    ['refunds', { data: [], error: null }, { data: null, error: new Error('no refunds') }],
  ])('the import check shows the error of the %s read', async (name, checks, refunds) => {
    rpc.mockImplementation((fn: string) => (fn === 'get_focus_repeated_checks'
      ? { or: () => ({ limit: () => Promise.resolve(checks) }) }
      : { limit: () => Promise.resolve(refunds) }));
    const { result } = renderHook(() => useImportCheck('r1', '2026-03-01', '2026-03-31', true), { wrapper });
    await waitFor(() => expect(result.current.error?.message).toBe(`no ${name}`));
  });
});

describe('the writes of the sales posting page', () => {
  beforeEach(() => vi.clearAllMocks());

  type Actions = ReturnType<typeof useSalesPostingActions>;
  const WRITES: [string, (a: Actions) => Promise<unknown>, object][] = [
    ['save_sales_posting_settings', (a) => a.saveSettings.mutateAsync({ start_date: '2026-03-01', difference_limit: 5 }),
      { p_start_date: '2026-03-01', p_difference_limit: 5 }],
    ['save_sales_posting_source', (a) => a.saveSource.mutateAsync({ pos_source: 'toast', is_on: true }),
      { p_pos_source: 'toast', p_is_on: true }],
    ['add_sales_posting_account', (a) => a.addAccount.mutateAsync({ role: 'sales', qualifier: 'food' }),
      { p_role: 'sales', p_qualifier: 'food' }],
    ['save_pos_tender_kind', (a) => a.saveTenderKind.mutateAsync({ pos_source: 'toast', tender_name: 'VISA', kind: 'card' }),
      { p_pos_source: 'toast', p_tender_name: 'VISA', p_kind: 'card' }],
    ['post_pos_sales_days', (a) => a.postDays.mutateAsync({ start: '2026-03-01', end: '2026-03-31' }),
      { p_start: '2026-03-01', p_end: '2026-03-31' }],
    ['approve_pos_sales_day', (a) => a.approveDay.mutateAsync({ sale_date: '2026-03-04', pos_source: 'toast', difference: 2 }),
      { p_sale_date: '2026-03-04', p_pos_source: 'toast', p_difference: 2 }],
    ['accept_added_sales', (a) => a.acceptAddedSales.mutateAsync({ sale_date: '2026-03-04', pos_source: 'toast' }),
      { p_sale_date: '2026-03-04', p_pos_source: 'toast' }],
    ['retire_gift_card_redemption_account', (a) => a.retireGiftCardAccount.mutateAsync('token'),
      { p_confirm: true, p_preview_token: 'token' }],
    ['confirm_card_deposit_match', (a) => a.confirmDepositMatch.mutateAsync('t1'), { p_transaction_id: 't1' }],
    ['post_card_deposits', (a) => a.postDeposits.mutateAsync(['t1', 't2']), { p_transaction_ids: ['t1', 't2'] }],
  ];

  it.each(WRITES)('%s sends its values, and a refusal shows a message', async (name, write, args) => {
    rpc.mockResolvedValueOnce({ data: 1, error: null }).mockResolvedValueOnce({ data: null, error: new Error('month is closed') });
    const { result } = renderHook(() => useSalesPostingActions('r1'), { wrapper });
    await act(async () => { await write(result.current); });
    expect(rpc).toHaveBeenCalledWith(name, { p_restaurant_id: 'r1', ...args });
    expect(toast).not.toHaveBeenCalled();
    await act(async () => { await expect(write(result.current)).rejects.toThrow('month is closed'); });
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ description: 'month is closed', variant: 'destructive' }));
  });
});
