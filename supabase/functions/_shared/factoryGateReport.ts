/**
 * The `factory-gate-report` endpoint. It gives the gate of one release step to a
 * session that has no access to the database. The database finds the trial
 * restaurant, the start of the step and the problems: see `feature_gate`.
 *
 * The response holds counts, times, problems and `secrets_ok` only. It has no
 * restaurant id, name, bank text, secret value or error text.
 *
 * No Deno imports: the unit tests run this file in Node.
 */
import { isServiceRoleBearer } from './cronAuth.ts';

/** The two values that the database cannot read. */
export interface Evidence {
  health_percent: number | null;
  secrets_ok: boolean;
}

interface Dependencies {
  secret: string | undefined;
  fetchGate: (feature: Feature, step: string, evidence: Evidence) => Promise<unknown>;
  /** One variable of the function environment. */
  readEnv: (name: string) => string | undefined;
}

/**
 * The variables that `punch_reminders` needs to send email and push messages.
 * `punch-reminders/index.ts` and `_shared/webPushHelper.ts` read them.
 */
export const SEND_SECRETS = [
  'SUPABASE_URL',
  'SUPABASE_SERVICE_ROLE_KEY',
  'RESEND_API_KEY',
  'VAPID_PUBLIC_KEY',
  'VAPID_PRIVATE_KEY',
  'VAPID_SUBJECT',
] as const;

/** The features of the report, with the variables that each one needs. */
export const FEATURES = {
  punch_reminders: SEND_SECRETS,
  // The job runs in the database and sends nothing. The health endpoint needs these two.
  auto_bank_transfers: ['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY'],
} as const;

export type Feature = keyof typeof FEATURES;

const isFeature = (value: string): value is Feature => Object.hasOwn(FEATURES, value);

const MIN_SECRET_LENGTH = 32;
const STEPS = ['record', 'demo', 'first', 'all'];
const PERCENT = /^\d{1,3}(\.\d+)?$/;

/** The only fields of the gate that the response can hold. */
const GATE_FIELDS = [
  'step',
  'ok',
  'problems',
  'mode_since',
  'window_start',
  'window_end',
  'records',
  'wrong',
  'not_known',
  'no_channel',
  'sent',
  'max_rows_in_run',
  'health_percent',
  'secrets_ok',
] as const;

const json = (status: number, body: Record<string, unknown>) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });

export function createGateReportResponder({ secret, fetchGate, readEnv }: Dependencies) {
  return async (req: Request): Promise<Response> => {
    // A short or missing secret refuses all requests. The compare takes the
    // same time for each wrong value of the same length.
    const isAllowed =
      (secret?.length ?? 0) >= MIN_SECRET_LENGTH &&
      isServiceRoleBearer(req.headers.get('Authorization'), secret as string);
    if (!isAllowed) return new Response(null, { status: 401 });
    if (req.method !== 'GET') return new Response(null, { status: 405, headers: { Allow: 'GET' } });

    const params = new URL(req.url).searchParams;
    const feature = params.get('feature') ?? '';
    if (!isFeature(feature)) return json(400, { error: 'invalid_feature' });
    const step = params.get('step') ?? '';
    if (!STEPS.includes(step)) return json(400, { error: 'invalid_step' });
    const health = params.get('health_percent');
    if (health !== null && !(PERCENT.test(health) && Number(health) <= 100)) {
      return json(400, { error: 'invalid_health_percent' });
    }

    try {
      const gate = await fetchGate(feature, step, {
        health_percent: health === null ? null : Number(health),
        // A boolean only. Do not give a value, a part of it or its length.
        secrets_ok: FEATURES[feature].every((name) => Boolean(readEnv(name))),
      });
      if (typeof gate !== 'object' || gate === null) throw new Error('the query gave no result');
      const values = gate as Record<string, unknown>;
      return json(200, Object.fromEntries(GATE_FIELDS.map((field) => [field, values[field] ?? null])));
    } catch (error) {
      console.error('factory-gate-report: failed:', (error as Error).message.slice(0, 500));
      return json(500, { error: 'report_failed' });
    }
  };
}
