import type { ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { useLedgerHistory, useSaveTaxLine } from '@/hooks/useTaxPackage';

const { rpc, limit } = vi.hoisted(() => ({ rpc: vi.fn(), limit: vi.fn() }));
vi.mock('@/integrations/supabase/client', () => {
  const chain = { select: () => chain, eq: () => chain, order: () => chain, limit };
  return { supabase: { rpc, from: () => chain } };
});

it('reads the history again when the save ends during the first read', async () => {
  const event = (id: number) => ({ id, event_type: 'posted', new_values: null, old_values: null });
  let endFirstRead = (_: unknown) => {};
  limit.mockImplementationOnce(() => new Promise((resolve) => { endFirstRead = resolve; }))
    .mockResolvedValue({ data: [event(2), event(1)], error: null });
  rpc.mockResolvedValue({ error: null });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  const { result } = renderHook(() => ({ history: useLedgerHistory('r1'), save: useSaveTaxLine('r1') }), { wrapper });

  await waitFor(() => expect(limit).toHaveBeenCalledTimes(1));
  const old = { tax_line: '', tax_form: '', note: '' };
  await act(async () => {
    const save = result.current.save('a', { ...old, tax_line: 'Line 1' }, old);
    await new Promise((resolve) => setTimeout(resolve, 20));
    endFirstRead({ data: [event(1)], error: null });
    await save;
  });
  await waitFor(() => expect(result.current.history.data?.pages.flat().map((e) => e.id)).toEqual([2, 1]));
  expect(rpc).toHaveBeenCalledWith('set_tax_line', { p_restaurant_id: 'r1', p_account_id: 'a', p_tax_line: 'Line 1', p_tax_form: null, p_note: null });
});
