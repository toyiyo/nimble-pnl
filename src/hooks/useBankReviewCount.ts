import { useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';

import { usePermissions } from '@/hooks/usePermissions';
import { useToast } from '@/hooks/use-toast';

import { supabase } from '@/integrations/supabase/client';

/**
 * The number of bank transactions that wait for a review.
 *
 * Use this hook when a screen shows only the number. `useBankTransactions` also
 * loads the rows, and its exact count runs the access policy for each row.
 */
export function useBankReviewCount(restaurantId: string | null): number {
  const { toast } = useToast();
  const { hasCapability } = usePermissions();

  const { data, error } = useQuery({
    // The 'bank-transactions' prefix makes each bank change refresh the number.
    queryKey: ['bank-transactions', restaurantId, 'for-review-count'],
    queryFn: async () => {
      const { data: count, error: countError } = await supabase.rpc('count_bank_transactions_for_review', {
        p_restaurant_id: restaurantId!,
      });
      if (countError) throw countError;
      return count ?? 0;
    },
    enabled: !!restaurantId && hasCapability('view:transactions'),
    staleTime: 60000,
  });

  useEffect(() => {
    if (!error) return;
    toast({ title: 'Error fetching transactions', description: error.message, variant: 'destructive' });
  }, [error, toast]);

  return data ?? 0;
}
