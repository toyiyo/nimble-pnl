import { describe, it, expect, vi, beforeEach } from 'vitest';
import React from 'react';
import { renderHook, waitFor, act } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { toast } from 'sonner';

import { useCheckBankAccounts } from '../../src/hooks/useCheckBankAccounts';
import type { CheckBankAccount } from '../../src/hooks/useCheckBankAccounts';
import { createQueryWrapper } from './helpers/queryWrapper';

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

const mockSupabase = vi.hoisted(() => ({
  from: vi.fn(),
  rpc: vi.fn(),
}));

vi.mock('@/integrations/supabase/client', () => ({
  supabase: mockSupabase,
}));

vi.mock('@/contexts/RestaurantContext', () => ({
  useRestaurantContext: () => ({
    selectedRestaurant: { restaurant_id: 'rest-123' },
  }),
}));

vi.mock('sonner', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}));

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function createWrapper() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: 0 },
      mutations: { retry: false },
    },
  });

  return function Wrapper({ children }: { children: React.ReactNode }) {
    return React.createElement(QueryClientProvider, { client: queryClient }, children);
  };
}

let mockFromChain: Record<string, ReturnType<typeof vi.fn>>;

/**
 * The query chain calls .order() twice: once for is_default, once for account_name.
 * The first call must return `this` (the chain), the second resolves with data.
 * We use a counter so the last .order() call of each fetch resolves the promise.
 * Each item of `refetchData` is the data of one more fetch, in order.
 */
function setupOrderChain(
  data: unknown[] | null,
  error: Error | null = null,
  refetchData: (unknown[] | null)[] = [],
) {
  const fetchData = [data, ...refetchData];
  let orderCallCount = 0;
  mockFromChain.order.mockImplementation(() => {
    orderCallCount++;
    if (orderCallCount % 2 === 0) {
      // Last .order() call of a fetch — resolve with the data of that fetch
      const fetchIndex = Math.min(orderCallCount / 2, fetchData.length) - 1;
      return Promise.resolve({ data: fetchData[fetchIndex], error });
    }
    // First call — return chain for continued chaining
    return mockFromChain;
  });
}

beforeEach(() => {
  vi.clearAllMocks();

  mockFromChain = {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    order: vi.fn().mockReturnThis(),
    insert: vi.fn().mockReturnThis(),
    update: vi.fn().mockReturnThis(),
    delete: vi.fn().mockReturnThis(),
    single: vi.fn().mockResolvedValue({ data: { id: 'acc-1', account_name: 'Main' }, error: null }),
  };

  mockSupabase.from.mockReturnValue(mockFromChain);

  // Default: query returns empty array
  setupOrderChain([]);
});

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('useCheckBankAccounts', () => {
  describe('query', () => {
    it('fetches active accounts for the restaurant, ordered by default first', async () => {
      const mockAccounts = [
        {
          id: 'acc-1',
          restaurant_id: 'rest-123',
          account_name: 'Main Account',
          bank_name: 'Chase',
          connected_bank_id: null,
          next_check_number: 1001,
          is_default: true,
          is_active: true,
          created_at: '2026-01-01',
          updated_at: '2026-01-01',
        },
        {
          id: 'acc-2',
          restaurant_id: 'rest-123',
          account_name: 'Payroll',
          bank_name: 'Wells Fargo',
          connected_bank_id: null,
          next_check_number: 5001,
          is_default: false,
          is_active: true,
          created_at: '2026-01-01',
          updated_at: '2026-01-01',
        },
      ];
      setupOrderChain(mockAccounts);

      const { result } = renderHook(() => useCheckBankAccounts(), {
        wrapper: createWrapper(),
      });

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
      });

      expect(result.current.accounts).toEqual(mockAccounts);
      expect(result.current.error).toBeNull();
      expect(mockSupabase.from).toHaveBeenCalledWith('check_bank_accounts');
      // Verify it filters by restaurant_id and is_active
      expect(mockFromChain.eq).toHaveBeenCalledWith('restaurant_id', 'rest-123');
      expect(mockFromChain.eq).toHaveBeenCalledWith('is_active', true);
    });

    it('returns empty array when no accounts exist', async () => {
      setupOrderChain([]);

      const { result } = renderHook(() => useCheckBankAccounts(), {
        wrapper: createWrapper(),
      });

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
      });

      expect(result.current.accounts).toEqual([]);
    });

    it('handles query errors', async () => {
      const mockError = new Error('Database error');
      setupOrderChain(null, mockError);

      const { result } = renderHook(() => useCheckBankAccounts(), {
        wrapper: createWrapper(),
      });

      await waitFor(() => {
        expect(result.current.error).toBeTruthy();
      });
    });
  });

  describe('saveAccount mutation', () => {
    it('inserts a new account when no id is provided', async () => {
      const savedData = {
        id: 'acc-new',
        restaurant_id: 'rest-123',
        account_name: 'New Account',
        bank_name: 'Chase',
        next_check_number: 1001,
        is_default: false,
        is_active: true,
      };
      mockFromChain.single.mockResolvedValue({ data: savedData, error: null });

      const { result } = renderHook(() => useCheckBankAccounts(), {
        wrapper: createWrapper(),
      });

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
      });

      await act(async () => {
        await result.current.saveAccount.mutateAsync({
          account_name: 'New Account',
          bank_name: 'Chase',
        });
      });

      expect(mockFromChain.insert).toHaveBeenCalledWith(
        expect.objectContaining({
          restaurant_id: 'rest-123',
          account_name: 'New Account',
          bank_name: 'Chase',
        }),
      );
      // Should NOT call update
      expect(mockFromChain.update).not.toHaveBeenCalled();
    });

    it('updates an existing account when id is provided', async () => {
      const savedData = {
        id: 'acc-1',
        restaurant_id: 'rest-123',
        account_name: 'Updated Account',
        bank_name: 'Chase',
        next_check_number: 1001,
        is_default: true,
        is_active: true,
      };
      mockFromChain.single.mockResolvedValue({ data: savedData, error: null });

      const { result } = renderHook(() => useCheckBankAccounts(), {
        wrapper: createWrapper(),
      });

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
      });

      await act(async () => {
        await result.current.saveAccount.mutateAsync({
          id: 'acc-1',
          account_name: 'Updated Account',
        });
      });

      expect(mockFromChain.update).toHaveBeenCalledWith(
        expect.objectContaining({
          account_name: 'Updated Account',
        }),
      );
      // Should NOT call insert
      expect(mockFromChain.insert).not.toHaveBeenCalled();
    });

    it('handles save errors', async () => {
      const mockError = new Error('Insert failed');
      mockFromChain.single.mockResolvedValue({ data: null, error: mockError });

      const { result } = renderHook(() => useCheckBankAccounts(), {
        wrapper: createWrapper(),
      });

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
      });

      await expect(
        act(() =>
          result.current.saveAccount.mutateAsync({
            account_name: 'Bad Account',
          }),
        ),
      ).rejects.toThrow();
    });
  });

  describe('deleteAccount mutation', () => {
    it('soft-deletes an account by setting is_active and is_default to false', async () => {
      // Fresh-read: .select().eq().eq().single() returns non-default account
      mockFromChain.single.mockResolvedValue({ data: { is_default: false }, error: null });
      // Soft-delete: .update().eq('id').eq('restaurant_id') resolves
      const updateEq2 = vi.fn().mockResolvedValue({ error: null });
      const updateEq1 = vi.fn().mockReturnValue({ eq: updateEq2 });
      mockFromChain.update.mockReturnValue({ eq: updateEq1 });

      const { result } = renderHook(() => useCheckBankAccounts(), {
        wrapper: createWrapper(),
      });

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
      });

      await act(async () => {
        await result.current.deleteAccount.mutateAsync('acc-1');
      });

      expect(mockFromChain.update).toHaveBeenCalledWith({ is_active: false, is_default: false });
      expect(updateEq1).toHaveBeenCalledWith('id', 'acc-1');
      expect(updateEq2).toHaveBeenCalledWith('restaurant_id', 'rest-123');
    });

    it('handles delete errors', async () => {
      // Fresh-read succeeds, but soft-delete fails
      mockFromChain.single.mockResolvedValue({ data: { is_default: false }, error: null });
      const updateEq2 = vi.fn().mockResolvedValue({ error: new Error('Delete failed') });
      const updateEq1 = vi.fn().mockReturnValue({ eq: updateEq2 });
      mockFromChain.update.mockReturnValue({ eq: updateEq1 });

      const { result } = renderHook(() => useCheckBankAccounts(), {
        wrapper: createWrapper(),
      });

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
      });

      await expect(
        act(() => result.current.deleteAccount.mutateAsync('acc-1')),
      ).rejects.toThrow();
    });

    it('soft-deletes and promotes no other account when the fresh read finds no row', async () => {
      // Fresh-read: .single() finds no row. The hook ignores the error, so wasDefault is false.
      mockFromChain.single.mockResolvedValue({
        data: null,
        error: { code: 'PGRST116', message: 'JSON object requested, multiple (or no) rows returned' },
      });
      const updateEq2 = vi.fn().mockResolvedValue({ error: null });
      const updateEq1 = vi.fn().mockReturnValue({ eq: updateEq2 });
      mockFromChain.update.mockReturnValue({ eq: updateEq1 });

      const { result } = renderHook(() => useCheckBankAccounts(), {
        wrapper: createWrapper(),
      });

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
      });

      await act(async () => {
        await result.current.deleteAccount.mutateAsync('acc-missing');
      });

      expect(mockFromChain.select).toHaveBeenCalledWith('is_default');
      expect(mockFromChain.eq).toHaveBeenCalledWith('id', 'acc-missing');
      // Only the soft-delete update runs. The promotion query and update do not run.
      expect(mockFromChain.update).toHaveBeenCalledTimes(1);
      expect(mockFromChain.update).toHaveBeenCalledWith({ is_active: false, is_default: false });
      expect(updateEq1).toHaveBeenCalledWith('id', 'acc-missing');
      expect(updateEq2).toHaveBeenCalledWith('restaurant_id', 'rest-123');
      expect(mockFromChain.select).not.toHaveBeenCalledWith('id');
      expect(toast.success).toHaveBeenCalledWith('Bank account removed');
    });
  });

  describe('claimCheckNumbers mutation', () => {
    it('calls RPC with accountId and count, returns start number', async () => {
      mockSupabase.rpc.mockResolvedValue({ data: 1001, error: null });

      const { result } = renderHook(() => useCheckBankAccounts(), {
        wrapper: createWrapper(),
      });

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
      });

      let startNumber: number | undefined;
      await act(async () => {
        startNumber = await result.current.claimCheckNumbers.mutateAsync({
          accountId: 'acc-1',
          count: 3,
        });
      });

      expect(startNumber).toBe(1001);
      expect(mockSupabase.rpc).toHaveBeenCalledWith('claim_check_numbers_for_account', {
        p_account_id: 'acc-1',
        p_count: 3,
      });
    });

    it('throws on RPC error', async () => {
      mockSupabase.rpc.mockResolvedValue({ data: null, error: new Error('RPC failed') });

      const { result } = renderHook(() => useCheckBankAccounts(), {
        wrapper: createWrapper(),
      });

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
      });

      await expect(
        act(() =>
          result.current.claimCheckNumbers.mutateAsync({
            accountId: 'acc-1',
            count: 1,
          }),
        ),
      ).rejects.toThrow();
    });

    it('throws when RPC returns non-number data', async () => {
      mockSupabase.rpc.mockResolvedValue({ data: null, error: null });

      const { result } = renderHook(() => useCheckBankAccounts(), {
        wrapper: createWrapper(),
      });

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
      });

      await expect(
        act(() =>
          result.current.claimCheckNumbers.mutateAsync({
            accountId: 'acc-1',
            count: 1,
          }),
        ),
      ).rejects.toThrow('Failed to claim check numbers');
    });
  });

  describe('defaultAccount', () => {
    it('returns the is_default account', async () => {
      const mockAccounts = [
        { id: 'acc-1', account_name: 'Main', is_default: true, is_active: true },
        { id: 'acc-2', account_name: 'Payroll', is_default: false, is_active: true },
      ];
      setupOrderChain(mockAccounts);

      const { result } = renderHook(() => useCheckBankAccounts(), {
        wrapper: createWrapper(),
      });

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
      });

      expect(result.current.defaultAccount).toEqual(
        expect.objectContaining({ id: 'acc-1', is_default: true }),
      );
    });

    it('returns the first account if none is marked default', async () => {
      const mockAccounts = [
        { id: 'acc-2', account_name: 'Payroll', is_default: false, is_active: true },
        { id: 'acc-3', account_name: 'Savings', is_default: false, is_active: true },
      ];
      setupOrderChain(mockAccounts);

      const { result } = renderHook(() => useCheckBankAccounts(), {
        wrapper: createWrapper(),
      });

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
      });

      expect(result.current.defaultAccount).toEqual(
        expect.objectContaining({ id: 'acc-2' }),
      );
    });

    it('returns null when accounts list is empty', async () => {
      setupOrderChain([]);

      const { result } = renderHook(() => useCheckBankAccounts(), {
        wrapper: createWrapper(),
      });

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
      });

      expect(result.current.defaultAccount).toBeNull();
    });
  });

  describe('saveAccountSecrets', () => {
    it('calls set_check_bank_account_secrets RPC with correct args', async () => {
      mockSupabase.rpc.mockResolvedValue({ data: null, error: null });

      const { result } = renderHook(() => useCheckBankAccounts(), {
        wrapper: createWrapper(),
      });
      await waitFor(() => expect(result.current.isLoading).toBe(false));

      await result.current.saveAccountSecrets.mutateAsync({
        id: 'abc-123',
        routing: '111000614',
        account: '2907959096',
      });

      expect(mockSupabase.rpc).toHaveBeenCalledWith('set_check_bank_account_secrets', {
        p_id: 'abc-123',
        p_routing: '111000614',
        p_account: '2907959096',
      });
    });

    it('throws when the RPC returns an error', async () => {
      mockSupabase.rpc.mockResolvedValue({
        data: null,
        error: { message: 'Routing number must be exactly 9 digits' },
      });

      const { result } = renderHook(() => useCheckBankAccounts(), {
        wrapper: createWrapper(),
      });
      await waitFor(() => expect(result.current.isLoading).toBe(false));

      await expect(
        result.current.saveAccountSecrets.mutateAsync({
          id: 'abc-123', routing: '12345', account: '1234',
        })
      ).rejects.toThrow(/Routing number/);
    });
  });

  describe('fetchAccountSecrets', () => {
    it('returns plaintext routing + account on success', async () => {
      mockSupabase.rpc.mockResolvedValue({
        data: [{ routing_number: '111000614', account_number: '2907959096' }],
        error: null,
      });

      const { result } = renderHook(() => useCheckBankAccounts(), {
        wrapper: createWrapper(),
      });
      await waitFor(() => expect(result.current.isLoading).toBe(false));

      const secrets = await result.current.fetchAccountSecrets('abc-123');
      expect(mockSupabase.rpc).toHaveBeenCalledWith('get_check_bank_account_secrets', { p_id: 'abc-123' });
      expect(secrets).toEqual({ routing_number: '111000614', account_number: '2907959096' });
    });

    it('returns null when the RPC returns no rows', async () => {
      mockSupabase.rpc.mockResolvedValue({ data: [], error: null });

      const { result } = renderHook(() => useCheckBankAccounts(), {
        wrapper: createWrapper(),
      });
      await waitFor(() => expect(result.current.isLoading).toBe(false));

      const secrets = await result.current.fetchAccountSecrets('abc-123');
      expect(secrets).toBeNull();
    });

    it('throws when the RPC returns an error', async () => {
      mockSupabase.rpc.mockResolvedValue({
        data: null,
        error: { message: 'Unauthorized' },
      });

      const { result } = renderHook(() => useCheckBankAccounts(), {
        wrapper: createWrapper(),
      });
      await waitFor(() => expect(result.current.isLoading).toBe(false));

      await expect(result.current.fetchAccountSecrets('abc-123')).rejects.toThrow(/Unauthorized/);
    });
  });
});

// ---------------------------------------------------------------------------
// Routing and secrets RPCs, and the auto-create effect
// ---------------------------------------------------------------------------

describe('useCheckBankAccounts routing and secrets RPCs', () => {
  describe('updateAccountRouting', () => {
    it('calls update_check_bank_account_routing and refreshes the restaurant accounts', async () => {
      mockSupabase.rpc.mockResolvedValue({ data: null, error: null });
      const { wrapper, queryClient } = createQueryWrapper();
      const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');

      const { result } = renderHook(() => useCheckBankAccounts(), { wrapper });
      await waitFor(() => expect(result.current.isLoading).toBe(false));

      await act(async () => {
        await result.current.updateAccountRouting.mutateAsync({
          id: 'acc-1',
          routing: '021000021',
        });
      });

      expect(mockSupabase.rpc).toHaveBeenCalledTimes(1);
      expect(mockSupabase.rpc).toHaveBeenCalledWith('update_check_bank_account_routing', {
        p_id: 'acc-1',
        p_routing: '021000021',
      });
      expect(invalidateSpy).toHaveBeenCalledWith({
        queryKey: ['check-bank-accounts', 'rest-123'],
      });
    });

    it('throws the RPC error message and does not refresh the accounts', async () => {
      mockSupabase.rpc.mockResolvedValue({
        data: null,
        error: { message: 'Routing number must be exactly 9 digits' },
      });
      const { wrapper, queryClient } = createQueryWrapper();
      const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');

      const { result } = renderHook(() => useCheckBankAccounts(), { wrapper });
      await waitFor(() => expect(result.current.isLoading).toBe(false));

      await expect(
        act(() =>
          result.current.updateAccountRouting.mutateAsync({ id: 'acc-1', routing: '0210' }),
        ),
      ).rejects.toThrow('Routing number must be exactly 9 digits');
      expect(invalidateSpy).not.toHaveBeenCalled();
    });
  });

  describe('clearAccountSecrets', () => {
    it('calls clear_check_bank_account_secrets and refreshes the restaurant accounts', async () => {
      mockSupabase.rpc.mockResolvedValue({ data: null, error: null });
      const { wrapper, queryClient } = createQueryWrapper();
      const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');

      const { result } = renderHook(() => useCheckBankAccounts(), { wrapper });
      await waitFor(() => expect(result.current.isLoading).toBe(false));

      await act(async () => {
        await result.current.clearAccountSecrets.mutateAsync({ id: 'acc-2' });
      });

      expect(mockSupabase.rpc).toHaveBeenCalledTimes(1);
      expect(mockSupabase.rpc).toHaveBeenCalledWith('clear_check_bank_account_secrets', {
        p_id: 'acc-2',
      });
      expect(invalidateSpy).toHaveBeenCalledWith({
        queryKey: ['check-bank-accounts', 'rest-123'],
      });
    });

    it('throws the RPC error message and does not refresh the accounts', async () => {
      mockSupabase.rpc.mockResolvedValue({
        data: null,
        error: { message: 'Unauthorized' },
      });
      const { wrapper, queryClient } = createQueryWrapper();
      const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');

      const { result } = renderHook(() => useCheckBankAccounts(), { wrapper });
      await waitFor(() => expect(result.current.isLoading).toBe(false));

      await expect(
        act(() => result.current.clearAccountSecrets.mutateAsync({ id: 'acc-2' })),
      ).rejects.toThrow('Unauthorized');
      expect(invalidateSpy).not.toHaveBeenCalled();
    });
  });
});

describe('useCheckBankAccounts auto-create from connected banks', () => {
  it('creates a default check account for a connected bank when the restaurant has none', async () => {
    const createdAccount: CheckBankAccount = {
      id: 'acc-auto-1',
      restaurant_id: 'rest-123',
      account_name: 'Chase',
      bank_name: 'Chase',
      connected_bank_id: 'bank-1',
      next_check_number: 1001,
      is_default: true,
      is_active: true,
      routing_number: null,
      account_number_last4: null,
      print_bank_info: false,
      created_at: '2026-01-15T00:00:00Z',
      updated_at: '2026-01-15T00:00:00Z',
    };

    // from('connected_banks').select(...).eq('restaurant_id').eq('status')
    const banksStatusEq = vi.fn().mockResolvedValue({
      data: [{ id: 'bank-1', institution_name: 'Chase' }],
      error: null,
    });
    const banksRestaurantEq = vi.fn().mockReturnValue({ eq: banksStatusEq });
    const banksSelect = vi.fn().mockReturnValue({ eq: banksRestaurantEq });
    mockSupabase.from.mockImplementation((table: string) =>
      table === 'connected_banks' ? { select: banksSelect } : mockFromChain,
    );

    // The first fetch returns no accounts. The refetch after the insert
    // returns the new account.
    setupOrderChain([], null, [[createdAccount]]);
    mockFromChain.single.mockResolvedValue({ data: createdAccount, error: null });

    // from('check_bank_accounts').update(...).eq('restaurant_id').eq('is_default')
    const unsetDefaultEq = vi.fn().mockResolvedValue({ error: null });
    const unsetRestaurantEq = vi.fn().mockReturnValue({ eq: unsetDefaultEq });
    mockFromChain.update.mockReturnValue({ eq: unsetRestaurantEq });

    const { result } = renderHook(() => useCheckBankAccounts(), {
      wrapper: createWrapper(),
    });

    await waitFor(() => expect(mockFromChain.insert).toHaveBeenCalledTimes(1));

    expect(banksSelect).toHaveBeenCalledWith('id, institution_name');
    expect(banksRestaurantEq).toHaveBeenCalledWith('restaurant_id', 'rest-123');
    expect(banksStatusEq).toHaveBeenCalledWith('status', 'connected');
    expect(mockFromChain.insert).toHaveBeenCalledWith({
      restaurant_id: 'rest-123',
      account_name: 'Chase',
      bank_name: 'Chase',
      connected_bank_id: 'bank-1',
      is_default: true,
    });
    // A new default account first clears the old default flag.
    expect(mockFromChain.update).toHaveBeenCalledWith({ is_default: false });
    expect(unsetRestaurantEq).toHaveBeenCalledWith('restaurant_id', 'rest-123');
    expect(unsetDefaultEq).toHaveBeenCalledWith('is_default', true);

    await waitFor(() => expect(result.current.accounts).toEqual([createdAccount]));
    expect(result.current.defaultAccount?.id).toBe('acc-auto-1');
  });
});
