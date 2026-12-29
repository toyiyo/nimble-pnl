import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const { rpc } = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { rpc } }));

import { useExpenseMatchLines } from '@/hooks/useExpenseMatchLines';

const base = { restaurantId: 'rest-1', pendingOutflowId: 'expense-1', searchTerm: '' };

function setup() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return { client, ...renderHook((props) => useExpenseMatchLines(props), { wrapper, initialProps: base }) };
}

beforeEach(() => {
  rpc.mockReset().mockResolvedValue({ data: [{ bank_transaction_id: 'a', total_count: 7 }], error: null });
});

describe('useExpenseMatchLines', () => {
  it('returns the lines and the total', async () => {
    const { result } = setup();
    await waitFor(() => expect(result.current.lines).toHaveLength(1));
    expect(result.current.totalCount).toBe(7);
    expect(result.current.isUpdating).toBe(false);
  });

  it('keeps the lines for a new limit, but not for a different expense', async () => {
    const { result, rerender } = setup();
    await waitFor(() => expect(result.current.lines).toHaveLength(1));

    rpc.mockReturnValue(new Promise(() => {}));
    act(() => result.current.showMore());
    expect(result.current.lines).toHaveLength(1);
    expect(result.current.isUpdating).toBe(true);

    rerender({ ...base, pendingOutflowId: 'expense-2' });
    expect(result.current.lines).toBeUndefined();
  });

  it('starts a new search at the first page, with one request', async () => {
    const { result, rerender } = setup();
    await waitFor(() => expect(result.current.canShowMore).toBe(true));
    act(() => result.current.showMore());
    await waitFor(() => expect(rpc).toHaveBeenLastCalledWith('search_expense_match_lines', expect.objectContaining({ p_limit: 100 })));

    rerender({ ...base, searchTerm: 'harbor' });
    await waitFor(() => expect(result.current.search).toBe('harbor'));
    expect(rpc).toHaveBeenCalledTimes(3);
    expect(rpc).toHaveBeenLastCalledWith('search_expense_match_lines', expect.objectContaining({ p_search: 'harbor', p_limit: 50 }));
  });

  it('starts at the first page when the person returns to an expanded search', async () => {
    rpc.mockImplementation(async (_name: string, args: { p_limit: number }) => ({
      data: [{ bank_transaction_id: `limit-${args.p_limit}`, total_count: 300 }], error: null,
    }));
    const { result, rerender } = setup();
    await waitFor(() => expect(result.current.lines?.[0].bank_transaction_id).toBe('limit-50'));
    act(() => result.current.showMore());
    await waitFor(() => expect(result.current.lines?.[0].bank_transaction_id).toBe('limit-100'));

    rerender({ ...base, searchTerm: 'harbor' });
    await waitFor(() => expect(result.current.search).toBe('harbor'));
    rerender({ ...base, searchTerm: '' });
    await waitFor(() => expect(result.current.search).toBe(''));
    expect(result.current.lines?.[0].bank_transaction_id).toBe('limit-50');
  });

  it('keeps the lines when a refresh fails', async () => {
    const { client, result } = setup();
    await waitFor(() => expect(result.current.lines).toHaveLength(1));
    rpc.mockResolvedValue({ data: null, error: new Error('offline') });
    await act(() => client.invalidateQueries({ queryKey: ['bank-transactions'] }));
    await waitFor(() => expect(result.current.refreshFailed).toBe(true));
    expect(result.current.lines).toHaveLength(1);
    expect(result.current.isError).toBe(false);
  });

  it('reads again when a bank line changes', async () => {
    const { client, result } = setup();
    await waitFor(() => expect(result.current.lines).toHaveLength(1));
    await client.invalidateQueries({ queryKey: ['bank-transactions'] });
    expect(rpc).toHaveBeenCalledTimes(2);
  });
});
