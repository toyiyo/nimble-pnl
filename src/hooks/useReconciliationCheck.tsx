import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';

interface ReconciliationCheck {
  has_violation: boolean;
  message?: string;
  boundary_date?: string;
  earliest_transaction_date?: string;
  older_transactions_sum?: number;
  adjustment_needed?: number;
  current_opening_balance?: number;
  new_opening_balance?: number;
}

export const useReconciliationCheck = (restaurantId: string | undefined) => {
  // Check for reconciliation violations
  const checkQuery = useQuery({
    queryKey: ['reconciliation-check', restaurantId],
    queryFn: async () => {
      if (!restaurantId) throw new Error('Restaurant ID required');
      
      const { data, error } = await supabase.rpc('check_reconciliation_boundary', {
        p_restaurant_id: restaurantId
      });

      if (error) throw error;
      return data as unknown as ReconciliationCheck;
    },
    enabled: !!restaurantId,
  });

  return {
    check: checkQuery.data,
    isChecking: checkQuery.isLoading,
  };
};
