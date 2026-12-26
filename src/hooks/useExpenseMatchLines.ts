import { useQuery } from '@tanstack/react-query';

import { useDebouncedValue } from '@/hooks/useDebouncedValue';

import type { ExpenseMatchLine } from '@/types/pending-outflows';

import { supabase } from '@/integrations/supabase/client';

const SEARCH_DELAY_MS = 300;

interface UseExpenseMatchLinesOptions {
  restaurantId: string;
  pendingOutflowId: string;
  searchTerm: string;
  limit: number;
}

/** The bank lines that can match one expense. The server searches all the lines of the restaurant. */
export function useExpenseMatchLines({ restaurantId, pendingOutflowId, searchTerm, limit }: UseExpenseMatchLinesOptions) {
  const term = searchTerm.trim();
  const search = useDebouncedValue(term, SEARCH_DELAY_MS);

  const { data, isLoading, isError, isPlaceholderData, refetch } = useQuery({
    // The prefix makes each change of a bank line refresh the search.
    queryKey: ['bank-transactions', restaurantId, 'expense-match-lines', pendingOutflowId, search, limit],
    queryFn: async () => {
      const { data: lines, error } = await supabase.rpc('search_expense_match_lines', {
        p_pending_outflow_id: pendingOutflowId,
        p_search: search,
        p_limit: limit,
      });
      if (error) throw error;
      return (lines ?? []) as ExpenseMatchLine[];
    },
    enabled: !!restaurantId && !!pendingOutflowId,
    staleTime: 30000,
    refetchOnWindowFocus: true,
    // Keep the list while a new search runs, but only for the same expense.
    placeholderData: (previous, previousQuery) =>
      previousQuery?.queryKey[3] === pendingOutflowId ? previous : undefined,
  });

  return {
    lines: data,
    totalCount: data?.[0]?.total_count ?? 0,
    isLoading,
    isError,
    /** The list still shows the previous search. */
    isUpdating: isPlaceholderData || search !== term,
    refetch,
  };
}
