import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';

const { rpc, from, toast } = vi.hoisted(() => ({ rpc: vi.fn(), from: vi.fn(), toast: vi.fn() }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { rpc, from } }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast }) }));

import {
  useCardDepositsToCheck, useDepositsCategorizedAsSales, useGiftCardAccountPreview, useHasDepositMatchRule, useImportCheck, usePosSalesDays, usePosTenderNames, useSalesDepositCount,
  useSalesPostingAccounts, useSalesPostingActions, useSalesPostingSettings, useSalesPostingSources, useStartDateCheck,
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

  it.each([[[{ id: 'x' }], true], [[], false]])('with the rules %j, an active rule exists: %s', async (data, hasRule) => {
    const eq = vi.fn(() => chain);
    const chain = { select: () => chain, eq, limit: () => Promise.resolve({ data, error: null }) };
    from.mockReturnValue(chain);
    const { result } = renderHook(() => useHasDepositMatchRule('r1', true), { wrapper });
    await waitFor(() => expect(result.current.data).toBe(hasRule));
    expect(eq.mock.calls).toEqual([['restaurant_id', 'r1'], ['active', true]]);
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
    ['save_sales_posting_account', (a) => a.saveAccounts.mutateAsync([{ role: 'sales', qualifier: 'Food', account_id: null }]),
      { p_role: 'sales', p_qualifier: 'Food', p_account_id: null }],
    ['reset_sales_category_accounts', (a) => a.resetCategories.mutateAsync({ Wine: 'a2' }), { p_choices: { Wine: 'a2' } }],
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

describe('the first start', () => {
  beforeEach(() => vi.clearAllMocks());

  it('sends the date, the limit and the registers in one call. The dialog shows an error, not a toast', async () => {
    rpc.mockResolvedValueOnce({ error: null }).mockResolvedValueOnce({ error: new Error('already started') });
    const { result } = renderHook(() => useSalesPostingActions('r1'), { wrapper });
    const input = { start_date: '2027-01-01', difference_limit: 5, sources: { toast: true, shift4: false } };
    await act(async () => { await result.current.startPosting.mutateAsync(input); });
    expect(rpc).toHaveBeenCalledWith('start_sales_posting', {
      p_restaurant_id: 'r1', p_start_date: '2027-01-01', p_difference_limit: 5, p_sources: { toast: true, shift4: false },
    });
    expect(toast).toHaveBeenCalledWith({ title: 'Sales posting starts on Jan 1, 2027' });
    toast.mockClear();
    await act(async () => { await expect(result.current.startPosting.mutateAsync(input)).rejects.toThrow('already started'); });
    expect(toast).not.toHaveBeenCalled();
  });
});

describe('a new restaurant during a save', () => {
  it('a save that waits still goes to the restaurant of its click', async () => {
    vi.clearAllMocks();
    let endFirst = (_value: object) => {};
    rpc.mockReturnValueOnce(new Promise((resolve) => { endFirst = resolve; })).mockResolvedValue({ error: null });
    const client = new QueryClient();
    const { result, rerender } = renderHook(({ id }) => useSalesPostingActions(id), {
      wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
      initialProps: { id: 'r1' },
    });
    act(() => {
      result.current.saveSource.mutate({ pos_source: 'toast', is_on: false });
      result.current.saveSource.mutate({ pos_source: 'shift4', is_on: false });
    });
    await waitFor(() => expect(rpc).toHaveBeenCalledTimes(1));
    rerender({ id: 'r2' });
    await act(async () => endFirst({ error: null }));
    await waitFor(() => expect(rpc).toHaveBeenCalledTimes(2));
    expect(rpc.mock.calls[1][1]).toMatchObject({ p_restaurant_id: 'r1', p_pos_source: 'shift4' });
  });
});

describe('the read of the first days', () => {
  it('reads again until a day posts', async () => {
    vi.useFakeTimers();
    try {
      from.mockReset();
      mockDays({ data: [], error: null }, { data: [], error: null });
      const { result } = renderHook(() => usePosSalesDays('r1', true, true), { wrapper });
      await act(() => vi.advanceTimersByTimeAsync(10));
      expect(result.current.data).toEqual([]);
      mockDays({ data: [day('2026-03-05', 'posted')], error: null }, { data: [], error: null });
      await act(() => vi.advanceTimersByTimeAsync(60010));
      expect(result.current.data).toHaveLength(1);
      const reads = from.mock.calls.length;
      await act(() => vi.advanceTimersByTimeAsync(180000));
      expect(from.mock.calls).toHaveLength(reads);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('the refresh after a write', () => {
  beforeEach(() => vi.clearAllMocks());

  /** The deposit list answers one time. The next read never ends. */
  function mockSlowDeposits() {
    let reads = 0;
    rpc.mockImplementation((name: string) => {
      if (name !== 'get_deposits_categorized_as_sales') return Promise.resolve({ data: [], error: null });
      reads += 1;
      return reads === 1 ? Promise.resolve({ data: [], error: null }) : new Promise(() => {});
    });
  }
  const showBoth = async () => {
    mockSlowDeposits();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { result } = renderHook(
      () => ({ deposits: useDepositsCategorizedAsSales('r1'), actions: useSalesPostingActions('r1') }),
      { wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider> },
    );
    await waitFor(() => expect(result.current.deposits.isSuccess).toBe(true));
    return result;
  };

  it('an account choice does not wait for the slow deposit list', async () => {
    const result = await showBoth();
    act(() => result.current.actions.saveAccounts.mutate([{ role: 'sales', qualifier: '', account_id: 'a' }]));
    await waitFor(() => expect(result.current.actions.saveAccounts.isSuccess).toBe(true));
    expect(result.current.deposits.isFetching).toBe(true);
  });

  it('a write on a deposit waits for the list, so nobody can post it again', async () => {
    const result = await showBoth();
    act(() => result.current.actions.postDeposits.mutate(['t1']));
    await waitFor(() => expect(result.current.deposits.isFetching).toBe(true));
    expect(result.current.actions.postDeposits.isPending).toBe(true);
  });
});

describe('the count of deposits in a sales account', () => {
  beforeEach(() => vi.clearAllMocks());
  const answer = (value: object) => rpc.mockReturnValue({ single: () => Promise.resolve(value) });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const oneClient = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;

  it('reads the count and the total from one date', async () => {
    answer({ data: { deposit_count: 2, deposit_total: 2150 }, error: null });
    const { result } = renderHook(() => useSalesDepositCount('r1', '2026-12-01'), { wrapper });
    await waitFor(() => expect(result.current.data).toEqual({ count: 2, total: 2150 }));
    expect(rpc).toHaveBeenCalledWith('count_deposits_in_sales_accounts', { p_restaurant_id: 'r1', p_start_date: '2026-12-01' });
  });

  it('does not read for a date that is not complete', () => {
    renderHook(() => useSalesDepositCount('r1', '0002-12-01'), { wrapper });
    expect(rpc).not.toHaveBeenCalled();
  });

  it('gives no count for a new date until its own count is here', async () => {
    answer({ data: { deposit_count: 2, deposit_total: 2150 }, error: null });
    const { result, rerender } = renderHook(({ date }) => useStartDateCheck('r1', date), {
      wrapper: oneClient, initialProps: { date: '2026-11-01' },
    });
    await waitFor(() => expect(result.current.deposits?.count).toBe(2));
    answer({ data: { deposit_count: 0, deposit_total: 0 }, error: null });
    rerender({ date: '2026-12-01' });
    expect(result.current).toMatchObject({ isLoading: true, deposits: null });
    await waitFor(() => expect(result.current.deposits?.count).toBe(0));
    expect(result.current.isLoading).toBe(false);
  });

  it('shows a failure and reads again on request', async () => {
    answer({ data: null, error: new Error('no count') });
    const { result } = renderHook(() => useStartDateCheck('r1', '2026-10-01'), { wrapper: oneClient });
    await waitFor(() => expect(result.current).toMatchObject({ hasError: true, deposits: null }));
    answer({ data: { deposit_count: 1, deposit_total: 10 }, error: null });
    act(() => result.current.retry());
    await waitFor(() => expect(result.current).toMatchObject({ hasError: false, deposits: { count: 1 } }));
  });
});
