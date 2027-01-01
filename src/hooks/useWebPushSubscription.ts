import { useState, useEffect, useCallback } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/hooks/useAuth';
import { useRestaurantContext } from '@/contexts/RestaurantContext';
import { isDismissalActive, readDismissedAt, writeDismissedAt } from '@/lib/promptDismissal';

const QUERY_KEY = 'web-push-subscription';
const DISMISS_KEY = 'push_banner_dismissed_at';
/** `serviceWorker.ready` never rejects, so the check must end by itself. */
const CHECK_TIMEOUT_MS = 5_000;
const SUBSCRIBE_ERROR = 'Alerts did not turn on. Try again.';
const UNSUBSCRIBE_ERROR = 'Alerts did not turn off. Try again.';

/** off: no alerts here; on: this user and restaurant; other: another restaurant. */
type SubscriptionState = 'off' | 'on' | 'other';

/** The restaurant of this user's row for the endpoint, or null for no row. */
async function readRowRestaurant(userId: string, endpoint: string): Promise<string | null> {
  const { data, error } = await supabase
    .from('web_push_subscriptions')
    .select('restaurant_id')
    .eq('user_id', userId)
    .eq('endpoint', endpoint)
    .maybeSingle();
  if (error) throw error;
  return data?.restaurant_id ?? null;
}

async function readSubscriptionState(
  userId: string,
  restaurantId: string,
  previous: SubscriptionState | undefined
): Promise<SubscriptionState> {
  const registration = await navigator.serviceWorker.ready;
  const subscription = await registration.pushManager.getSubscription();
  if (!subscription) return 'off';
  try {
    // The sender reads the row, so a browser subscription alone is not proof:
    // a shared phone can hold the subscription of another user.
    const rowRestaurant = await readRowRestaurant(userId, subscription.endpoint);
    if (!rowRestaurant) return 'off';
    return rowRestaurant === restaurantId ? 'on' : 'other';
  } catch (err) {
    console.warn('Failed to read the push subscription row:', err);
    return previous ?? 'on';
  }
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
  const queryClient = useQueryClient();
  const userId = user?.id;
  const restaurantId = selectedRestaurant?.restaurant_id;

  const [isSupported] = useState(() => isWebPushSupported());
  const [permission, setPermission] = useState<NotificationPermission | null>(
    () => (typeof window !== 'undefined' && 'Notification' in window ? Notification.permission : null)
  );
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dismissedAt, setDismissedAt] = useState(() => readDismissedAt(DISMISS_KEY));

  // The result stays in the query cache, so a page change does not read it
  // again and the banner does not move the page a second time.
  const canCheck = isSupported && Boolean(userId && restaurantId);
  const { data: checked, isError: checkFailed } = useQuery({
    queryKey: [QUERY_KEY, userId, restaurantId],
    queryFn: () =>
      readSubscriptionState(
        userId!,
        restaurantId!,
        queryClient.getQueryData<SubscriptionState>([QUERY_KEY, userId, restaurantId])
      ),
    enabled: canCheck,
    staleTime: 30_000,
    // A browser can drop the subscription when the user blocks notifications.
    refetchOnWindowFocus: 'always',
    retry: false,
  });
  const isPending = canCheck && checked === undefined && !checkFailed;

  // After the limit, a check that did not end counts as off. A late answer
  // still replaces that value.
  const [checkTimedOut, setCheckTimedOut] = useState(false);
  useEffect(() => {
    setCheckTimedOut(false);
    if (!isPending) return;
    const timer = setTimeout(() => setCheckTimedOut(true), CHECK_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [isPending, userId, restaurantId]);

  /** Save the result of a change under the user and restaurant that made it. */
  const saveState = useCallback(
    async (next: SubscriptionState) => {
      // A check that started before the change must not replace the result.
      await queryClient.cancelQueries({ queryKey: [QUERY_KEY] });
      queryClient.setQueryData([QUERY_KEY, userId, restaurantId], next);
      // The other restaurants of this user read the row again when they show.
      await queryClient.invalidateQueries({
        queryKey: [QUERY_KEY],
        predicate: (query) => query.queryKey[2] !== restaurantId,
      });
    },
    [queryClient, userId, restaurantId]
  );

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
      // subscribe() returns a subscription that exists. That one can carry the
      // alerts of another restaurant, so a failed save must not end it.
      let existing = await registration.pushManager.getSubscription();
      if (existing && (await readRowRestaurant(userId, existing.endpoint)) === null) {
        // This user has no row for it, so it belongs to another user of this
        // phone. End it, or that user's alerts still show here. Read the row
        // now: the value on screen can be old. A failed read stops the change.
        await existing.unsubscribe();
        existing = null;
      }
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
        if (!existing) await subscription.unsubscribe();
        throw error;
      }
      await saveState('on');
    } catch (err) {
      console.error('Failed to subscribe to web push:', err);
      setError(SUBSCRIBE_ERROR);
    } finally {
      setIsLoading(false);
    }
  }, [isSupported, userId, restaurantId, saveState]);

  const unsubscribe = useCallback(async () => {
    if (!isSupported) return;
    setError(null);
    setIsLoading(true);
    try {
      const registration = await navigator.serviceWorker.ready;
      const subscription = await registration.pushManager.getSubscription();
      if (subscription) {
        const endpoint = subscription.endpoint;
        // Another tab can move the alerts to another restaurant. Do not end those.
        const rowRestaurant = userId ? await readRowRestaurant(userId, endpoint) : null;
        if (rowRestaurant && rowRestaurant !== restaurantId) {
          await saveState('other');
          return;
        }
        await subscription.unsubscribe();
        // The endpoint is dead now. If this delete fails, the next send gets a
        // 404 or 410 and deletes the row.
        const { error: deleteError } = await supabase.functions.invoke('manage-web-push-subscription', {
          method: 'DELETE',
          body: { endpoint },
        });
        if (deleteError) console.warn('Failed to delete the push subscription row:', deleteError);
      }
      await saveState('off');
    } catch (err) {
      console.error('Failed to unsubscribe from web push:', err);
      setError(UNSUBSCRIBE_ERROR);
    } finally {
      setIsLoading(false);
    }
  }, [isSupported, userId, restaurantId, saveState]);

  const dismiss = useCallback(() => {
    setDismissedAt(writeDismissedAt(DISMISS_KEY));
  }, []);

  const isChecking = isPending && !checkTimedOut;
  const isOff = canCheck && !isChecking && (checked ?? 'off') === 'off';
  const isSubscribed = checked === 'on';

  return {
    isSupported,
    isChecking,
    isSubscribed,
    /** This phone gets alerts for another restaurant of this user. */
    otherRestaurant: checked === 'other',
    permission,
    isLoading,
    error,
    subscribe,
    unsubscribe,
    dismiss,
    // Wait for the check, so the banner does not flash for a phone with alerts on.
    shouldShowBanner: isOff && shouldShowBanner(isSupported, permission, isSubscribed, dismissedAt),
  };
}
