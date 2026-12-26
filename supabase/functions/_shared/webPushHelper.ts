import { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { runBounded } from './webPushFanout.ts';

interface WebPushPayload {
  title: string;
  body: string;
  icon?: string;
  url?: string;
  tag?: string;
}

interface WebPushSubscription {
  id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
}

interface BulkWebPushSubscription extends WebPushSubscription {
  user_id: string;
}

// Hard ceiling on how many user_ids a single bulk send will process — keeps the
// ~10s edge-function CPU budget safe. Matches the codebase's "max N per run" pattern
// (see e.g. Toast bulk sync's "max 200 orders per restaurant per run").
const DEFAULT_MAX_TARGETS = 500;

interface VapidConfig {
  publicKey: string;
  privateKey: string;
  subject: string;
}

// Minimal shape of the `npm:web-push` module's default export used here — narrower than
// `any` so lint stays clean while avoiding a hard dependency on the npm package's own types.
interface WebPushClient {
  sendNotification(
    subscription: { endpoint: string; keys: { p256dh: string; auth: string } },
    payload: string,
    options?: { TTL?: number; timeout?: number }
  ): Promise<unknown>;
}

/**
 * Per-request socket timeout (ms) for web-push. Unset, `timeout` defaults to
 * undefined, so a slow/unresponsive push endpoint would hang the promise
 * indefinitely and could stall a whole `runBounded` chunk — risking the
 * edge-function wall-clock limit. 10s bounds each send; a timeout rejects
 * (handled like any other non-410/404 failure).
 */
const PUSH_REQUEST_TIMEOUT_MS = 10_000;

/** Reads the three VAPID env vars; returns null if any are unset (caller should skip/no-op). */
function getVapidConfig(): VapidConfig | null {
  const publicKey = Deno.env.get('VAPID_PUBLIC_KEY');
  const privateKey = Deno.env.get('VAPID_PRIVATE_KEY');
  const subject = Deno.env.get('VAPID_SUBJECT');
  if (!publicKey || !privateKey || !subject) {
    return null;
  }
  return { publicKey, privateKey, subject };
}

/**
 * Sends one payload to one subscription. Classifies 410 Gone / 404 Not Found as a stale
 * subscription (caller should batch-delete it) rather than an error worth logging.
 * A rejection with no status code (a socket timeout, a reset) is `uncertain`:
 * the request can have reached the push service.
 */
async function sendToSubscription(
  webpush: WebPushClient,
  sub: WebPushSubscription,
  payload: WebPushPayload
): Promise<{ sent: boolean; stale: boolean; uncertain: boolean }> {
  try {
    await webpush.sendNotification(
      {
        endpoint: sub.endpoint,
        keys: { p256dh: sub.p256dh, auth: sub.auth },
      },
      JSON.stringify(payload),
      { TTL: 86400, timeout: PUSH_REQUEST_TIMEOUT_MS } // 24h TTL; bounded socket timeout
    );
    return { sent: true, stale: false, uncertain: false };
  } catch (err: unknown) {
    const statusCode = (err as { statusCode?: number })?.statusCode;
    if (statusCode === 410 || statusCode === 404) {
      return { sent: false, stale: true, uncertain: false };
    }
    console.error(`Web push failed for subscription ${sub.id}:`, err);
    return { sent: false, stale: false, uncertain: typeof statusCode !== 'number' };
  }
}

/** The result of sendWebPushToUser. */
export interface WebPushUserResult {
  sent: number;
  cleaned: number;
  /** The subscriptions found. 0 with no lookupFailed: the user has no device. */
  targets: number;
  /** Device sends with no answer: the push can have arrived. */
  uncertain: number;
  /** The subscription read failed: the devices are unknown. */
  lookupFailed: boolean;
  /** The deadline left one device or more untried. */
  deferred: boolean;
}

/**
 * Send Web Push notifications to all subscriptions for a user at a restaurant.
 * Silently skips if VAPID keys are not configured.
 * Cleans up stale subscriptions (410 Gone, 404 Not Found).
 * `opts.deadlineMs` (epoch ms): no device send starts after it.
 */
export async function sendWebPushToUser(
  supabase: SupabaseClient,
  userId: string,
  restaurantId: string,
  payload: WebPushPayload,
  opts?: { deadlineMs?: number; now?: () => number }
): Promise<WebPushUserResult> {
  const now = opts?.now ?? Date.now;
  const pastDeadline = () => opts?.deadlineMs !== undefined && now() >= opts.deadlineMs;
  const empty = { sent: 0, cleaned: 0, targets: 0, uncertain: 0, lookupFailed: false, deferred: false };
  // `targets`: the subscriptions found. 0 means that the user has no device
  // to reach (or push is not configured), not a failed send.
  const vapidConfig = getVapidConfig();
  if (!vapidConfig) {
    console.log('Web push: VAPID keys not configured, skipping');
    return empty;
  }

  // Look up subscriptions
  const { data: subscriptions, error } = await supabase
    .from('web_push_subscriptions')
    .select('id, endpoint, p256dh, auth')
    .eq('user_id', userId)
    .eq('restaurant_id', restaurantId);

  if (error) {
    console.error(`Web push: subscription lookup failed for user ${userId}: ${error.message}`);
    return { ...empty, lookupFailed: true };
  }
  if (!subscriptions?.length) {
    return empty;
  }
  if (pastDeadline()) {
    return { ...empty, targets: subscriptions.length, deferred: true };
  }

  // Import web-push library
  const webpush = await import('npm:web-push@3.6.7');
  webpush.setVapidDetails(vapidConfig.subject, vapidConfig.publicKey, vapidConfig.privateKey);

  let sent = 0;
  let uncertain = 0;
  let tried = 0;
  const staleIds: string[] = [];

  for (const sub of subscriptions as WebPushSubscription[]) {
    if (pastDeadline()) break;
    tried++;
    const result = await sendToSubscription(webpush, sub, payload);
    if (result.sent) sent++;
    if (result.uncertain) uncertain++;
    if (result.stale) staleIds.push(sub.id);
  }

  // Clean up stale subscriptions
  if (staleIds.length > 0) {
    await supabase.from('web_push_subscriptions').delete().in('id', staleIds);
    console.log(`Cleaned ${staleIds.length} stale web push subscriptions`);
  }

  console.log(`Web push: sent ${sent}/${subscriptions.length} to user ${userId}`);
  return {
    sent,
    cleaned: staleIds.length,
    targets: subscriptions.length,
    uncertain,
    lookupFailed: false,
    // The deadline left a device untried. pushResultToChannel reads sent and
    // uncertain first, so a device that accepted or can have got the push
    // wins over this flag.
    deferred: tried < subscriptions.length,
  };
}

/** The result of sendWebPushToUsers. */
export interface WebPushBulkResult {
  sent: number;
  cleaned: number;
  skipped: number;
  /** Device sends that did not succeed, without the stale subscriptions. */
  failed: number;
  /** The subscription read failed: the devices are unknown. */
  lookupFailed: boolean;
  /** One VAPID key or more is not set. */
  notConfigured: boolean;
}

/**
 * Send Web Push notifications to many users' subscriptions in a restaurant with a
 * single subscription lookup and a single VAPID setup — avoids the N+1 SELECT +
 * repeated ECDSA VAPID signing that calling `sendWebPushToUser` per target would
 * cost (see design doc "avoid N+1 + repeated VAPID signing").
 *
 * `userIds` beyond `opts.maxTargets` (default 500) are dropped and counted in
 * `skipped`, so one oversized broadcast can't blow the edge function's CPU budget.
 * Silently skips (0 sent) if VAPID keys are not configured. Cleans up stale
 * subscriptions (410 Gone, 404 Not Found) in one batched delete.
 */
export async function sendWebPushToUsers(
  supabase: SupabaseClient,
  userIds: string[],
  restaurantId: string,
  payload: WebPushPayload,
  opts?: { concurrency?: number; maxTargets?: number }
): Promise<WebPushBulkResult> {
  const empty = { sent: 0, cleaned: 0, skipped: 0, failed: 0, lookupFailed: false, notConfigured: false };
  if (!userIds.length) {
    return empty;
  }

  const maxTargets = opts?.maxTargets ?? DEFAULT_MAX_TARGETS;
  const targetIds = userIds.slice(0, maxTargets);
  const skipped = userIds.length - targetIds.length;
  if (skipped > 0) {
    console.log(
      `Web push: ${userIds.length} target(s) exceed maxTargets=${maxTargets}, processing first ${targetIds.length} and skipping ${skipped}`
    );
  }

  const vapidConfig = getVapidConfig();
  if (!vapidConfig) {
    console.log('Web push: VAPID keys not configured, skipping');
    return { ...empty, skipped, notConfigured: true };
  }

  // Single lookup for every target's subscriptions, instead of one SELECT per user.
  const { data: subscriptions, error } = await supabase
    .from('web_push_subscriptions')
    .select('id, user_id, endpoint, p256dh, auth')
    .eq('restaurant_id', restaurantId)
    .in('user_id', targetIds);

  if (error) {
    console.error(`Web push: subscription lookup failed for restaurant ${restaurantId}: ${error.message}`);
    return { ...empty, skipped, lookupFailed: true };
  }
  if (!subscriptions?.length) {
    return { ...empty, skipped };
  }

  // Import web-push library and configure VAPID once for the whole batch.
  const webpush = await import('npm:web-push@3.6.7');
  webpush.setVapidDetails(vapidConfig.subject, vapidConfig.publicKey, vapidConfig.privateKey);

  let sent = 0;
  let failed = 0;
  const staleIds: string[] = [];

  await runBounded(
    subscriptions as BulkWebPushSubscription[],
    async (sub) => {
      const result = await sendToSubscription(webpush, sub, payload);
      if (result.sent) sent++;
      else if (result.stale) staleIds.push(sub.id);
      else failed++;
    },
    opts?.concurrency
  );

  // Clean up stale subscriptions in one batch.
  if (staleIds.length > 0) {
    await supabase.from('web_push_subscriptions').delete().in('id', staleIds);
    console.log(`Cleaned ${staleIds.length} stale web push subscriptions`);
  }

  console.log(`Web push: sent ${sent}/${subscriptions.length} to ${targetIds.length} target user(s)`);
  return { ...empty, sent, cleaned: staleIds.length, skipped, failed };
}
