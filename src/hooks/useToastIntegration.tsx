import { useState, useEffect, useCallback } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { useToast } from '@/hooks/use-toast';
import type { Tables } from '@/integrations/supabase/types';

// toast_connections has no connected_at, last_sync_at or scopes column, so
// these 3 fields are always undefined. adapters/useToastSalesAdapter.tsx
// reads last_sync_at and connected_at. This bug is also on the base.
type ToastConnection = Pick<Tables<'toast_connections'>, 'id' | 'restaurant_id' | 'toast_restaurant_guid' | 'last_sync_time' | 'created_at'> & {
  connected_at?: never;
  last_sync_at?: never;
  scopes?: never;
};

export const useToastIntegration = (restaurantId: string | null) => {
  const [isConnected, setIsConnected] = useState(false);
  const [isConnecting, setIsConnecting] = useState(false);
  const [connection, setConnection] = useState<ToastConnection | null>(null);
  const { toast } = useToast();

  const checkConnectionStatus = useCallback(async () => {
    if (!restaurantId) {
      setIsConnected(false);
      setConnection(null);
      return;
    }

    try {
      const { data, error } = await supabase
        .from('toast_connections')
        .select('*')
        .eq('restaurant_id', restaurantId)
        .maybeSingle();

      if (error && error.code !== 'PGRST116') { // Not found error
        console.error('Error checking Toast connection:', error);
        return;
      }

      if (data) {
        setConnection(data);
        setIsConnected(true);
      } else {
        setConnection(null);
        setIsConnected(false);
      }
    } catch (error) {
      console.error('Error checking Toast connection:', error);
      setConnection(null);
      setIsConnected(false);
    }
  }, [restaurantId]);

  useEffect(() => {
    if (restaurantId) {
      checkConnectionStatus();
    }
  }, [restaurantId, checkConnectionStatus]);

  const connectToast = async () => {
    if (!restaurantId) {
      toast({
        title: "Error",
        description: "Please select a restaurant first",
        variant: "destructive",
      });
      return;
    }

    setIsConnecting(true);

    try {
      // Call the toast-oauth edge function to get authorization URL
      const { data, error } = await supabase.functions.invoke('toast-oauth', {
        body: {
          action: 'authorize',
          restaurantId: restaurantId
        }
      });

      if (error) {
        throw error;
      }

      if (data?.authorizationUrl) {
        // Redirect to Toast's authorization page
        window.location.href = data.authorizationUrl;
      } else {
        throw new Error('No authorization URL returned');
      }
    } catch (error) {
      console.error('Error connecting to Toast:', error);
      toast({
        title: "Connection Failed",
        description: "Failed to connect to Toast. Please try again.",
        variant: "destructive",
      });
      setIsConnecting(false);
    }
  };

  return {
    isConnected,
    isConnecting,
    connection,
    connectToast,
    checkConnectionStatus
  };
};
