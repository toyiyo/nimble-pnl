import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';

const { rpc, from, toast } = vi.hoisted(() => ({ rpc: vi.fn(), from: vi.fn(), toast: vi.fn() }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { rpc, from } }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast }) }));

import { usePosSalesDays, useSalesPostingActions } from '@/hooks/useSalesPosting';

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

  it('confirms the match of one deposit and returns its status', async () => {
    rpc.mockResolvedValue({ data: 'posted', error: null });
    const { result } = renderHook(() => useSalesPostingActions('r1'), { wrapper });
    act(() => result.current.confirmDepositMatch.mutate('t1'));
    await waitFor(() => expect(result.current.confirmDepositMatch.data).toBe('posted'));
    expect(rpc).toHaveBeenCalledWith('confirm_card_deposit_match', { p_restaurant_id: 'r1', p_transaction_id: 't1' });
  });
});
