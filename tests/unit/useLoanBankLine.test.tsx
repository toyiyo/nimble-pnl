import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useLoanBankLine } from '@/hooks/useLoans';

const state = vi.hoisted(() => ({ answer: {} as { data: unknown; error: unknown }, eq: [] as unknown[][] }));

vi.mock('@/integrations/supabase/client', () => {
  const builder = {
    select: () => builder,
    eq: (...args: unknown[]) => { state.eq.push(args); return builder; },
    maybeSingle: () => Promise.resolve(state.answer),
  };
  return { supabase: { from: () => builder } };
});

const read = (lineId: string | null) => renderHook(() => useLoanBankLine('r1', lineId), {
  wrapper: ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{children}</QueryClientProvider>
  ),
});

describe('useLoanBankLine', () => {
  beforeEach(() => { state.eq.length = 0; });

  it('uses the merchant as the lender, and reads only this restaurant', async () => {
    state.answer = { data: { amount: -1600, description: 'PMT 0042', merchant_name: 'Test Lender' }, error: null };
    const { result } = read('t1');
    await waitFor(() => expect(result.current.data).toEqual({ lender: 'Test Lender', payment: 1600, bankText: '' }));
    expect(state.eq).toEqual([['restaurant_id', 'r1'], ['id', 't1']]);
  });

  it('keeps the text of a line with no merchant', async () => {
    state.answer = { data: { amount: -1600, description: 'PMT 0042', merchant_name: null }, error: null };
    const { result } = read('t1');
    await waitFor(() => expect(result.current.data).toEqual({ lender: '', payment: 1600, bankText: 'PMT 0042' }));
  });

  it('gives null for a line that is not there, and the error of a failed read', async () => {
    state.answer = { data: null, error: null };
    const missing = read('t1');
    await waitFor(() => expect(missing.result.current.data).toBeNull());
    state.answer = { data: null, error: new Error('no answer') };
    const failed = read('t1');
    await waitFor(() => expect(failed.result.current.error?.message).toBe('no answer'));
  });

  it('asks for nothing without a line', () => {
    expect(read(null).result.current.fetchStatus).toBe('idle');
  });
});
