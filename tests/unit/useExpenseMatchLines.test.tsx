import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const { rpc } = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { rpc } }));

import { useExpenseMatchLines } from '@/hooks/useExpenseMatchLines';

const base = { restaurantId: 'rest-1', pendingOutflowId: 'expense-1', searchTerm: '', limit: 50 };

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
    rerender({ ...base, limit: 100 });
    expect(result.current.lines).toHaveLength(1);
    expect(result.current.isUpdating).toBe(true);

    rerender({ ...base, pendingOutflowId: 'expense-2' });
    expect(result.current.lines).toBeUndefined();
  });

  it('reads again when a bank line changes', async () => {
    const { client, result } = setup();
    await waitFor(() => expect(result.current.lines).toHaveLength(1));
    await client.invalidateQueries({ queryKey: ['bank-transactions'] });
    expect(rpc).toHaveBeenCalledTimes(2);
  });
});
