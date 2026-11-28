// Field rules for the MCP shift template tools.
// These functions are pure. The SQL RPCs check the same rules again.
// SQL is authoritative. This module gives the preview and the row errors.

import { fromBase64Url, toBase64Url } from './hmacToken.ts';

export const MAX_TEMPLATE_ROWS = 50;
export const MAX_TEXT_LENGTH = 100;

const DAY_NAMES = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
// A TIME column can come back as "HH:MM:SS". The current row accepts it.
const DB_TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)(:[0-5]\d(\.\d+)?)?$/;

const INPUT_FIELDS = [
  'name',
  'position',
  'area',
  'days',
  'start_time',
  'end_time',
  'break_minutes',
  'staff_needed',
];
const PATCH_FIELDS = [...INPUT_FIELDS, 'template_id', 'is_active'];

export interface FieldError {
  field: string;
  message: string;
}

export interface RowError extends FieldError {
  index: number;
}

/** A normalized row. Field names match the `shift_templates` columns. */
export interface NormalizedTemplate {
  name: string;
  position: string;
  area: string | null;
  days: number[];
  start_time: string;
  end_time: string;
  break_duration: number;
  capacity: number;
  overnight: boolean;
}

export interface MergedTemplate extends NormalizedTemplate {
  is_active: boolean;
}

/** A current row, as the RPCs and the list query return it. */
export interface TemplateRow {
  id: string;
  name: string;
  position: string;
  area: string | null;
  days: number[];
  start_time: string;
  end_time: string;
  break_duration: number;
  capacity: number;
  is_active: boolean;
  updated_at: string;
}

export type FieldResult<T> = { ok: true; row: T } | { ok: false; errors: FieldError[] };

type SlotFields = Pick<NormalizedTemplate, 'position' | 'start_time' | 'end_time' | 'days' | 'area'>;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseText(value: unknown, field: string, errors: FieldError[]): string {
  if (typeof value !== 'string' || value.trim() === '') {
    errors.push({ field, message: `${field} is required and must be a non-empty string` });
    return '';
  }
  const text = value.trim();
  if (text.length > MAX_TEXT_LENGTH) {
    errors.push({ field, message: `${field} must be at most ${MAX_TEXT_LENGTH} characters` });
  }
  return text;
}

function parseArea(value: unknown, errors: FieldError[]): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') {
    errors.push({ field: 'area', message: 'area must be a string or null' });
    return null;
  }
  const text = value.trim();
  return text === '' ? null : text;
}

function parseDay(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isInteger(value) && value >= 0 && value <= 6 ? value : null;
  }
  if (typeof value === 'string') {
    const index = DAY_NAMES.indexOf(value.trim().toLowerCase());
    return index === -1 ? null : index;
  }
  return null;
}

function parseDays(value: unknown, errors: FieldError[]): number[] {
  const message = 'days must be a non-empty array of "sun".."sat" or 0-6 (0 = Sunday)';
  if (!Array.isArray(value) || value.length === 0) {
    errors.push({ field: 'days', message });
    return [];
  }
  const days = new Set<number>();
  for (const item of value) {
    const day = parseDay(item);
    if (day === null) {
      errors.push({ field: 'days', message: `${message}; got ${JSON.stringify(item)}` });
      return [];
    }
    days.add(day);
  }
  return [...days].sort((a, b) => a - b);
}

function parseTime(value: unknown, field: string, errors: FieldError[], pattern = TIME_RE): string {
  if (typeof value !== 'string' || !pattern.test(value)) {
    errors.push({ field, message: `${field} must be "HH:MM" in 24 h time` });
    return '';
  }
  return value.slice(0, 5);
}

function parseInteger(
  value: unknown,
  field: string,
  min: number,
  fallback: number,
  errors: FieldError[],
): number {
  if (value === undefined) return fallback;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min) {
    errors.push({ field, message: `${field} must be an integer >= ${min}` });
    return fallback;
  }
  return value;
}

function checkUnknownFields(raw: Record<string, unknown>, allowed: string[], errors: FieldError[]) {
  for (const key of Object.keys(raw)) {
    if (!allowed.includes(key)) {
      errors.push({ field: key, message: `unknown field ${key}; allowed: ${allowed.join(', ')}` });
    }
  }
}

function normalizeFields(
  raw: Record<string, unknown>,
  errors: FieldError[],
  timePattern = TIME_RE,
): NormalizedTemplate {
  const name = parseText(raw.name, 'name', errors);
  const position = parseText(raw.position, 'position', errors);
  const area = parseArea(raw.area, errors);
  const days = parseDays(raw.days, errors);
  const start_time = parseTime(raw.start_time, 'start_time', errors, timePattern);
  const end_time = parseTime(raw.end_time, 'end_time', errors, timePattern);
  if (start_time && end_time && start_time === end_time) {
    errors.push({ field: 'end_time', message: 'end_time must not equal start_time' });
  }
  const break_duration = parseInteger(raw.break_minutes, 'break_minutes', 0, 0, errors);
  const capacity = parseInteger(raw.staff_needed, 'staff_needed', 1, 1, errors);
  return {
    name,
    position,
    area,
    days,
    start_time,
    end_time,
    break_duration,
    capacity,
    overnight: Boolean(start_time && end_time && end_time < start_time),
  };
}

/** Normalize one create row (tool field names) to column names. */
export function normalizeTemplateInput(raw: unknown): FieldResult<NormalizedTemplate> {
  if (!isPlainObject(raw)) {
    return { ok: false, errors: [{ field: 'row', message: 'each row must be an object' }] };
  }
  const errors: FieldError[] = [];
  checkUnknownFields(raw, INPUT_FIELDS, errors);
  const row = normalizeFields(raw, errors);
  return errors.length ? { ok: false, errors } : { ok: true, row };
}

/** Merge an update patch (tool field names) into a current row, then validate the result. */
export function mergeTemplatePatch(
  current: TemplateRow,
  patch: Record<string, unknown>,
): FieldResult<MergedTemplate> {
  const errors: FieldError[] = [];
  checkUnknownFields(patch, PATCH_FIELDS, errors);
  if (patch.is_active !== undefined && typeof patch.is_active !== 'boolean') {
    errors.push({ field: 'is_active', message: 'is_active must be true or false' });
  }
  const merged: Record<string, unknown> = {
    name: current.name,
    position: current.position,
    area: current.area,
    days: current.days,
    start_time: current.start_time,
    end_time: current.end_time,
    break_minutes: current.break_duration,
    staff_needed: current.capacity,
  };
  for (const key of INPUT_FIELDS) {
    if (patch[key] !== undefined) merged[key] = patch[key];
  }
  // Patch times must be "HH:MM". Only the current times can carry seconds.
  for (const key of ['start_time', 'end_time']) {
    if (patch[key] !== undefined) parseTime(patch[key], key, errors);
  }
  const row = normalizeFields(merged, errors, DB_TIME_RE);
  const is_active = typeof patch.is_active === 'boolean' ? patch.is_active : current.is_active;
  const unique = dedupeErrors(errors);
  return unique.length ? { ok: false, errors: unique } : { ok: true, row: { ...row, is_active } };
}

function dedupeErrors(errors: FieldError[]): FieldError[] {
  const seen = new Set<string>();
  return errors.filter((e) => {
    const key = `${e.field}\u0000${e.message}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * The slot key. It matches the partial unique index on active rows:
 * (restaurant_id, position, start_time, end_time, days, COALESCE(area, '')).
 * The caller scopes keys to one restaurant. `days` must be sorted.
 */
export function slotKey(row: SlotFields): string {
  return JSON.stringify([
    row.position,
    row.start_time.slice(0, 5),
    row.end_time.slice(0, 5),
    row.days,
    row.area ?? '',
  ]);
}

export interface SlotCandidate {
  /** The template id for an update row. Omit for a create row. */
  id?: string;
  key: string;
  active: boolean;
}

/**
 * Check the slot of each row in batch order, as the SQL statements run.
 * `existing` holds the active templates of the restaurant before the batch.
 * The unique index is partial, so Postgres checks each row at once.
 * Thus a swap of 2 slots in one batch fails.
 */
export function checkSlotsInOrder(
  rows: SlotCandidate[],
  existing: { id: string; key: string }[],
): RowError[] {
  const taken = new Map<string, string>();
  for (const e of existing) taken.set(e.id, e.key);
  const errors: RowError[] = [];
  rows.forEach((row, index) => {
    const ownId = row.id ?? `new:${index}`;
    if (!row.active) {
      taken.delete(ownId);
      return;
    }
    for (const [id, key] of taken) {
      if (id !== ownId && key === row.key) {
        errors.push({
          index,
          field: 'slot',
          message:
            `row ${index}: another active template has this slot (position, times, days, area). ` +
            'To swap 2 slots, move one to a temporary time first, or use 2 calls.',
        });
        return;
      }
    }
    taken.set(ownId, row.key);
  });
  return errors;
}

/** Check that a batch has 1 to MAX_TEMPLATE_ROWS rows. Returns an error message or null. */
export function checkRowCount(value: unknown, field: string): string | null {
  if (!Array.isArray(value)) return `${field} must be an array`;
  if (value.length < 1 || value.length > MAX_TEMPLATE_ROWS) {
    return `${field} must have 1 to ${MAX_TEMPLATE_ROWS} rows; got ${value.length}`;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Preview token. The token is base64url JSON. It is not signed: the SQL stale
// check is the guard, and a forged fingerprint can only make the RPC fail.

export const PREVIEW_TOKEN_TTL_SECONDS = 15 * 60;

export type PreviewErrorCode = 'PREVIEW_REQUIRED' | 'PREVIEW_MISMATCH' | 'PREVIEW_EXPIRED';

/** The fingerprint of one current row. Hard delete adds the two hashes. */
export interface PreviewFingerprint {
  id: string;
  updated_at: string;
  shifts_hash?: string;
  claims_hash?: string;
}

export interface PreviewTokenPayload {
  v: 1;
  tool: string;
  user_id: string;
  exp: number;
  args_sha256: string;
  rows: PreviewFingerprint[];
}

export interface PreviewTokenExpectation {
  tool: string;
  userId: string;
  argsHash: string;
  /** Unix time in seconds. */
  now: number;
}

export type PreviewTokenResult =
  | { ok: true; payload: PreviewTokenPayload }
  | { ok: false; code: PreviewErrorCode; message: string };

/** JSON with sorted object keys, so equal values give equal text. */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (isPlainObject(value)) {
    const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

/** SHA-256 hex of the normalized rows. Call it after trim, day parse, and merge. */
export async function canonicalArgsHash(normalizedArgs: unknown): Promise<string> {
  const bytes = new TextEncoder().encode(canonicalJson(normalizedArgs));
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function encodePreviewToken(payload: PreviewTokenPayload): string {
  return toBase64Url(new TextEncoder().encode(JSON.stringify(payload)));
}

function isFingerprint(value: unknown): value is PreviewFingerprint {
  return (
    isPlainObject(value) &&
    typeof value.id === 'string' &&
    typeof value.updated_at === 'string' &&
    (value.shifts_hash === undefined || typeof value.shifts_hash === 'string') &&
    (value.claims_hash === undefined || typeof value.claims_hash === 'string')
  );
}

function parsePayload(token: string): PreviewTokenPayload | null {
  try {
    const parsed: unknown = JSON.parse(new TextDecoder().decode(fromBase64Url(token)));
    if (
      isPlainObject(parsed) &&
      parsed.v === 1 &&
      typeof parsed.tool === 'string' &&
      typeof parsed.user_id === 'string' &&
      typeof parsed.exp === 'number' &&
      typeof parsed.args_sha256 === 'string' &&
      Array.isArray(parsed.rows) &&
      parsed.rows.every(isFingerprint)
    ) {
      return parsed as unknown as PreviewTokenPayload;
    }
  } catch {
    // A bad token falls through to null.
  }
  return null;
}

/** Decode a token and check it against the confirm call. */
export function decodePreviewToken(
  token: unknown,
  expected: PreviewTokenExpectation,
): PreviewTokenResult {
  const payload = typeof token === 'string' && token !== '' ? parsePayload(token) : null;
  if (!payload) {
    return {
      ok: false,
      code: 'PREVIEW_REQUIRED',
      message: 'Call the tool with preview: true first, then send its preview_token.',
    };
  }
  if (payload.exp < expected.now || payload.user_id !== expected.userId) {
    return {
      ok: false,
      code: 'PREVIEW_EXPIRED',
      message: 'The preview expired. Call the tool with preview: true again.',
    };
  }
  if (payload.tool !== expected.tool || payload.args_sha256 !== expected.argsHash) {
    return {
      ok: false,
      code: 'PREVIEW_MISMATCH',
      message: 'The arguments do not match the preview. Call the tool with preview: true again.',
    };
  }
  return { ok: true, payload };
}

// ---------------------------------------------------------------------------
// Preview builders. These functions are pure. The tool loads the data and
// passes it in. Output field names match the tool fields, not the columns.

const DAY_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MAX_SHIFT_SAMPLES = 10;

/** One row of `mcp_shift_template_impact`. */
export interface TemplateImpact {
  template_id: string;
  updated_at_text: string;
  shifts_hash: string;
  claims_hash: string;
  linked_shifts: number;
  future_linked_shifts: number;
  published_linked_shifts: number;
  claims_pending: number;
  claims_approved: number;
  claims_rejected: number;
  claims_cancelled: number;
}

/** A linked future shift. The times are `timestamptz` values. */
export interface LinkedShiftSample {
  start_time: string;
  end_time: string;
  employee_name: string | null;
  is_published: boolean;
}

export interface TemplateView {
  name: string;
  position: string;
  area: string | null;
  days: string[];
  start_time: string;
  end_time: string;
  break_minutes: number;
  staff_needed: number;
  overnight: boolean;
}

export interface CreatePreview {
  tz: string;
  templates: TemplateView[];
  summary: string;
}

export interface FieldChange {
  before: unknown;
  after: unknown;
}

export interface LocalShiftSample {
  date: string;
  start: string;
  end: string;
  employee_name: string | null;
  published: boolean;
}

export interface UpdatePreviewRow {
  template_id: string;
  name: string;
  changes: Record<string, FieldChange>;
  linked_shifts?: { count: number; samples: LocalShiftSample[]; notes: string[] };
  open_spots?: { upcoming_open_spots_28_days: number; change_per_slot_day: number; text: string };
}

export interface UpdatePreviewInput {
  current: TemplateRow;
  merged: MergedTemplate;
  linkedShifts?: { count: number; samples: LinkedShiftSample[] };
  openSpots?: number;
}

export interface UpdatePreview {
  tz: string;
  templates: UpdatePreviewRow[];
}

export type DeleteMode = 'hide' | 'delete';

export interface DeletePreviewInput {
  template: TemplateRow;
  impact: TemplateImpact;
  pendingClaimNames?: string[];
  openSpots?: number;
}

export interface DeletePreviewRow {
  template_id: string;
  name: string;
  claims: { pending: number; approved: number; rejected: number; cancelled: number };
  linked_shifts: { total: number; future: number; published: number };
  upcoming_open_spots_28_days: number;
  pending_claim_names: string[];
  impact: string[];
}

export interface DeletePreview {
  tz: string;
  mode: DeleteMode;
  templates: DeletePreviewRow[];
}

const LINKED_SHIFT_NOTES = [
  'These shifts keep their current hours.',
  'The planner shows them as drifted from the template.',
  'No one-step way exists to move them after this change. The planner cascade moves only shifts that match the old hours.',
  'To move them with the template, use the planner edit dialog instead of this tool.',
];

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? '' : 's'}`;
}

function hhmm(time: string): string {
  return time.slice(0, 5);
}

function dayLabels(days: number[]): string[] {
  return [...days].sort((a, b) => a - b).map((d) => DAY_LABELS[d]);
}

function toView(row: NormalizedTemplate): TemplateView {
  return {
    name: row.name,
    position: row.position,
    area: row.area,
    days: dayLabels(row.days),
    start_time: hhmm(row.start_time),
    end_time: hhmm(row.end_time),
    break_minutes: row.break_duration,
    staff_needed: row.capacity,
    overnight: row.overnight,
  };
}

function localParts(iso: string, tz: string): { date: string; time: string } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(iso));
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return { date: `${get('year')}-${get('month')}-${get('day')}`, time: `${get('hour')}:${get('minute')}` };
}

function toLocalSample(sample: LinkedShiftSample, tz: string): LocalShiftSample {
  const start = localParts(sample.start_time, tz);
  return {
    date: start.date,
    start: start.time,
    end: localParts(sample.end_time, tz).time,
    employee_name: sample.employee_name,
    published: sample.is_published,
  };
}

export function buildCreatePreview(rows: NormalizedTemplate[], tz: string): CreatePreview {
  const spots = rows.reduce((sum, row) => sum + row.capacity * row.days.length, 0);
  return {
    tz,
    templates: rows.map(toView),
    summary: `${plural(rows.length, 'slot')}, ${plural(spots, 'staff spot')} per week`,
  };
}

function diffRow(current: TemplateRow, merged: MergedTemplate): Record<string, FieldChange> {
  const pairs: [string, unknown, unknown][] = [
    ['name', current.name, merged.name],
    ['position', current.position, merged.position],
    ['area', current.area, merged.area],
    ['days', dayLabels(current.days), dayLabels(merged.days)],
    ['start_time', hhmm(current.start_time), hhmm(merged.start_time)],
    ['end_time', hhmm(current.end_time), hhmm(merged.end_time)],
    ['break_minutes', current.break_duration, merged.break_duration],
    ['staff_needed', current.capacity, merged.capacity],
    ['is_active', current.is_active, merged.is_active],
  ];
  const changes: Record<string, FieldChange> = {};
  for (const [field, before, after] of pairs) {
    if (JSON.stringify(before) !== JSON.stringify(after)) changes[field] = { before, after };
  }
  return changes;
}

export function buildUpdatePreview(items: UpdatePreviewInput[], tz: string): UpdatePreview {
  const templates = items.map(({ current, merged, linkedShifts, openSpots }) => {
    const changes = diffRow(current, merged);
    const row: UpdatePreviewRow = { template_id: current.id, name: merged.name, changes };
    const hoursChanged = 'days' in changes || 'start_time' in changes || 'end_time' in changes;
    if (hoursChanged && linkedShifts) {
      row.linked_shifts = {
        count: linkedShifts.count,
        samples: linkedShifts.samples.slice(0, MAX_SHIFT_SAMPLES).map((s) => toLocalSample(s, tz)),
        notes: LINKED_SHIFT_NOTES,
      };
    }
    if ('staff_needed' in changes) {
      const open = openSpots ?? 0;
      const delta = merged.capacity - current.capacity;
      const sign = delta > 0 ? '+' : '';
      row.open_spots = {
        upcoming_open_spots_28_days: open,
        change_per_slot_day: delta,
        text:
          `The template has ${plural(open, 'open spot')} in the next 28 days. ` +
          `Each slot day changes by ${sign}${delta} spots.`,
      };
    }
    return row;
  });
  return { tz, templates };
}

function hideImpact(): string[] {
  return [
    'The template leaves the planner grid, the open spots, and the AI scheduler.',
    'Linked shifts stay and keep their link.',
    'Pending claims stay, but no manager can approve them while the template is hidden.',
    'To restore the template, call update_shift_template with is_active: true.',
  ];
}

function deleteImpact(row: DeletePreviewRow): string[] {
  const c = row.claims;
  const totalClaims = c.pending + c.approved + c.rejected + c.cancelled;
  const names = row.pending_claim_names.length ? ` Pending claims: ${row.pending_claim_names.join(', ')}.` : '';
  const s = row.linked_shifts;
  return [
    `All ${plural(totalClaims, 'claim')} on the template are deleted (${c.pending} pending, ` +
      `${c.approved} approved, ${c.rejected} rejected, ${c.cancelled} cancelled).${names} ` +
      'This cannot be undone.',
    `${plural(s.total, 'linked shift')} stay, and their link is cleared ` +
      `(${s.future} future, ${s.published} published). Each published shift gets one change-log row.`,
    `${plural(row.upcoming_open_spots_28_days, 'upcoming open spot')} in the next 28 days go away.`,
    'An earlier hour cascade can still be undone for its shifts. The undo cannot restore the template.',
  ];
}

export function buildDeletePreview(mode: DeleteMode, items: DeletePreviewInput[], tz: string): DeletePreview {
  const templates = items.map(({ template, impact, pendingClaimNames, openSpots }) => {
    const row: DeletePreviewRow = {
      template_id: template.id,
      name: template.name,
      claims: {
        pending: impact.claims_pending,
        approved: impact.claims_approved,
        rejected: impact.claims_rejected,
        cancelled: impact.claims_cancelled,
      },
      linked_shifts: {
        total: impact.linked_shifts,
        future: impact.future_linked_shifts,
        published: impact.published_linked_shifts,
      },
      upcoming_open_spots_28_days: openSpots ?? 0,
      pending_claim_names: pendingClaimNames ?? [],
      impact: [],
    };
    row.impact = mode === 'hide' ? hideImpact() : deleteImpact(row);
    return row;
  });
  return { tz, mode, templates };
}
