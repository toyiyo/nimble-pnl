/**
 * The `factory-gate-report` endpoint. It gives the counts of one gate window to
 * a session that has no access to the database.
 *
 * The response holds counts, times, one restaurant id and `secrets_ok` only: no
 * candidate list, shift id, bank line id, employee id, name, secret value or error text.
 *
 * No Deno imports: the unit tests run this file in Node.
 */
import { isServiceRoleBearer } from './cronAuth.ts';

export interface GateCountsArgs {
  p_window_start: string;
  p_window_end: string;
  p_restaurant_id: string | null;
  p_mode: 'record' | 'on';
}

/** One `feature_releases` row of the feature. */
export interface ModeRow {
  restaurant_id: string | null;
  mode: string;
  updated_at: string;
}

interface Dependencies {
  secret: string | undefined;
  fetchCounts: (feature: Feature, args: GateCountsArgs) => Promise<unknown>;
  /** The global row, and the row of the restaurant when the id is not null. */
  fetchModeRows: (feature: Feature, restaurantId: string | null) => Promise<ModeRow[]>;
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

/** The features of the report. `rpc` gives the counts. `secrets` are the variables that the feature needs. */
export const FEATURES = {
  punch_reminders: { rpc: 'punch_reminders_gate_report', secrets: SEND_SECRETS },
  // The job runs in the database and sends nothing. The health endpoint needs these two.
  auto_bank_transfers: {
    rpc: 'auto_bank_transfers_gate_report',
    secrets: ['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY'],
  },
} as const;

export type Feature = keyof typeof FEATURES;

const isFeature = (value: string): value is Feature => Object.hasOwn(FEATURES, value);

const MIN_SECRET_LENGTH = 32;
const MAX_WINDOW_MS = 31 * 24 * 60 * 60 * 1000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ISO_TIME = /^(\d{4}-\d{2}-\d{2})T\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}:\d{2})$/;

/** The mode that the counts of each step read. */
const MODE_OF_STEP = new Map<string, GateCountsArgs['p_mode']>([
  ['record', 'record'],
  ['demo', 'on'],
  ['first', 'on'],
  ['all', 'on'],
]);

/**
 * A demo and the first step run in one restaurant, and `all` in all of them. A
 * record can run in one or in all. The request says which one, and the report does
 * not guess: a record of the wrong scope gives `mode_since` null.
 */
const STEPS_WITH_NO_ID = new Set(['record', 'all']);
const STEPS_WITH_ID = new Set(['record', 'demo', 'first']);

/** The only fields of the query result that the response can hold. */
const COUNT_FIELDS = [
  'mode',
  'restaurant_id',
  'window_start',
  'window_end',
  'records',
  'wrong',
  'not_known',
  'no_channel',
  'sent',
  'max_rows_in_run',
] as const;

const json = (status: number, body: Record<string, unknown>) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });

/** The time in ms of an ISO time with a zone, or NaN. */
function readTime(value: string | null): number {
  const date = ISO_TIME.exec(value ?? '')?.[1];
  if (!date) return Number.NaN;
  // Date.parse moves 30 February to March. Thus check the date itself.
  const day = new Date(`${date}T00:00:00Z`);
  if (Number.isNaN(day.getTime()) || !day.toISOString().startsWith(date)) return Number.NaN;
  return Date.parse(value as string);
}

/** Read the query parameters. A string result is the name of the bad one. */
function readInput(params: URLSearchParams): GateCountsArgs | string {
  const step = params.get('step') ?? '';
  const mode = MODE_OF_STEP.get(step);
  if (!mode) return 'step';
  const windowStart = params.get('window_start');
  const windowEnd = params.get('window_end');
  const start = readTime(windowStart);
  if (Number.isNaN(start)) return 'window_start';
  const length = readTime(windowEnd) - start;
  if (!(length > 0 && length <= MAX_WINDOW_MS)) return 'window_end';
  const restaurantId = params.get('restaurant_id');
  const isValidId =
    restaurantId === null ? STEPS_WITH_NO_ID.has(step) : STEPS_WITH_ID.has(step) && UUID.test(restaurantId);
  if (!isValidId) return 'restaurant_id';
  return {
    p_window_start: windowStart as string,
    p_window_end: windowEnd as string,
    p_restaurant_id: restaurantId,
    p_mode: mode,
  };
}

/**
 * The time when the mode of the step started, or null when the applicable row
 * has another mode. A restaurant row has priority over the global row. A record of
 * one restaurant needs its own row: the global row is a record of all restaurants.
 *
 * The time goes up to a whole second, because the counts give whole seconds. A
 * window that starts at this time is then not before it.
 */
function modeSince(rows: ModeRow[], { p_restaurant_id: id, p_mode: mode }: GateCountsArgs): string | null {
  const ownRow = rows.find((r) => id !== null && r.restaurant_id === id);
  const globalRow = rows.find((r) => r.restaurant_id === null);
  const row = id !== null && mode === 'record' ? ownRow : (ownRow ?? globalRow);
  if (!row || row.mode !== mode) return null;
  // Date.parse drops the microseconds. Thus read them from the text.
  const fraction = /\.(\d+)/.exec(row.updated_at)?.[1] ?? '';
  const whole = Date.parse(row.updated_at.replace(/\.\d+/, ''));
  const up = /[1-9]/.test(fraction) ? whole + 1000 : whole;
  return new Date(up).toISOString().replace('.000Z', 'Z');
}

export function createGateReportResponder({ secret, fetchCounts, fetchModeRows, readEnv }: Dependencies) {
  return async (req: Request): Promise<Response> => {
    // A short or missing secret refuses all requests. The compare takes the
    // same time for each wrong value of the same length.
    const isAllowed =
      (secret?.length ?? 0) >= MIN_SECRET_LENGTH &&
      isServiceRoleBearer(req.headers.get('Authorization'), secret as string);
    if (!isAllowed) return new Response(null, { status: 401 });
    if (req.method !== 'GET') return new Response(null, { status: 405, headers: { Allow: 'GET' } });

    const params = new URL(req.url).searchParams;
    // The daily session of the first feature sends no feature.
    const feature = params.get('feature') ?? 'punch_reminders';
    if (!isFeature(feature)) return json(400, { error: 'invalid_feature' });
    const args = readInput(params);
    if (typeof args === 'string') return json(400, { error: `invalid_${args}` });

    try {
      const [result, rows] = await Promise.all([fetchCounts(feature, args), fetchModeRows(feature, args.p_restaurant_id)]);
      if (typeof result !== 'object' || result === null) throw new Error('the query gave no row');
      const counts = result as Record<string, unknown>;
      return json(200, {
        ...Object.fromEntries(COUNT_FIELDS.map((field) => [field, counts[field]])),
        mode_since: modeSince(rows, args),
        // A boolean only. Do not give a value, a part of it or its length.
        secrets_ok: FEATURES[feature].secrets.every((name) => Boolean(readEnv(name))),
      });
    } catch (error) {
      console.error('factory-gate-report: failed:', (error as Error).message.slice(0, 500));
      return json(500, { error: 'report_failed' });
    }
  };
}
