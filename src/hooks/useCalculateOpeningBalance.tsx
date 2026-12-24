import { useMutation, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { toast } from 'sonner';

interface OpeningBalanceResult {
  opening_balance: number;
  current_balance: number;
  net_change: number;
  opening_date: string;
  journal_entry_id: string | null;
}

export const useCalculateOpeningBalance = () => {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (restaurantId: string) => {
      // The database calculates the amounts and posts the entry.
      const { data, error } = await supabase.rpc('set_opening_balance', {
        p_restaurant_id: restaurantId,
      });
      if (error) throw error;

      const result = data as unknown as OpeningBalanceResult;
      return {
        openingBalance: result.opening_balance,
        currentBankBalance: result.current_balance,
        netChange: result.net_change,
        openingDate: result.opening_date,
      };
    },
    onSuccess: (data) => {
      toast.success(
        `Opening balance calculated: ${new Intl.NumberFormat('en-US', { 
          style: 'currency', 
          currency: 'USD' 
        }).format(data.openingBalance)}`
      );
      queryClient.invalidateQueries({ queryKey: ['chart-of-accounts'] });
      queryClient.invalidateQueries({ queryKey: ['balance-sheet'] });
      queryClient.invalidateQueries({ queryKey: ['trial-balance'] });
    },
    onError: (error: Error) => {
      toast.error(`Failed to calculate opening balance: ${error.message}`);
    },
  });
};
