import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';

import { supabase } from '@/integrations/supabase/client';

export interface AutoTransferSetting {
  /** The feature is on for this restaurant. Before that, the setting controls nothing. */
  is_released: boolean;
  is_enabled: boolean;
}

const settingKey = (restaurantId: string) => ['auto-transfer-setting', restaurantId];

export function useAutoTransferSetting(restaurantId: string, enabled: boolean) {
  return useQuery({
    queryKey: settingKey(restaurantId),
    queryFn: async () => {
      const { data, error } = await supabase.rpc('get_auto_transfer_setting', { p_restaurant_id: restaurantId });
      if (error) throw error;
      return data as unknown as AutoTransferSetting;
    },
    enabled,
    staleTime: 30000,
  });
}

/** The restaurant is in the variables, so a late answer changes the cache of the correct restaurant. */
export function useSetAutoTransfer() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ restaurantId, isEnabled }: { restaurantId: string; isEnabled: boolean }) => {
      const { data, error } = await supabase.rpc('set_auto_transfer_setting', {
        p_restaurant_id: restaurantId, p_enabled: isEnabled,
      });
      if (error) throw error;
      return data as unknown as AutoTransferSetting;
    },
    onSuccess: (setting, { restaurantId }) => {
      queryClient.setQueryData(settingKey(restaurantId), setting);
      toast.success(setting.is_enabled ? 'The app records clear transfers' : 'The app stopped. You record each transfer.');
    },
    onError: (error: Error) => toast.error('The setting did not change', { description: error.message }),
    onSettled: (_data, _error, { restaurantId }) => queryClient.invalidateQueries({ queryKey: settingKey(restaurantId) }),
  });
}
