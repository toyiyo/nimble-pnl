import { useQuery } from '@tanstack/react-query';

import { supabase } from '@/integrations/supabase/client';

export const HISTORY_PAGE_SIZE = 50;

/** One page of the history, newest first. `beforeId` is the last id of the page before. */
export function useLedgerHistory(restaurantId: string | undefined, beforeId: number | null, entityId?: string) {
  return useQuery({
    queryKey: ['ledger-history', restaurantId, entityId ?? null, beforeId],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('get_ledger_history', {
        p_restaurant_id: restaurantId!,
        p_limit: HISTORY_PAGE_SIZE + 1,
        ...(entityId ? { p_entity_id: entityId } : {}),
        ...(beforeId ? { p_before_id: beforeId } : {}),
      });
      if (error) throw error;
      const rows = data ?? [];
      return { rows: rows.slice(0, HISTORY_PAGE_SIZE), hasMore: rows.length > HISTORY_PAGE_SIZE };
    },
    enabled: !!restaurantId,
    staleTime: 30_000,
  });
}

export type LedgerHistoryRow = NonNullable<ReturnType<typeof useLedgerHistory>['data']>['rows'][number];
