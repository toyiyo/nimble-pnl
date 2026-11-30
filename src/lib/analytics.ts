export const INTERNAL_DOMAINS: readonly string[] = ['@easyshifthq.com'] as const;

/**
 * Hosts that may send events to the production PostHog project. Preview
 * builds (Vercel, Netlify), localhost and other subdomains do not send,
 * because their events count as real signups and trials.
 */
export const PRODUCTION_ANALYTICS_HOSTS: readonly string[] = [
  'app.easyshifthq.com',
  'easyshifthq.com',
] as const;

export interface AnalyticsHostCheck {
  hostname: string;
  /** Capacitor native app. Its WebView host is "localhost". */
  isNativeApp?: boolean;
  /** Value of VITE_PUBLIC_POSTHOG_FORCE_ENABLE. "true" allows any host. */
  forceEnable?: string;
}

/**
 * Return true when PostHog may start. Allow the production web hosts and
 * the native app. Set VITE_PUBLIC_POSTHOG_FORCE_ENABLE=true to allow any
 * host for a test.
 */
export function isAnalyticsHostAllowed({ hostname, isNativeApp, forceEnable }: AnalyticsHostCheck): boolean {
  if (forceEnable === 'true') return true;
  if (isNativeApp) return true;
  return PRODUCTION_ANALYTICS_HOSTS.includes(hostname.toLowerCase());
}

export const ATTRIBUTION_STORAGE_KEY = 'signup_attribution';

export interface SignupAttribution {
  utm_source: string | null;
  utm_medium: string | null;
  utm_campaign: string | null;
  referrer: string;
  landing_page: string;
  captured_at: string;
}

export function isInternalEmail(email?: string | null): boolean {
  if (!email) return false;
  const lower = email.toLowerCase();
  const atIdx = lower.indexOf('@');
  if (atIdx === -1) return false;
  const host = lower.slice(atIdx); // includes leading '@', e.g. '@mail.easyshifthq.com'
  return INTERNAL_DOMAINS.some((domain) => {
    // domain format: '@easyshifthq.com'. Match exact host, or any subdomain
    // (i.e., host ends with '.easyshifthq.com'). The leading '.' prevents
    // false positives like '@evil-easyshifthq.com'.
    if (host === domain) return true;
    const subdomainSuffix = '.' + domain.slice(1); // '.easyshifthq.com'
    return host.endsWith(subdomainSuffix);
  });
}

export function storeAttribution(search: string, referrer: string, landingPage: string): void {
  const params = new URLSearchParams(search);
  const utm_source = params.get('utm_source');
  const utm_medium = params.get('utm_medium');
  const utm_campaign = params.get('utm_campaign');
  // utm_term and utm_content aren't persisted on the SignupAttribution shape,
  // but their presence still counts as "fresh UTM data" for purposes of
  // overwriting any earlier referrer-only attribution.
  const hasUtm = Boolean(
    utm_source ||
      utm_medium ||
      utm_campaign ||
      params.get('utm_term') ||
      params.get('utm_content'),
  );

  // No UTM and no referrer → nothing worth capturing.
  if (!hasUtm && !referrer) return;

  // First-touch preservation: if attribution is already stored and the
  // current call has no UTM (e.g. an OAuth callback redirect that arrives
  // with `?code=…` and a referrer pointing at the OAuth provider), keep
  // the existing entry rather than clobbering it.
  if (!hasUtm) {
    let existing: string | null = null;
    try {
      existing = localStorage.getItem(ATTRIBUTION_STORAGE_KEY);
    } catch {
      existing = null;
    }
    if (existing) return;
  }

  const attribution: SignupAttribution = {
    utm_source,
    utm_medium,
    utm_campaign,
    referrer,
    landing_page: landingPage,
    captured_at: new Date().toISOString(),
  };

  try {
    localStorage.setItem(ATTRIBUTION_STORAGE_KEY, JSON.stringify(attribution));
  } catch {
    // Quota exceeded or storage disabled — analytics must never block signup.
  }
}

export function getStoredAttribution(): SignupAttribution | null {
  try {
    const raw = localStorage.getItem(ATTRIBUTION_STORAGE_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as SignupAttribution;
  } catch {
    return null;
  }
}

export function clearStoredAttribution(): void {
  try {
    localStorage.removeItem(ATTRIBUTION_STORAGE_KEY);
  } catch {
    // Ignore
  }
}

export const SIGNUP_PATH_STORAGE_KEY = 'signup_path';
export const SIGNUP_ACCOUNT_ROLE_STORAGE_KEY = 'signup_account_role';
export const SIGNUP_INVITED_TO_ORG_ID_STORAGE_KEY = 'signup_invited_to_org_id';

export type SignupPath = 'self_serve' | 'invitation_accept';

export interface SignupClassification {
  signup_path: SignupPath;
  account_role: string;
  invited_to_org_id: string | null;
}

const ACCEPT_INVITATION_PATHNAME_PREFIX = '/accept-invitation';

export function storeSignupPath(
  path: SignupPath,
  accountRole: string,
  invitedToOrgId?: string | null,
): void {
  try {
    localStorage.setItem(SIGNUP_PATH_STORAGE_KEY, path);
    localStorage.setItem(SIGNUP_ACCOUNT_ROLE_STORAGE_KEY, accountRole);
    if (invitedToOrgId) {
      localStorage.setItem(SIGNUP_INVITED_TO_ORG_ID_STORAGE_KEY, invitedToOrgId);
    }
  } catch {
    // Storage disabled / quota exceeded — analytics must never block signup.
  }
}

export function readStoredSignupClassification(currentPathname: string): SignupClassification {
  let storedPath: string | null = null;
  let storedRole: string | null = null;
  let storedOrgId: string | null = null;
  try {
    storedPath = localStorage.getItem(SIGNUP_PATH_STORAGE_KEY);
    storedRole = localStorage.getItem(SIGNUP_ACCOUNT_ROLE_STORAGE_KEY);
    storedOrgId = localStorage.getItem(SIGNUP_INVITED_TO_ORG_ID_STORAGE_KEY);
  } catch {
    // Fall through to defaults.
  }

  const isInvitationByPathname = currentPathname.startsWith(ACCEPT_INVITATION_PATHNAME_PREFIX);
  const signup_path: SignupPath =
    storedPath === 'invitation_accept' || isInvitationByPathname
      ? 'invitation_accept'
      : 'self_serve';

  const defaultRole = signup_path === 'invitation_accept' ? 'employee' : 'owner';
  const account_role = storedRole || defaultRole;
  const invited_to_org_id = signup_path === 'invitation_accept' ? storedOrgId : null;

  return { signup_path, account_role, invited_to_org_id };
}

export function clearStoredSignupPath(): void {
  try {
    localStorage.removeItem(SIGNUP_PATH_STORAGE_KEY);
    localStorage.removeItem(SIGNUP_ACCOUNT_ROLE_STORAGE_KEY);
    localStorage.removeItem(SIGNUP_INVITED_TO_ORG_ID_STORAGE_KEY);
  } catch {
    // Ignore
  }
}

export const NEW_SIGNUP_WINDOW_MS = 5 * 60 * 1000;
const ACCOUNT_CREATED_FLAG_PREFIX = 'posthog_account_created_';

export function accountCreatedFlagKey(userId: string): string {
  return `${ACCOUNT_CREATED_FLAG_PREFIX}${userId}`;
}

export interface PostHogLike {
  identify(distinctId: string, properties?: Record<string, unknown>): void;
  capture(event: string, properties?: Record<string, unknown>): void;
}

export interface RecordAuthEventsOptions {
  userId: string;
  email: string | null | undefined;
  createdAt: string | null | undefined;
  posthog: PostHogLike;
  now?: Date;
}

export function recordAuthEvents(options: RecordAuthEventsOptions): void {
  const { userId, email, createdAt, posthog } = options;
  if (!userId) return;

  const now = options.now ?? new Date();
  const isRecentSignup = createdAt
    ? now.getTime() - new Date(createdAt).getTime() <= NEW_SIGNUP_WINDOW_MS
    : false;

  let flagAlreadySet = false;
  try {
    flagAlreadySet = !!localStorage.getItem(accountCreatedFlagKey(userId));
  } catch {
    flagAlreadySet = false;
  }

  try {
    if (isRecentSignup && !flagAlreadySet) {
      // Set the dedup flag BEFORE firing events so a partial failure
      // (e.g. trial_started throws after account_created succeeds) doesn't
      // re-fire account_created on the next session restore. account_created
      // is a one-time signup signal — losing it on a transient outage is
      // preferable to double-counting it.
      try {
        localStorage.setItem(accountCreatedFlagKey(userId), '1');
      } catch {
        // ignore
      }

      const attribution = getStoredAttribution();

      // Classify signup path. The entry-page components (Auth.tsx for self-serve,
      // AcceptInvitation.tsx for invites) write the signup_path/account_role keys
      // to localStorage on mount. Fall back to deriving from the current pathname
      // for the edge case where localStorage was unavailable at entry-page mount.
      const initialPathname = typeof window !== 'undefined' ? window.location.pathname : '';
      const classification = readStoredSignupClassification(initialPathname);

      // Email is used locally to compute is_internal and then discarded —
      // it is NOT forwarded to PostHog (PII minimization).
      const safeEmail = email ?? null;
      posthog.identify(userId, {
        signup_source: attribution?.utm_source || attribution?.referrer || 'direct',
        signup_medium: attribution?.utm_medium || 'organic',
        signup_campaign: attribution?.utm_campaign ?? null,
        is_internal: isInternalEmail(safeEmail),
        ...classification,
      });

      // trial_started is NOT sent here. A trial belongs to a restaurant, and
      // the user creates the restaurant later (or never). recordTrialStarted
      // sends it after create_restaurant_with_owner succeeds.
      // team_member_joined is NOT sent here either: the localStorage
      // classification only proves that the user opened an invite link.
      // recordTeamMemberJoined sends it at accept success.
      const via = classification.signup_path === 'invitation_accept' ? 'invitation' : 'signup';
      posthog.capture('account_created', { via, ...classification });

      clearStoredAttribution();
      clearStoredSignupPath();
    } else {
      posthog.identify(userId, {
        last_login_at: now.toISOString(),
      });
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[analytics] recordAuthEvents failed:', msg);
  }
}

/**
 * Fire the real join signal. Call this only where a membership row was
 * actually created or confirmed: invitation-accept success paths.
 */
export function recordTeamMemberJoined(
  posthog: PostHogLike,
  properties?: Record<string, unknown>,
): void {
  try {
    posthog.capture('team_member_joined', properties);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[analytics] recordTeamMemberJoined failed:', msg);
  }
}

const TRIAL_STARTED_FLAG_PREFIX = 'posthog_trial_started_';

export function trialStartedFlagKey(restaurantId: string): string {
  return `${TRIAL_STARTED_FLAG_PREFIX}${restaurantId}`;
}

export interface RecordTrialStartedOptions {
  posthog: PostHogLike;
  restaurantId: string;
  plan?: string | null;
  trialEndsAt?: string | null;
  isFirstRestaurant?: boolean | null;
}

/**
 * Send trial_started for a restaurant that an owner just created. Call it
 * only after create_restaurant_with_owner succeeds. That RPC starts the
 * trial on the restaurant row. Invitation accepts do not call the RPC, so
 * they never reach this function.
 *
 * The RPC returns the same id for a double submit within 5 seconds. The
 * per-restaurant flag stops a second event for that id. The flag is set
 * before the capture: a lost event is better than a double count.
 */
export function recordTrialStarted(options: RecordTrialStartedOptions): void {
  const { posthog, restaurantId } = options;
  if (!restaurantId) return;

  const flagKey = trialStartedFlagKey(restaurantId);
  try {
    if (localStorage.getItem(flagKey)) return;
    localStorage.setItem(flagKey, '1');
  } catch {
    // Storage disabled: send the event without dedup.
  }

  try {
    posthog.capture('trial_started', {
      // RestaurantContext registers the selected restaurant as the PostHog
      // group. An owner can create a restaurant while another one is
      // selected, so set the group of this event to the new restaurant.
      $groups: { restaurant: restaurantId },
      restaurant_id: restaurantId,
      source: 'signup',
      plan: options.plan ?? null,
      trial_ends_at: options.trialEndsAt ?? null,
      is_first_restaurant: options.isFirstRestaurant ?? null,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[analytics] recordTrialStarted failed:', msg);
  }
}

const FIRST_PNL_VIEWED_FLAG_PREFIX = 'pnl_first_view_seen_';

export function firstPnlViewedFlagKey(userId: string): string {
  return `${FIRST_PNL_VIEWED_FLAG_PREFIX}${userId}`;
}

function secondsSinceCreated(now: Date, userCreatedAt: string | null | undefined): number | null {
  if (!userCreatedAt) return null;
  return Math.floor((now.getTime() - new Date(userCreatedAt).getTime()) / 1000);
}

export interface RecordFirstPnlViewedOptions {
  userId: string;
  hasRealData: boolean;
  userCreatedAt: string | null | undefined;
  posthog: PostHogLike;
  now?: Date;
}

export function recordFirstPnlViewed(options: RecordFirstPnlViewedOptions): void {
  const { userId, hasRealData, userCreatedAt, posthog } = options;
  if (!userId) return;

  const flagKey = firstPnlViewedFlagKey(userId);
  let alreadySeen = false;
  try {
    alreadySeen = !!localStorage.getItem(flagKey);
  } catch {
    alreadySeen = false;
  }
  if (alreadySeen) return;

  const now = options.now ?? new Date();
  const seconds_from_trial_start = secondsSinceCreated(now, userCreatedAt);

  try {
    posthog.capture('first_pnl_viewed', {
      seconds_from_trial_start,
      has_real_data: hasRealData,
    });
    // Flag is written ONLY on successful capture so a transient PostHog
    // failure on first view doesn't permanently suppress the event —
    // the next dashboard view will retry until it lands.
    try {
      localStorage.setItem(flagKey, '1');
    } catch {
      // ignore
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[analytics] recordFirstPnlViewed failed:', msg);
  }
}

const POS_INTEGRATION_COMPLETED_FLAG_PREFIX = 'pos_integration_completed_';

export function posIntegrationCompletedFlagKey(userId: string, posProvider: string): string {
  return `${POS_INTEGRATION_COMPLETED_FLAG_PREFIX}${userId}_${posProvider}`;
}

export interface RecordPosIntegrationCompletedOptions {
  userId: string;
  posProvider: string;
  userCreatedAt: string | null | undefined;
  posthog: PostHogLike;
  now?: Date;
}

export function recordPosIntegrationCompleted(options: RecordPosIntegrationCompletedOptions): void {
  const { userId, posProvider, userCreatedAt, posthog } = options;
  if (!userId) return;

  // Per-(user, provider) dedup. The caller-side useRef already prevents
  // re-fires within a single mount, but a remount (page refresh on the
  // OAuth-success state, or navigating back to the callback URL) would
  // reset the ref and re-fire. localStorage survives those.
  const flagKey = posIntegrationCompletedFlagKey(userId, posProvider);
  let alreadySent = false;
  try {
    alreadySent = !!localStorage.getItem(flagKey);
  } catch {
    alreadySent = false;
  }
  if (alreadySent) return;

  const now = options.now ?? new Date();
  const seconds_from_trial_start = secondsSinceCreated(now, userCreatedAt);

  try {
    posthog.capture('pos_integration_completed', {
      pos_provider: posProvider,
      seconds_from_trial_start,
    });
    // Flag set only on successful capture, mirroring recordFirstPnlViewed.
    try {
      localStorage.setItem(flagKey, '1');
    } catch {
      // ignore
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[analytics] recordPosIntegrationCompleted failed:', msg);
  }
}
