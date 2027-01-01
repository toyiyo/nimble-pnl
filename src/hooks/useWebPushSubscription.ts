import { useState, useEffect, useCallback } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/hooks/useAuth';
import { useRestaurantContext } from '@/contexts/RestaurantContext';
import { isDismissalActive, readDismissedAt, writeDismissedAt } from '@/lib/promptDismissal';

const DISMISS_KEY = 'push_banner_dismissed_at';
/** `serviceWorker.ready` never rejects, so the check must end by itself. */
const CHECK_TIMEOUT_MS = 5_000;
const SUBSCRIBE_ERROR = 'Alerts did not turn on. Try again.';
const UNSUBSCRIBE_ERROR = 'Alerts did not turn off. Try again.';

/** off: no alerts here; on: this user and restaurant; other: another restaurant. */
type SubscriptionState = 'checking' | 'off' | 'on' | 'other';

async function readSubscriptionState(userId: string, restaurantId: string): Promise<SubscriptionState> {
  const registration = await navigator.serviceWorker.ready;
  const subscription = await registration.pushManager.getSubscription();
  if (!subscription) return 'off';
  // The sender reads the row, so a browser subscription alone is not proof: a
  // shared phone can hold the subscription of another user.
  const { data, error } = await supabase
    .from('web_push_subscriptions')
    .select('restaurant_id')
    .eq('user_id', userId)
    .eq('endpoint', subscription.endpoint)
    .maybeSingle();
  if (error) {
    console.warn('Failed to read the push subscription row:', error);
    return 'on';
  }
  if (!data) return 'off';
  return data.restaurant_id === restaurantId ? 'on' : 'other';
}

function getVapidPublicKey(): string | undefined {
  return import.meta.env.VITE_VAPID_PUBLIC_KEY;
}

export function isWebPushSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window
  );
}

export function shouldShowBanner(
  isSupported: boolean,
  permission: NotificationPermission | null,
  isSubscribed: boolean,
  dismissedAt: number | null
): boolean {
  if (!isSupported) return false;
  if (permission === 'denied') return false;
  if (isSubscribed) return false;
  return !isDismissalActive(dismissedAt);
}

function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

export function useWebPushSubscription() {
  const { user } = useAuth();
  const { selectedRestaurant } = useRestaurantContext();
  const userId = user?.id;
  const restaurantId = selectedRestaurant?.restaurant_id;

  const [isSupported] = useState(() => isWebPushSupported());
  const [permission, setPermission] = useState<NotificationPermission | null>(
    () => (typeof window !== 'undefined' && 'Notification' in window ? Notification.permission : null)
  );
  const [state, setState] = useState<SubscriptionState>('checking');
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dismissedAt, setDismissedAt] = useState(() => readDismissedAt(DISMISS_KEY));

  // Check the subscription on mount, and again for a new user or restaurant.
  useEffect(() => {
    if (!isSupported || !userId || !restaurantId) return;

    let active = true;
    const finish = (next: SubscriptionState) => {
      if (!active) return;
      active = false;
      clearTimeout(timer);
      setState(next);
    };
    const timer = setTimeout(() => finish('off'), CHECK_TIMEOUT_MS);
    setState('checking');
    readSubscriptionState(userId, restaurantId).then(finish, (err) => {
      console.warn('Failed to check push subscription:', err);
      finish('off');
    });
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [isSupported, userId, restaurantId]);

  // The user can change the permission in the phone settings and come back.
  useEffect(() => {
    if (!isSupported) return;
    const readPermission = () => setPermission(Notification.permission);
    document.addEventListener('visibilitychange', readPermission);
    return () => document.removeEventListener('visibilitychange', readPermission);
  }, [isSupported]);

  // Register service worker on mount (only if supported)
  useEffect(() => {
    if (!isSupported) return;
    navigator.serviceWorker.register('/sw.js').catch((err) => {
      console.warn('Service worker registration failed:', err);
    });
  }, [isSupported]);

  const subscribe = useCallback(async () => {
    const vapidKey = getVapidPublicKey();
    setError(null);
    if (!isSupported) {
      console.warn('Web push not supported in this browser');
      return;
    }
    if (!userId || !restaurantId) {
      console.warn('Cannot subscribe: no authenticated user or restaurant');
      setError(SUBSCRIBE_ERROR);
      return;
    }
    if (!vapidKey) {
      console.error('Cannot subscribe: VITE_VAPID_PUBLIC_KEY is not configured');
      setError(SUBSCRIBE_ERROR);
      return;
    }

    setIsLoading(true);
    try {
      const result = await Notification.requestPermission();
      setPermission(result);
      if (result !== 'granted') return;

      const registration = await navigator.serviceWorker.ready;
      const subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(vapidKey) as BufferSource,
      });

      const json = subscription.toJSON();
      const { error } = await supabase.functions.invoke('manage-web-push-subscription', {
        method: 'POST',
        body: {
          endpoint: json.endpoint,
          keys: json.keys,
          restaurant_id: restaurantId,
        },
      });

      if (error) {
        await subscription.unsubscribe();
        throw error;
      }
      setState('on');
    } catch (err) {
      console.error('Failed to subscribe to web push:', err);
      setError(SUBSCRIBE_ERROR);
    } finally {
      setIsLoading(false);
    }
  }, [isSupported, userId, restaurantId]);

  const unsubscribe = useCallback(async () => {
    if (!isSupported) return;
    setError(null);
    setIsLoading(true);
    try {
      const registration = await navigator.serviceWorker.ready;
      const subscription = await registration.pushManager.getSubscription();
      if (subscription) {
        const endpoint = subscription.endpoint;
        await subscription.unsubscribe();
        // The endpoint is dead now. If this delete fails, the next send gets a
        // 404 or 410 and deletes the row.
        const { error: deleteError } = await supabase.functions.invoke('manage-web-push-subscription', {
          method: 'DELETE',
          body: { endpoint },
        });
        if (deleteError) console.warn('Failed to delete the push subscription row:', deleteError);
      }
      setState('off');
    } catch (err) {
      console.error('Failed to unsubscribe from web push:', err);
      setError(UNSUBSCRIBE_ERROR);
    } finally {
      setIsLoading(false);
    }
  }, [isSupported]);

  const dismiss = useCallback(() => {
    setDismissedAt(writeDismissedAt(DISMISS_KEY));
  }, []);

  const isChecking = state === 'checking' && Boolean(userId && restaurantId);
  const isSubscribed = state === 'on';

  return {
    isSupported,
    isChecking,
    isSubscribed,
    /** This phone gets alerts for another restaurant of this user. */
    otherRestaurant: state === 'other',
    permission,
    isLoading,
    error,
    subscribe,
    unsubscribe,
    dismiss,
    // Wait for the check, so the banner does not flash for a phone with alerts on.
    shouldShowBanner: state === 'off' && shouldShowBanner(isSupported, permission, isSubscribed, dismissedAt),
  };
}
