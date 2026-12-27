import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';

import { useDebouncedValue } from '@/hooks/useDebouncedValue';

import type { ExpenseMatchLine } from '@/types/pending-outflows';

import { supabase } from '@/integrations/supabase/client';

const SEARCH_DELAY_MS = 300;
const PAGE_SIZE = 50;
// search_expense_match_lines gives at most this number of lines.
export const MAX_MATCH_LINES = 500;

interface UseExpenseMatchLinesOptions {
  restaurantId: string;
  pendingOutflowId: string;
  searchTerm: string;
}

/** The bank lines that can match one expense. The server searches all the lines of the restaurant. */
export function useExpenseMatchLines({ restaurantId, pendingOutflowId, searchTerm }: UseExpenseMatchLinesOptions) {
  const term = searchTerm.trim();
  const search = useDebouncedValue(term, SEARCH_DELAY_MS);

  // The larger limit belongs to one search. A new search starts at the first page.
  const [page, setPage] = useState({ search, limit: PAGE_SIZE });
  if (page.search !== search) setPage({ search, limit: PAGE_SIZE });
  const limit = page.search === search ? page.limit : PAGE_SIZE;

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
    // Index 3 of the query key above is the expense.
    placeholderData: (previous, previousQuery) =>
      previousQuery?.queryKey[3] === pendingOutflowId ? previous : undefined,
  });

  const totalCount = data?.[0]?.total_count ?? 0;

  return {
    lines: data,
    totalCount,
    /** The search text of the last request. */
    search,
    canShowMore: !!data && data.length < totalCount && limit < MAX_MATCH_LINES,
    showMore: () => setPage({ search, limit: Math.min(limit + PAGE_SIZE, MAX_MATCH_LINES) }),
    isLoading,
    isError: isError && !data,
    /** The last refresh failed. The lines stay, but a category or an amount can be old. */
    refreshFailed: isError && !!data,
    /** The list still shows the previous search. */
    isUpdating: isPlaceholderData || search !== term,
    refetch,
  };
}
