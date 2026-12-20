import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';

import { supabase } from '@/integrations/supabase/client';

import type { PolicyFinding } from '@/lib/shiftProtection';

/** The RPC accepts at most 100 trade ids (D2c). */
export const PICKUP_FINDINGS_MAX_IDS = 100;

export type TradeFindingsMap = Readonly<Record<string, readonly PolicyFinding[]>>;

const EMPTY_FINDINGS: TradeFindingsMap = Object.freeze({});

/**
 * The ids of the trades whose shifts start first, at most `limit` ids.
 * The page, the Home card and the nav badge use this, so they send the
 * same ids and share one request.
 */
export function soonestTradeIds(
  trades: readonly { id: string; offered_shift?: { start_time: string } | null }[],
  limit = PICKUP_FINDINGS_MAX_IDS,
): string[] {
  return [...trades]
    .sort((a, b) =>
      (a.offered_shift?.start_time ?? '').localeCompare(b.offered_shift?.start_time ?? ''),
    )
    .slice(0, limit)
    .map((t) => t.id);
}

function toFindings(value: unknown): PolicyFinding[] {
  return Array.isArray(value) ? (value as PolicyFinding[]) : [];
}

/**
 * The server pickup findings of the caller for each open trade
 * (get_my_trade_pickup_findings, D2c). The RPC does not return the
 * deadline rule: the client checks it live with its own clock.
 *
 * The query key holds the sorted ids, so callers with the same trades
 * share one request. With no ids, the hook sends no request.
 */
export function useTradePickupFindings(
  restaurantId: string | null,
  employeeId: string | null,
  tradeIds: readonly string[],
) {
  const sortedIds = useMemo(
    () => [...tradeIds.slice(0, PICKUP_FINDINGS_MAX_IDS)].sort(),
    [tradeIds],
  );
  const enabled = !!restaurantId && !!employeeId && sortedIds.length > 0;

  const query = useQuery({
    queryKey: ['trade_pickup_findings', restaurantId, employeeId, sortedIds],
    queryFn: async (): Promise<TradeFindingsMap> => {
      const { data, error } = await supabase.rpc('get_my_trade_pickup_findings', {
        p_trade_ids: sortedIds,
      });
      if (error) throw error;
      const map: Record<string, PolicyFinding[]> = {};
      for (const row of data ?? []) {
        map[row.trade_id] = toFindings(row.findings);
      }
      return map;
    },
    enabled,
    staleTime: 30000,
    refetchOnWindowFocus: true,
  });

  return {
    findings: enabled ? (query.data ?? EMPTY_FINDINGS) : EMPTY_FINDINGS,
    isLoading: enabled && query.isLoading,
    error: enabled ? query.error : null,
    hasData: !enabled || query.data !== undefined,
    refetch: query.refetch,
  };
}
