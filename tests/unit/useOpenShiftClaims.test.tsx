import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, waitFor, act } from '@testing-library/react';

import { useClaimOpenShift, useOpenShiftClaims } from '@/hooks/useOpenShiftClaims';
import type { OpenShiftClaimWithJoins } from '@/hooks/useOpenShiftClaims';
import { createQueryWrapper } from './helpers/queryWrapper';

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

const mocks = vi.hoisted(() => ({
  from: vi.fn(),
  rpc: vi.fn(),
  toast: vi.fn(),
}));

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {
    from: mocks.from,
    rpc: mocks.rpc,
  },
}));

vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const CLAIMS_SELECT =
  '*, shift_template:shift_templates(name, start_time, end_time, position), employee:employees(name, position)';

const claimRow: OpenShiftClaimWithJoins = {
  id: 'claim-1',
  restaurant_id: 'rest-1',
  shift_template_id: 'tpl-1',
  shift_date: '2026-04-18',
  claimed_by_employee_id: 'emp-1',
  status: 'pending_approval',
  resulting_shift_id: null,
  reviewed_by: null,
  reviewed_at: null,
  created_at: '2026-04-11T10:00:00Z',
  updated_at: '2026-04-11T10:00:00Z',
  shift_template: { name: 'Lunch', start_time: '11:00:00', end_time: '15:00:00', position: 'Server' },
  employee: { name: 'Ana Ruiz', position: 'Server' },
};

interface ClaimsResult {
  data: OpenShiftClaimWithJoins[] | null;
  error: Error | null;
}

/**
 * from('open_shift_claims').select(...).eq('restaurant_id').order(...)
 * The hook awaits the .order() result, or adds one more .eq() for the
 * employee filter. A resolved promise with an `eq` method covers both paths.
 */
function mockClaimsQuery(result: ClaimsResult) {
  const employeeEq = vi.fn().mockResolvedValue(result);
  const order = vi.fn(() => Object.assign(Promise.resolve(result), { eq: employeeEq }));
  const restaurantEq = vi.fn().mockReturnValue({ order });
  const select = vi.fn().mockReturnValue({ eq: restaurantEq });
  mocks.from.mockReturnValue({ select });
  return { select, restaurantEq, order, employeeEq };
}

const claimParams = {
  restaurantId: 'rest-1',
  templateId: 'tpl-1',
  shiftDate: '2026-04-18',
  employeeId: 'emp-1',
};

beforeEach(() => {
  vi.clearAllMocks();
});

// ---------------------------------------------------------------------------
// useOpenShiftClaims
// ---------------------------------------------------------------------------

describe('useOpenShiftClaims', () => {
  it('loads the restaurant claims with template and employee joins, newest first', async () => {
    const { select, restaurantEq, order, employeeEq } = mockClaimsQuery({
      data: [claimRow],
      error: null,
    });
    const { wrapper } = createQueryWrapper();

    const { result } = renderHook(() => useOpenShiftClaims('rest-1'), { wrapper });

    await waitFor(() => expect(result.current.loading).toBe(false));

    expect(result.current.claims).toEqual([claimRow]);
    expect(result.current.error).toBeNull();
    expect(mocks.from).toHaveBeenCalledWith('open_shift_claims');
    expect(select).toHaveBeenCalledWith(CLAIMS_SELECT);
    expect(restaurantEq).toHaveBeenCalledWith('restaurant_id', 'rest-1');
    expect(order).toHaveBeenCalledWith('created_at', { ascending: false });
    expect(employeeEq).not.toHaveBeenCalled();
  });

  it('filters the claims to one employee when employeeId is given', async () => {
    const { restaurantEq, employeeEq } = mockClaimsQuery({ data: [claimRow], error: null });
    const { wrapper } = createQueryWrapper();

    const { result } = renderHook(() => useOpenShiftClaims('rest-1', 'emp-1'), { wrapper });

    await waitFor(() => expect(result.current.loading).toBe(false));

    expect(restaurantEq).toHaveBeenCalledWith('restaurant_id', 'rest-1');
    expect(employeeEq).toHaveBeenCalledTimes(1);
    expect(employeeEq).toHaveBeenCalledWith('claimed_by_employee_id', 'emp-1');
    expect(result.current.claims).toEqual([claimRow]);
  });

  it('exposes the query error and returns no claims', async () => {
    const queryError = new Error('permission denied for table open_shift_claims');
    mockClaimsQuery({ data: null, error: queryError });
    const { wrapper } = createQueryWrapper();

    const { result } = renderHook(() => useOpenShiftClaims('rest-1'), { wrapper });

    await waitFor(() => expect(result.current.error).toBe(queryError));
    expect(result.current.claims).toEqual([]);
  });

  it('returns an empty list when the restaurant has no claims', async () => {
    mockClaimsQuery({ data: [], error: null });
    const { wrapper } = createQueryWrapper();

    const { result } = renderHook(() => useOpenShiftClaims('rest-1'), { wrapper });

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(mocks.from).toHaveBeenCalledWith('open_shift_claims');
    expect(result.current.claims).toEqual([]);
    expect(result.current.error).toBeNull();
  });

  it('sends no query when restaurantId is null', () => {
    const { wrapper } = createQueryWrapper();

    const { result } = renderHook(() => useOpenShiftClaims(null), { wrapper });

    expect(mocks.from).not.toHaveBeenCalled();
    expect(result.current.loading).toBe(false);
    expect(result.current.claims).toEqual([]);
    expect(result.current.error).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// useClaimOpenShift
// ---------------------------------------------------------------------------

describe('useClaimOpenShift', () => {
  it('calls claim_open_shift with the shift details and refreshes the shift queries', async () => {
    const rpcResult = {
      success: true,
      status: 'pending_approval',
      message: 'Your manager will review the claim.',
    };
    mocks.rpc.mockResolvedValue({ data: rpcResult, error: null });
    const { wrapper, queryClient } = createQueryWrapper();
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');

    const { result } = renderHook(() => useClaimOpenShift(), { wrapper });

    let returned: unknown;
    await act(async () => {
      returned = await result.current.mutateAsync(claimParams);
    });

    expect(returned).toEqual(rpcResult);
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
    expect(mocks.rpc).toHaveBeenCalledWith('claim_open_shift', {
      p_restaurant_id: 'rest-1',
      p_template_id: 'tpl-1',
      p_shift_date: '2026-04-18',
      p_employee_id: 'emp-1',
    });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['open_shifts'] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['open_shift_claims'] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['shifts'] });
    expect(mocks.toast).toHaveBeenCalledWith({
      title: 'Claim submitted',
      description: 'Your manager will review the claim.',
    });
  });

  it('shows "Shift claimed!" when the claim needs no approval', async () => {
    mocks.rpc.mockResolvedValue({
      data: { success: true, status: 'approved', message: 'The shift is yours.' },
      error: null,
    });
    const { wrapper } = createQueryWrapper();

    const { result } = renderHook(() => useClaimOpenShift(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync(claimParams);
    });

    expect(mocks.toast).toHaveBeenCalledWith({
      title: 'Shift claimed!',
      description: 'The shift is yours.',
    });
  });

  it('rejects with the RPC error text and does not refresh the shift queries', async () => {
    mocks.rpc.mockResolvedValue({
      data: { success: false, error: 'No open spots available' },
      error: null,
    });
    const { wrapper, queryClient } = createQueryWrapper();
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');

    const { result } = renderHook(() => useClaimOpenShift(), { wrapper });

    await expect(
      act(() => result.current.mutateAsync(claimParams)),
    ).rejects.toThrow('No open spots available');

    await waitFor(() =>
      expect(mocks.toast).toHaveBeenCalledWith({
        title: 'Cannot claim shift',
        description: 'No open spots available',
        variant: 'destructive',
      }),
    );
    expect(mocks.toast).toHaveBeenCalledTimes(1);
    expect(invalidateSpy).not.toHaveBeenCalled();
  });
});
