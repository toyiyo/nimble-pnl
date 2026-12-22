import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';

import { supabase } from '@/integrations/supabase/client';

import { parsePolicyFindings, type PolicyFinding } from '@/lib/shiftProtection';

/** The RPC accepts at most 200 trade ids (D2b). */
export const PICKUP_REFUSALS_MAX_IDS = 200;

export interface TradePickupRefusal {
  trade_id: string;
  employee_id: string;
  employee_name: string;
  reasons: PolicyFinding[];
  attempts: number;
  updated_at: string;
}

export type TradeRefusalsMap = Readonly<Record<string, readonly TradePickupRefusal[]>>;

const EMPTY_REFUSALS: TradeRefusalsMap = Object.freeze({});

/**
 * The last pickup refusals of each trade, for managers
 * (get_trade_pickup_refusals, D2b). One request loads the whole list.
 * Each trade's refusals are newest first.
 */
export function useTradePickupRefusals(
  restaurantId: string | null,
  tradeIds: readonly string[],
  perTrade = 5,
) {
  const sortedIds = useMemo(
    () => tradeIds.slice(0, PICKUP_REFUSALS_MAX_IDS).sort((a, b) => a.localeCompare(b)),
    [tradeIds],
  );
  const enabled = !!restaurantId && sortedIds.length > 0;

  const query = useQuery({
    queryKey: ['shift_trade_refusals', restaurantId, sortedIds],
    queryFn: async (): Promise<TradeRefusalsMap> => {
      const { data, error } = await supabase.rpc('get_trade_pickup_refusals', {
        p_trade_ids: sortedIds,
        p_per_trade: perTrade,
      });
      if (error) throw error;
      const map: Record<string, TradePickupRefusal[]> = {};
      for (const row of data ?? []) {
        const refusal: TradePickupRefusal = {
          ...row,
          reasons: parsePolicyFindings(row.reasons),
        };
        const list = map[row.trade_id] ?? [];
        list.push(refusal);
        map[row.trade_id] = list;
      }
      for (const list of Object.values(map)) {
        list.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
      }
      return map;
    },
    enabled,
    staleTime: 30000,
    refetchOnWindowFocus: true,
  });

  return {
    refusalsByTrade: enabled ? (query.data ?? EMPTY_REFUSALS) : EMPTY_REFUSALS,
    isLoading: enabled && query.isLoading,
    error: enabled ? query.error : null,
    refetch: query.refetch,
  };
}
