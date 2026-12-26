import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';

import { supabase } from '@/integrations/supabase/client';
import { invalidateBankLedgerQueries } from '@/lib/bankLedgerQueries';
import { runRepairParts, type RepairPart } from '@/lib/runRepairParts';

export interface ClearingRepairPreview {
  token: string;
  pair_count: number;
  pair_total: number;
  single_count: number;
  closed_month_count: number;
  review_count: number;
  accounts: Array<{ account_code: string; account_name: string; is_active: boolean; balance: number }>;
  rows: Array<{
    journal_entry_id: string;
    bank_name: string | null;
    entry_date: string;
    description: string;
    amount: number;
    status: 'pair' | 'single' | 'closed_month' | 'review';
  }>;
}

export function useTransferClearingPreview(restaurantId: string | null | undefined, enabled: boolean) {
  return useQuery({
    queryKey: ['transfer-clearing-repair', restaurantId],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('preview_transfer_clearing_repair', { p_restaurant_id: restaurantId! });
      if (error) throw error;
      return data as unknown as ClearingRepairPreview;
    },
    enabled: !!restaurantId && enabled,
    // The token must match the books, so the preview is never old.
    staleTime: 0,
  });
}

export function useTransferClearingMutations(restaurantId: string) {
  const queryClient = useQueryClient();
  const onSettled = () => invalidateBankLedgerQueries(queryClient);

  const apply = useMutation({
    mutationFn: (previewToken: string) =>
      runRepairParts(previewToken, async (token) => {
        const { data, error } = await supabase.rpc('apply_transfer_clearing_repair', {
          p_restaurant_id: restaurantId,
          p_preview_token: token,
          p_confirm: true,
        });
        if (error) throw error;
        return data as unknown as RepairPart;
      }),
    onSuccess: (total) => toast.success(`${total} transfers recorded`),
    onError: (error: Error) => toast.error('The change is not complete', { description: error.message }),
    onSettled,
  });

  const stop = useMutation({
    mutationFn: async () => {
      const { error } = await supabase.rpc('stop_transfer_clearing', { p_restaurant_id: restaurantId, p_confirm: true });
      if (error) throw error;
    },
    onSuccess: () => toast.success('The old transfer accounts are not in use now'),
    onError: (error: Error) => toast.error('The accounts did not change', { description: error.message }),
    onSettled,
  });

  return { apply, stop };
}
