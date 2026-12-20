/**
 * Unit tests: the shift trade gaps hooks (D8, D10).
 *
 * - useManagerCancelShiftTrade calls the RPC and the notifier, and invalidates.
 * - useTradePickupFindings uses a sorted, shared query key.
 * - useTradePickupRefusals groups the rows by trade, newest first.
 * - useMyTradeActivity selects cancel_reason and keeps the two cancel reasons.
 * - useAcceptShiftTrade lists every refusal reason and invalidates the findings.
 */

import React, { type ReactNode } from 'react';
import { renderHook, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import {
  invalidateShiftTradeQueries,
  useAcceptShiftTrade,
  useManagerCancelShiftTrade,
  useMyTradeActivity,
} from '@/hooks/useShiftTrades';
import { soonestTradeIds, useTradePickupFindings } from '@/hooks/useTradePickupFindings';
import { useTradePickupRefusals } from '@/hooks/useTradePickupRefusals';

const mockSupabase = vi.hoisted(() => ({
  from: vi.fn(),
  rpc: vi.fn(),
  functions: { invoke: vi.fn() },
}));
const mockToast = vi.hoisted(() => vi.fn());

vi.mock('@/integrations/supabase/client', () => ({ supabase: mockSupabase }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: mockToast }) }));

function makeClient() {
  return new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
}

function wrapperFor(client: QueryClient) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return React.createElement(QueryClientProvider, { client }, children);
  };
}

const BLOCK = { rule: 'position_mismatch', mode: 'block', message: 'You are not a Cook.' };
const WARN = { rule: 'weekly_overtime', mode: 'warn', message: 'This takes you to 44 hours.' };

describe('shift trade gaps hooks', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockSupabase.functions.invoke.mockResolvedValue({ data: null, error: null });
  });

  describe('invalidateShiftTradeQueries', () => {
    it('invalidates the pickup findings key', () => {
      const client = makeClient();
      const spy = vi.spyOn(client, 'invalidateQueries');
      invalidateShiftTradeQueries(client);
      expect(spy).toHaveBeenCalledWith({ queryKey: ['trade_pickup_findings'] });
    });
  });

  describe('useManagerCancelShiftTrade', () => {
    it('calls the RPC and the withdrawn notifier, invalidates and toasts', async () => {
      mockSupabase.rpc.mockResolvedValue({ data: { success: true }, error: null });
      const client = makeClient();
      const spy = vi.spyOn(client, 'invalidateQueries');
      const { result } = renderHook(() => useManagerCancelShiftTrade(), {
        wrapper: wrapperFor(client),
      });

      await result.current.mutateAsync({ tradeId: 'trade-1', managerNote: 'Covered' });

      expect(mockSupabase.rpc).toHaveBeenCalledWith('manager_cancel_shift_trade', {
        p_trade_id: 'trade-1',
        p_manager_note: 'Covered',
      });
      expect(mockSupabase.functions.invoke).toHaveBeenCalledWith(
        'send-shift-trade-notification',
        { body: { tradeId: 'trade-1', action: 'withdrawn' } },
      );
      expect(spy).toHaveBeenCalledWith({ queryKey: ['shift_trades'] });
      expect(spy).toHaveBeenCalledWith({ queryKey: ['marketplace_trades'] });
      expect(mockToast).toHaveBeenCalledWith(expect.objectContaining({ title: 'Trade cancelled' }));
    });

    it('sends no note when the note is empty', async () => {
      mockSupabase.rpc.mockResolvedValue({ data: { success: true }, error: null });
      const { result } = renderHook(() => useManagerCancelShiftTrade(), {
        wrapper: wrapperFor(makeClient()),
      });

      await result.current.mutateAsync({ tradeId: 'trade-1', managerNote: '   ' });

      expect(mockSupabase.rpc).toHaveBeenCalledWith('manager_cancel_shift_trade', {
        p_trade_id: 'trade-1',
        p_manager_note: null,
      });
    });

    it('refreshes the trade lists after an error', async () => {
      mockSupabase.rpc.mockResolvedValue({
        data: { success: false, code: 'trade_not_open', error: 'Only an open trade can be cancelled.' },
        error: null,
      });
      const client = makeClient();
      const spy = vi.spyOn(client, 'invalidateQueries');
      const { result } = renderHook(() => useManagerCancelShiftTrade(), {
        wrapper: wrapperFor(client),
      });

      await expect(result.current.mutateAsync({ tradeId: 'trade-1' })).rejects.toThrow();
      expect(spy).toHaveBeenCalledWith({ queryKey: ['shift_trades'] });
      expect(spy).toHaveBeenCalledWith({ queryKey: ['marketplace_trades'] });
      // A cancel error changes only the manager lists.
      expect(spy).not.toHaveBeenCalledWith({ queryKey: ['my_trade_activity'] });
      expect(spy).not.toHaveBeenCalledWith({ queryKey: ['trade_pickup_findings'] });
    });

    it('toasts the RPC error and sends no notice', async () => {
      mockSupabase.rpc.mockResolvedValue({
        data: { success: false, code: 'trade_not_open', error: 'This trade is no longer open.' },
        error: null,
      });
      const { result } = renderHook(() => useManagerCancelShiftTrade(), {
        wrapper: wrapperFor(makeClient()),
      });

      await expect(result.current.mutateAsync({ tradeId: 'trade-1' })).rejects.toThrow(
        'This trade is no longer open.',
      );
      expect(mockSupabase.functions.invoke).not.toHaveBeenCalled();
      expect(mockToast).toHaveBeenCalledWith(
        expect.objectContaining({
          description: 'This trade is no longer open.',
          variant: 'destructive',
        }),
      );
    });
  });

  describe('useTradePickupFindings', () => {
    it('sends the sorted ids, keys on them, and maps the findings by trade', async () => {
      mockSupabase.rpc.mockResolvedValue({
        data: [{ trade_id: 'b', findings: [BLOCK, WARN] }],
        error: null,
      });
      const client = makeClient();
      const { result } = renderHook(
        () => useTradePickupFindings('rest-1', 'emp-1', ['c', 'a', 'b']),
        { wrapper: wrapperFor(client) },
      );

      await waitFor(() => expect(result.current.hasData).toBe(true));

      expect(mockSupabase.rpc).toHaveBeenCalledWith('get_my_trade_pickup_findings', {
        p_trade_ids: ['a', 'b', 'c'],
      });
      expect(result.current.findings).toEqual({ b: [BLOCK, WARN] });
      expect(
        client.getQueryData(['trade_pickup_findings', 'rest-1', 'emp-1', ['a', 'b', 'c']]),
      ).toBeDefined();
    });

    it('shares one request for the same ids in another order', async () => {
      mockSupabase.rpc.mockResolvedValue({ data: [], error: null });
      const client = makeClient();
      const wrapper = wrapperFor(client);
      const first = renderHook(() => useTradePickupFindings('rest-1', 'emp-1', ['b', 'a']), {
        wrapper,
      });
      await waitFor(() => expect(first.result.current.hasData).toBe(true));
      const second = renderHook(() => useTradePickupFindings('rest-1', 'emp-1', ['a', 'b']), {
        wrapper,
      });

      expect(second.result.current.hasData).toBe(true);
      expect(second.result.current.findings).toBe(first.result.current.findings);
      expect(mockSupabase.rpc).toHaveBeenCalledTimes(1);
    });

    it('sends at most 100 ids', async () => {
      mockSupabase.rpc.mockResolvedValue({ data: [], error: null });
      const ids = Array.from({ length: 120 }, (_, i) => `t${String(i).padStart(3, '0')}`);
      const { result } = renderHook(() => useTradePickupFindings('rest-1', 'emp-1', ids), {
        wrapper: wrapperFor(makeClient()),
      });

      await waitFor(() => expect(result.current.hasData).toBe(true));
      const sent = mockSupabase.rpc.mock.calls[0][1].p_trade_ids as string[];
      expect(sent).toHaveLength(100);
      expect(sent).toEqual(ids.slice(0, 100));
    });

    it('sends no request with no ids, no employee or no restaurant', () => {
      const wrapper = wrapperFor(makeClient());
      const noIds = renderHook(() => useTradePickupFindings('rest-1', 'emp-1', []), { wrapper });
      renderHook(() => useTradePickupFindings('rest-1', null, ['a']), { wrapper });
      renderHook(() => useTradePickupFindings(null, 'emp-1', ['a']), { wrapper });

      expect(mockSupabase.rpc).not.toHaveBeenCalled();
      expect(noIds.result.current.isLoading).toBe(false);
      expect(noIds.result.current.hasData).toBe(true);
      expect(noIds.result.current.findings).toEqual({});
    });

    it('reports the error and no data when the RPC fails', async () => {
      mockSupabase.rpc.mockResolvedValue({ data: null, error: new Error('boom') });
      const { result } = renderHook(() => useTradePickupFindings('rest-1', 'emp-1', ['a']), {
        wrapper: wrapperFor(makeClient()),
      });

      await waitFor(() => expect(result.current.error).toBeTruthy());
      expect(result.current.hasData).toBe(false);
    });
  });

  describe('soonestTradeIds', () => {
    it('orders the ids by shift start and caps the count', () => {
      const trades = [
        { id: 'late', offered_shift: { start_time: '2026-12-22T10:00:00Z' } },
        { id: 'early', offered_shift: { start_time: '2026-12-21T10:00:00Z' } },
        { id: 'mid', offered_shift: { start_time: '2026-12-21T18:00:00Z' } },
      ];
      expect(soonestTradeIds(trades)).toEqual(['early', 'mid', 'late']);
      expect(soonestTradeIds(trades, 2)).toEqual(['early', 'mid']);
    });
  });

  describe('useTradePickupRefusals', () => {
    it('calls the RPC once with the sorted ids and groups the rows newest first', async () => {
      mockSupabase.rpc.mockResolvedValue({
        data: [
          {
            trade_id: 't1',
            employee_id: 'e1',
            employee_name: 'Ana',
            reasons: [BLOCK],
            attempts: 1,
            updated_at: '2026-12-19T10:00:00Z',
          },
          {
            trade_id: 't1',
            employee_id: 'e2',
            employee_name: 'Ben',
            reasons: [BLOCK, WARN],
            attempts: 2,
            updated_at: '2026-12-20T10:00:00Z',
          },
        ],
        error: null,
      });
      const client = makeClient();
      const { result } = renderHook(() => useTradePickupRefusals('rest-1', ['t2', 't1']), {
        wrapper: wrapperFor(client),
      });

      await waitFor(() => expect(result.current.isLoading).toBe(false));

      expect(mockSupabase.rpc).toHaveBeenCalledTimes(1);
      expect(mockSupabase.rpc).toHaveBeenCalledWith('get_trade_pickup_refusals', {
        p_trade_ids: ['t1', 't2'],
        p_per_trade: 5,
      });
      expect(result.current.refusalsByTrade.t1.map((r) => r.employee_name)).toEqual(['Ben', 'Ana']);
      expect(result.current.refusalsByTrade.t1[0].reasons).toEqual([BLOCK, WARN]);
      expect(result.current.refusalsByTrade.t2).toBeUndefined();
      expect(client.getQueryData(['shift_trade_refusals', 'rest-1', ['t1', 't2']])).toBeDefined();
    });

    it('sends no request with no ids', () => {
      const { result } = renderHook(() => useTradePickupRefusals('rest-1', []), {
        wrapper: wrapperFor(makeClient()),
      });
      expect(mockSupabase.rpc).not.toHaveBeenCalled();
      expect(result.current.isLoading).toBe(false);
      expect(result.current.refusalsByTrade).toEqual({});
    });

    it('reports the error', async () => {
      mockSupabase.rpc.mockResolvedValue({ data: null, error: new Error('nope') });
      const { result } = renderHook(() => useTradePickupRefusals('rest-1', ['t1']), {
        wrapper: wrapperFor(makeClient()),
      });
      await waitFor(() => expect(result.current.error).toBeTruthy());
    });
  });

  describe('useMyTradeActivity', () => {
    it('selects cancel_reason and keeps the manager and reassign cancels', async () => {
      const builder = {
        select: vi.fn().mockReturnThis(),
        eq: vi.fn().mockReturnThis(),
        or: vi.fn().mockReturnThis(),
        order: vi.fn().mockResolvedValue({ data: [], error: null }),
      };
      mockSupabase.from.mockReturnValue(builder);
      const { result } = renderHook(() => useMyTradeActivity('rest-1', 'emp-1'), {
        wrapper: wrapperFor(makeClient()),
      });

      await waitFor(() => expect(result.current.loading).toBe(false));

      expect(builder.select.mock.calls[0][0]).toContain('cancel_reason');
      const filters = builder.or.mock.calls.map((c) => c[0] as string);
      expect(
        filters.some((f) =>
          f.includes('and(status.eq.cancelled,cancel_reason.in.(manager,shift_reassigned))'),
        ),
      ).toBe(true);
    });
  });

  describe('useAcceptShiftTrade refusal', () => {
    it('lists every reason in the toast and invalidates the findings', async () => {
      mockSupabase.rpc.mockResolvedValue({
        data: {
          success: false,
          code: 'pickup_refused',
          error: 'You cannot pick up this shift.',
          reasons: [BLOCK, WARN],
        },
        error: null,
      });
      const client = makeClient();
      const spy = vi.spyOn(client, 'invalidateQueries');
      const { result } = renderHook(() => useAcceptShiftTrade(), { wrapper: wrapperFor(client) });

      await expect(
        result.current.mutateAsync({ tradeId: 'trade-1', acceptingEmployeeId: 'emp-1' }),
      ).rejects.toThrow();

      expect(mockToast).toHaveBeenCalledTimes(1);
      const toastArg = mockToast.mock.calls[0][0] as { description: string; variant: string };
      expect(toastArg.variant).toBe('destructive');
      // The block reason comes first. The warn reason has a label.
      expect(toastArg.description).toBe(`${BLOCK.message} Warning: ${WARN.message}`);
      expect(spy).toHaveBeenCalledWith({ queryKey: ['trade_pickup_findings'] });
      expect(mockSupabase.functions.invoke).not.toHaveBeenCalled();
    });

    it('shows a warn reason once when the refusal has no block reason', async () => {
      mockSupabase.rpc.mockResolvedValue({
        data: {
          success: false,
          code: 'pickup_refused',
          error: 'You cannot pick up this shift.',
          reasons: [WARN],
        },
        error: null,
      });
      const { result } = renderHook(() => useAcceptShiftTrade(), {
        wrapper: wrapperFor(makeClient()),
      });

      await expect(
        result.current.mutateAsync({ tradeId: 'trade-1', acceptingEmployeeId: 'emp-1' }),
      ).rejects.toThrow();

      const toastArg = mockToast.mock.calls[0][0] as { description: string };
      expect(toastArg.description.split(WARN.message)).toHaveLength(2);
    });

    it('keeps the plain message for another error', async () => {
      mockSupabase.rpc.mockResolvedValue({
        data: { success: false, error: 'Trade is no longer open' },
        error: null,
      });
      const client = makeClient();
      const spy = vi.spyOn(client, 'invalidateQueries');
      const { result } = renderHook(() => useAcceptShiftTrade(), { wrapper: wrapperFor(client) });

      await expect(
        result.current.mutateAsync({ tradeId: 'trade-1', acceptingEmployeeId: 'emp-1' }),
      ).rejects.toThrow('Trade is no longer open');

      expect(mockToast).toHaveBeenCalledWith(
        expect.objectContaining({ description: 'Trade is no longer open' }),
      );
      expect(spy).not.toHaveBeenCalledWith({ queryKey: ['trade_pickup_findings'] });
    });
  });
});
