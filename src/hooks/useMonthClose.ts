import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';

import { supabase } from '@/integrations/supabase/client';

const fresh = { staleTime: 30_000, refetchOnWindowFocus: true } as const;

/** The complete months that can close or reopen, the latest first. */
export function useCloseMonths(restaurantId: string | undefined) {
  return useQuery({
    queryKey: ['close-months', restaurantId],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('get_close_months', { p_restaurant_id: restaurantId! });
      if (error) throw error;
      return data;
    },
    enabled: !!restaurantId,
    ...fresh,
  });
}

/** Six items for the month, and six for each earlier month that is open. */
export function useCloseChecklist(restaurantId: string | undefined, month: string | null) {
  return useQuery({
    queryKey: ['close-checklist', restaurantId, month],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('get_close_checklist', {
        p_restaurant_id: restaurantId!, p_month: month!, p_include_earlier: true,
      });
      if (error) throw error;
      return data;
    },
    enabled: !!restaurantId && !!month,
    // The user fixes an item on a different screen, then comes back.
    staleTime: 0,
    refetchOnWindowFocus: true,
  });
}
export type CloseCheck = NonNullable<ReturnType<typeof useCloseChecklist>['data']>[number];

/** The server refuses the reason when the count is different at the close. */
export type CloseReasons = Record<string, { reason: string; count: number }>;

export function useMonthCloseMutations(restaurantId: string | undefined) {
  const queryClient = useQueryClient();
  // An error can mean that the checklist or the months changed.
  const onSettled = () => {
    void queryClient.invalidateQueries({ queryKey: ['close-months', restaurantId] });
    void queryClient.invalidateQueries({ queryKey: ['close-checklist', restaurantId] });
    void queryClient.invalidateQueries({ queryKey: ['bank-feed-changes', restaurantId] });
  };
  const onError = (error: Error) => { toast.error(error.message); };

  const close = useMutation({
    mutationFn: async (v: { month: string; reasons: CloseReasons; includeEarlier: boolean }) => {
      const { error } = await supabase.rpc('close_fiscal_month', {
        p_restaurant_id: restaurantId!, p_month: v.month, p_reasons: v.reasons, p_include_earlier: v.includeEarlier,
      });
      if (error) throw error;
    },
    onSuccess: (_, v) => { toast.success(v.includeEarlier ? 'The months are closed' : 'The month is closed'); },
    onError, onSettled,
  });

  const reopen = useMutation({
    mutationFn: async (v: { month: string; reason: string }) => {
      const { error } = await supabase.rpc('reopen_fiscal_month', {
        p_restaurant_id: restaurantId!, p_month: v.month, p_reason: v.reason,
      });
      if (error) throw error;
    },
    onSuccess: () => { toast.success('The month is open again'); },
    onError, onSettled,
  });

  return { close, reopen };
}
