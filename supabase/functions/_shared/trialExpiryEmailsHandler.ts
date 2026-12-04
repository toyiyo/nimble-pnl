// Pure logic for the trial-expiry-emails edge function.
//
// The Deno entry wires real Supabase / Resend / PostHog clients into the
// dependency interface; tests inject mocks. Telemetry failures must
// never surface to the caller — every send is independent.
//
// Order per email: claim the trial_emails_sent row, send, then mark or
// release. The UNIQUE key (restaurant_id, user_id, email_type) lets only
// one run own the claim, so two runs on one day send one email. The
// handler releases the claim only when Resend rejects the email. A
// timeout, a 5xx error or a crash keeps the claim. The email can fail to
// go out. The email never goes out two times.
// Model: specs/tla/trial-email-schedule/.

import { renderTrialEmail, type EmailType, type Variant } from './trialEmailTemplates.ts';
import { signUnsubscribe } from './unsubscribeToken.ts';

export interface TrialEmailRow {
  restaurant_id: string;
  user_id: string;
  email: string;
  full_name: string | null;
  trial_day: number;
  activated: boolean;
  email_type: EmailType;
}

export type FetchCandidatesFn = () => Promise<{
  data: TrialEmailRow[] | null;
  error: { message: string } | null;
}>;

export type SendEmailFn = (msg: {
  to: string;
  from: string;
  subject: string;
  html: string;
  text: string;
}) => Promise<{ id: string | null; error: SendError | null }>;

// definite=true: Resend rejected the email (4xx), so it did not go out.
// definite=false: the result is unknown (timeout, 5xx, network error).
export interface SendError {
  message: string;
  definite: boolean;
}

// Resend error names that mean "the email did not go out". Resend
// returns these before it accepts the email. Every other name
// (application_error, internal_server_error, an unknown name) and every
// thrown error is an unknown result.
const DEFINITE_RESEND_REJECTIONS = new Set([
  'validation_error',
  'missing_required_field',
  'invalid_idempotency_key',
  'invalid_from_address',
  'invalid_access',
  'invalid_parameter',
  'invalid_region',
  'invalid_api_key',
  'missing_api_key',
  'restricted_api_key',
  'rate_limit_exceeded',
  'daily_quota_exceeded',
  'monthly_quota_exceeded',
  'not_found',
  'method_not_allowed',
  'security_error',
]);

export function isDefiniteResendRejection(name: string | null | undefined): boolean {
  return !!name && DEFINITE_RESEND_REJECTIONS.has(name);
}

export interface ClaimKey {
  restaurant_id: string;
  user_id: string;
  email_type: EmailType;
}

// INSERT ... ON CONFLICT (restaurant_id, user_id, email_type) DO NOTHING
// RETURNING id. id=null with no error means a different run owns the row.
export type ClaimFn = (row: ClaimKey & {
  variant: Variant;
  trial_day_at_send: number;
}) => Promise<{ id: string | null; error: { message: string } | null }>;

// Writes the Resend message id on the claimed row.
export type MarkSentFn = (
  claimId: string,
  messageId: string
) => Promise<{ error: { message: string } | null }>;

// Deletes the claimed row (only while resend_message_id IS NULL) after a
// definite send rejection, so a later run on the same day can try again.
export type ReleaseFn = (claimId: string) => Promise<{ error: { message: string } | null }>;

export type TelemetryFn = (input: {
  distinctId: string;
  event: string;
  properties?: Record<string, unknown>;
}) => Promise<void>;

export interface TrialEmailDeps {
  fetchCandidates: FetchCandidatesFn;
  send: SendEmailFn;
  claim: ClaimFn;
  markSent: MarkSentFn;
  release: ReleaseFn;
  capture: TelemetryFn;
  fromEmail: string;
  appUrl: string;
  unsubscribeSecret: string;
}

export interface PerEmailResult {
  user_id: string;
  restaurant_id: string;
  email_type: EmailType;
  variant: Variant;
  status: 'sent' | 'skipped' | 'error';
  error?: string;
  // The markSent error. The name stays from the old "record" step.
  record_error?: string;
  release_error?: string;
  // true when the row stays in trial_emails_sent and no run sends again.
  claim_kept?: boolean;
  message_id?: string | null;
}

export interface TrialEmailRunResult {
  count: number;
  results: PerEmailResult[];
  error?: string;
}

// Changes a throw into an error result, so one bad row does not stop the
// run for the rows after it.
async function catchThrow<T>(
  call: () => Promise<T>,
  onThrow: (message: string) => T
): Promise<T> {
  try {
    return await call();
  } catch (e) {
    return onThrow((e as Error).message);
  }
}

const asError = (message: string) => ({ error: { message } });

function firstNameOf(full?: string | null): string {
  const trimmed = full?.trim();
  if (!trimmed) return '';
  return trimmed.split(/\s+/)[0];
}

async function buildUnsubscribeUrl(
  appUrl: string,
  userId: string,
  secret: string
): Promise<string> {
  const token = await signUnsubscribe(
    { user_id: userId, list: 'trial_lifecycle' },
    secret
  );
  const base = appUrl.replace(/\/+$/, '');
  return `${base}/unsubscribe?token=${encodeURIComponent(token)}&list=trial_lifecycle`;
}

export async function runTrialExpiryEmails(
  deps: TrialEmailDeps
): Promise<TrialEmailRunResult> {
  const { data, error } = await deps.fetchCandidates();
  if (error) {
    return { count: 0, results: [], error: error.message };
  }
  const rows = data ?? [];
  const results: PerEmailResult[] = [];

  for (const row of rows) {
    const variant: Variant = row.activated ? 'activated' : 'not_activated';
    const unsubscribeUrl = await buildUnsubscribeUrl(
      deps.appUrl,
      row.user_id,
      deps.unsubscribeSecret
    );
    const rendered = renderTrialEmail(row.email_type, variant, {
      firstName: firstNameOf(row.full_name),
      unsubscribeUrl,
      appUrl: deps.appUrl,
    });

    const key: ClaimKey = {
      restaurant_id: row.restaurant_id,
      user_id: row.user_id,
      email_type: row.email_type,
    };
    const resultKey = { ...key, variant };

    const claim = await catchThrow(
      () => deps.claim({ ...key, variant, trial_day_at_send: row.trial_day }),
      (message) => ({ id: null, ...asError(message) })
    );
    if (claim.error) {
      results.push({ ...resultKey, status: 'error', error: claim.error.message });
      continue;
    }
    if (!claim.id) {
      results.push({ ...resultKey, status: 'skipped' });
      continue;
    }
    const claimId = claim.id;

    const sent = await deps.send({
      to: row.email,
      from: deps.fromEmail,
      subject: rendered.subject,
      html: rendered.html,
      text: rendered.text,
    });

    if (sent.error || !sent.id) {
      const error = sent.error?.message ?? 'unknown send error';
      if (sent.error?.definite) {
        const released = await catchThrow(() => deps.release(claimId), asError);
        if (!released.error) {
          results.push({ ...resultKey, status: 'error', error });
          continue;
        }
        console.warn(
          `[trial-expiry-emails] release failed, claim kept: claim=${claimId} type=${row.email_type}`
        );
        results.push({
          ...resultKey,
          status: 'error',
          error,
          release_error: released.error.message,
          claim_kept: true,
        });
        continue;
      }
      // Resend can already have sent the email. Keep the claim, so no run
      // sends it again.
      console.warn(
        `[trial-expiry-emails] unknown send result, claim kept: claim=${claimId} type=${row.email_type}`
      );
      results.push({ ...resultKey, status: 'error', error, claim_kept: true });
      continue;
    }

    const sentId = sent.id;
    const marked = await catchThrow(() => deps.markSent(claimId, sentId), asError);
    if (marked.error) {
      // The row stays, so dedupe holds. Log the id for the ledger.
      console.warn(
        `[trial-expiry-emails] markSent failed: claim=${claimId} message_id=${sentId}`
      );
    }

    try {
      await deps.capture({
        distinctId: row.user_id,
        event: 'trial_email_sent',
        properties: {
          restaurant_id: row.restaurant_id,
          email_type: row.email_type,
          variant,
          trial_day: row.trial_day,
          activated: row.activated,
        },
      });
    } catch (e) {
      console.warn('[trial-expiry-emails] telemetry capture failed:', (e as Error).message);
    }

    results.push({
      ...resultKey,
      status: 'sent',
      message_id: sent.id,
      ...(marked.error ? { record_error: marked.error.message } : {}),
    });
  }

  return { count: rows.length, results };
}
