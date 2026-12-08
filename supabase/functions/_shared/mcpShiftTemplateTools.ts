// The MCP shift template tools: field rules, the preview token, the preview
// builders, the loaders, and the tool entry. The field rules, the token code,
// and the preview builders are pure. The loaders and the entry call Supabase.
// The SQL RPCs check the same rules again. SQL is authoritative.

import { fromBase64Url, toBase64Url } from './hmacToken.ts';
import { addDaysToDateStr } from './labor/restaurantClock.ts';
import { ymdInTimeZone } from './restaurantDate.ts';
import type { ShiftTemplateWriteToolName } from './shiftTemplateToolDefs.ts';
import { hasCapability } from './tools-registry.ts';

export const MAX_TEMPLATE_ROWS = 50;
export const MAX_TEXT_LENGTH = 100;

const DAY_NAMES = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
// The same pattern as mcp_shift_template_lock_rows in SQL.
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// The upper limit of a Postgres integer column.
const MAX_DB_INTEGER = 2147483647;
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

/**
 * Parse a time. A tool input must be "HH:MM". The DB_TIME_RE pattern also
 * accepts a stored "HH:MM:SS" value and keeps it as it is, with its seconds.
 */
function parseTime(value: unknown, field: string, errors: FieldError[], pattern = TIME_RE): string {
  if (typeof value !== 'string' || !pattern.test(value)) {
    errors.push({ field, message: `${field} must be "HH:MM" in 24 h time` });
    return '';
  }
  return value;
}

/** A time as "HH:MM:SS", so that "11:00" and "11:00:00" compare equal, as the SQL TIME type does. */
export function fullTime(time: string): string {
  return time.length === 5 ? `${time}:00` : time;
}

function parseInteger(
  value: unknown,
  field: string,
  min: number,
  fallback: number,
  errors: FieldError[],
): number {
  if (value === undefined) return fallback;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > MAX_DB_INTEGER) {
    errors.push({ field, message: `${field} must be an integer from ${min} to ${MAX_DB_INTEGER}` });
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
  if (start_time && end_time && fullTime(start_time) === fullTime(end_time)) {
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
    overnight: Boolean(start_time && end_time && fullTime(end_time) < fullTime(start_time)),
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

/** Merge an update patch (tool field names) into a current row, then check the result. */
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
  // An unpatched time keeps its stored value, so the write keeps its seconds.
  for (const key of ['start_time', 'end_time']) {
    if (patch[key] !== undefined) parseTime(patch[key], key, errors);
  }
  const row = normalizeFields(merged, errors, DB_TIME_RE);
  const is_active = typeof patch.is_active === 'boolean' ? patch.is_active : current.is_active;
  const unique = dedupeErrors(errors);
  return unique.length ? { ok: false, errors: unique } : { ok: true, row: { ...row, is_active } };
}

/** The merged column that holds each patch field. */
const PATCH_COLUMN: Record<string, keyof MergedTemplate> = {
  name: 'name',
  position: 'position',
  area: 'area',
  days: 'days',
  start_time: 'start_time',
  end_time: 'end_time',
  break_minutes: 'break_duration',
  staff_needed: 'capacity',
  is_active: 'is_active',
};

/**
 * The normalized values of the fields that a patch sets, by column name.
 * The update args hash uses this, not the merged row. Thus a planner edit of
 * a field that the patch does not set gives STALE_PREVIEW, not PREVIEW_MISMATCH.
 */
export function patchedColumns(patch: Record<string, unknown>, merged: MergedTemplate): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [field, column] of Object.entries(PATCH_COLUMN)) {
    if (patch[field] !== undefined) out[column] = merged[column];
  }
  return out;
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
 * The caller scopes keys to one restaurant. Pass `days` in the order that SQL
 * stores or writes them: SQL compares the arrays as they are. The key keeps
 * the seconds of a time, and "11:00" gives the same key as "11:00:00".
 */
export function slotKey(row: SlotFields): string {
  return JSON.stringify([
    row.position,
    fullTime(row.start_time),
    fullTime(row.end_time),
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
// Preview token. The token is base64url JSON. It is not signed. The
// fingerprint is a stale-state check: SQL rejects a fingerprint that differs
// from the current rows. A match does not prove that this server issued the
// preview. The edit:scheduling check and RLS in SQL guard every write.

export const PREVIEW_TOKEN_TTL_SECONDS = 15 * 60;

export type PreviewErrorCode = 'PREVIEW_REQUIRED' | 'PREVIEW_MISMATCH' | 'PREVIEW_EXPIRED';

/** The fingerprint of one current row. Hard delete adds the two hashes. */
export interface PreviewFingerprint {
  id: string;
  updated_at: string;
  shifts_hash?: string;
  claims_hash?: string;
  /** apply_week_template: the hash of the template employees that are active. */
  active_hash?: string;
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
    (value.claims_hash === undefined || typeof value.claims_hash === 'string') &&
    (value.active_hash === undefined || typeof value.active_hash === 'string')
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

/**
 * The rows of a token, with no check of the user, the expiry, or the args.
 * Null for a bad token. Use it only to choose between two errors; the
 * confirm still calls decodePreviewToken.
 */
export function peekPreviewTokenRows(token: unknown): PreviewFingerprint[] | null {
  return typeof token === 'string' && token !== '' ? parsePayload(token)?.rows ?? null : null;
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

const DAY_LABELS = DAY_NAMES.map((d) => d[0].toUpperCase() + d.slice(1));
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
  /** `notes` is absent when the preview holds one shared `linked_shift_notes` list. */
  linked_shifts?: { count: number; samples: LocalShiftSample[]; notes?: string[] };
  /**
   * `capacity_change_per_slot_day` is the staff_needed change, not an open-spot
   * change: filled spots stay filled. It is null when the template is hidden after the update.
   */
  open_spots?: { upcoming_open_spots_28_days: number; capacity_change_per_slot_day: number | null; text: string };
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
  /** Set in a compact preview: the linked-shift notes once, not once per row. */
  linked_shift_notes?: string[];
  /** Set in a compact preview: each row shows at most this many shift samples. */
  shift_samples_cut_to?: number;
}

/** Options for a compact update preview. The tool uses them when the full preview is too large. */
export interface UpdatePreviewOptions {
  maxSamples?: number;
  sharedNotes?: boolean;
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

/** "HH:MM", or the full value when the seconds are not zero. */
function displayTime(time: string): string {
  const full = fullTime(time);
  return full.slice(5) === ':00' ? full.slice(0, 5) : full;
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

// One formatter per time zone. A new Intl.DateTimeFormat costs CPU time.
const LOCAL_FORMATTERS = new Map<string, Intl.DateTimeFormat>();

function localFormatter(tz: string): Intl.DateTimeFormat {
  let formatter = LOCAL_FORMATTERS.get(tz);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
    LOCAL_FORMATTERS.set(tz, formatter);
  }
  return formatter;
}

function localParts(iso: string, tz: string): { date: string; time: string } {
  const parts = localFormatter(tz).formatToParts(new Date(iso));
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
    ['start_time', displayTime(current.start_time), displayTime(merged.start_time)],
    ['end_time', displayTime(current.end_time), displayTime(merged.end_time)],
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

/** True when the update changes the days or the hours of the template. */
export function hoursChanged(current: TemplateRow, merged: MergedTemplate): boolean {
  const changes = diffRow(current, merged);
  return 'days' in changes || 'start_time' in changes || 'end_time' in changes;
}

export function buildUpdatePreview(
  items: UpdatePreviewInput[],
  tz: string,
  { maxSamples = MAX_SHIFT_SAMPLES, sharedNotes = false }: UpdatePreviewOptions = {},
): UpdatePreview {
  const templates = items.map(({ current, merged, linkedShifts, openSpots }) => {
    const changes = diffRow(current, merged);
    const row: UpdatePreviewRow = { template_id: current.id, name: merged.name, changes };
    const hoursChange = 'days' in changes || 'start_time' in changes || 'end_time' in changes;
    if (hoursChange && linkedShifts) {
      row.linked_shifts = {
        count: linkedShifts.count,
        samples: linkedShifts.samples.slice(0, Math.min(maxSamples, MAX_SHIFT_SAMPLES)).map((s) => toLocalSample(s, tz)),
        ...(sharedNotes ? {} : { notes: LINKED_SHIFT_NOTES }),
      };
    }
    if ('staff_needed' in changes) row.open_spots = openSpotsChange(current, merged, openSpots ?? 0);
    return row;
  });
  const preview: UpdatePreview = { tz, templates };
  if (sharedNotes && templates.some((t) => t.linked_shifts)) preview.linked_shift_notes = LINKED_SHIFT_NOTES;
  if (maxSamples < MAX_SHIFT_SAMPLES) preview.shift_samples_cut_to = maxSamples;
  return preview;
}

/** The capacity effect of a staff_needed change. A hidden template has no open spots. */
function openSpotsChange(
  current: TemplateRow,
  merged: MergedTemplate,
  open: number,
): NonNullable<UpdatePreviewRow['open_spots']> {
  if (!merged.is_active) {
    const lost = current.is_active ? `Its ${plural(open, 'open spot')} in the next 28 days go away. ` : '';
    return {
      upcoming_open_spots_28_days: open,
      capacity_change_per_slot_day: null,
      text:
        `The template is hidden after the update, so it gives no open spots. ${lost}` +
        'The new staff_needed applies when the template is active again.',
    };
  }
  const delta = merged.capacity - current.capacity;
  const sign = delta > 0 ? '+' : '';
  return {
    upcoming_open_spots_28_days: open,
    capacity_change_per_slot_day: delta,
    text:
      `The template has ${plural(open, 'open spot')} in the next 28 days. ` +
      `The capacity of each slot day changes by ${sign}${delta} staff spots. ` +
      'This is not the open-spot change: filled spots stay filled, so the open spots can change by less.',
  };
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

// ---------------------------------------------------------------------------
// Loaders and the tool entry. The capability check runs before any read.
// RPC errors map by `error.code` (the SQLSTATE), never by HTTP status.

// deno-lint-ignore no-explicit-any
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Client = any; // The Supabase client. The query builder chains have no shared narrow type here.
// deno-lint-ignore no-explicit-any
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type ToolResult = { ok: true; data: any } | { ok: false; error: Record<string, any> }; // JSON for the model; the shape changes per tool.
type ToolFailure = Extract<ToolResult, { ok: false }>;

const TEMPLATE_COLUMNS =
  'id, name, position, area, days, start_time, end_time, break_duration, capacity, is_active, updated_at';
/** Rows per list page. A full page with long text must fit the text budget. */
const LIST_PAGE_SIZE = 100;
/** The cursor holds area and position as text up to this length. A longer value makes an id-only cursor. */
const CURSOR_TEXT_MAX = 1000;
/** A list row that alone is over the text budget shows at most this many characters per text field. */
const LIST_TEXT_ABBREVIATION = 200;
// The MCP handler cuts a tool result at 40,000 characters (MAX_TOOL_TEXT_CHARS
// in mcpHandler.ts). A cut preview loses its preview_token, so a preview must
// fit below this budget. The margin covers the result wrapper.
export const PREVIEW_TEXT_BUDGET = 36_000;
const OPEN_SPOT_DAYS = 28;
const WRITE_RPC_BY_TOOL: Record<ShiftTemplateWriteToolName, string> = {
  create_shift_template: 'mcp_create_shift_templates',
  update_shift_template: 'mcp_update_shift_templates',
  delete_shift_template: 'mcp_delete_shift_templates',
};

function fail(code: string, message: string, extra: Record<string, unknown> = {}): ToolResult {
  return { ok: false, error: { code, message, ...extra } };
}

const SQLSTATE_CODES: Record<string, string> = {
  PT409: 'STALE_PREVIEW',
  '23505': 'SLOT_TAKEN',
  P0002: 'NOT_FOUND',
  '22023': 'INVALID_ARGUMENTS',
  '42501': 'TOOL_PERMISSION_DENIED',
  '40P01': 'CONFLICT_RETRY',
  '55P03': 'CONFLICT_RETRY',
};

const SQLSTATE_HINTS: Record<string, string> = {
  STALE_PREVIEW: 'The data changed after the preview. Call the tool with preview: true again.',
  CONFLICT_RETRY: 'Another write held a lock. No row changed. Call the tool with preview: true again.',
};

/** Map a PostgREST error to a tool error by its SQLSTATE. */
export function mapShiftTemplateRpcError(error: { code?: string; message?: string }): ToolFailure {
  const code = SQLSTATE_CODES[error.code ?? ''] ?? 'INTERNAL_ERROR';
  const message = SQLSTATE_HINTS[code] ?? error.message ?? 'The database call failed.';
  const extra = code === 'TOOL_PERMISSION_DENIED' ? { required_capability: 'edit:scheduling' } : {};
  return { ok: false, error: { code, message, sqlstate: error.code ?? null, ...extra } };
}

/** Throw a load error, so the entry turns it into one tool error. */
function must<T>(res: { data: T | null; error: { message: string } | null }, what: string): T {
  if (res.error) throw new Error(`Failed to load ${what}: ${res.error.message}`);
  return (res.data ?? []) as T;
}

function isOvernight(row: { start_time: string; end_time: string }): boolean {
  return hhmm(row.end_time) < hhmm(row.start_time);
}

function rowToNormalized(row: TemplateRow): NormalizedTemplate {
  return { ...row, start_time: hhmm(row.start_time), end_time: hhmm(row.end_time), overnight: isOvernight(row) };
}

function toRpcRow(row: NormalizedTemplate): Record<string, unknown> {
  const { overnight: _overnight, ...rest } = row;
  return rest;
}

async function loadTemplates(supabase: Client, restaurantId: string, ids: string[]): Promise<TemplateRow[]> {
  const res = await supabase.from('shift_templates').select(TEMPLATE_COLUMNS).eq('restaurant_id', restaurantId).in('id', ids);
  return must<TemplateRow[]>(res, 'shift templates');
}

async function loadActiveSlots(supabase: Client, restaurantId: string): Promise<{ id: string; key: string }[]> {
  const res = await supabase
    .from('shift_templates')
    .select('id, position, area, days, start_time, end_time')
    .eq('restaurant_id', restaurantId)
    .eq('is_active', true);
  const rows = must<TemplateRow[]>(res, 'active shift templates');
  // The stored values, with no sort and no cut of the seconds: SQL compares them as stored.
  return rows.map((r) => ({ id: r.id, key: slotKey(r) }));
}

/** One impact RPC call for the whole batch. */
async function loadImpact(supabase: Client, restaurantId: string, ids: string[]): Promise<Map<string, TemplateImpact>> {
  if (!ids.length) return new Map();
  const res = await supabase.rpc('mcp_shift_template_impact', { p_restaurant_id: restaurantId, p_template_ids: ids });
  const rows = must<TemplateImpact[]>(res, 'template impact');
  return new Map(rows.map((r) => [r.template_id, r]));
}

/** Open spots for the next 28 days, from today in `tz`, per template. */
async function loadOpenSpots(supabase: Client, restaurantId: string, tz: string, now: Date): Promise<Map<string, number>> {
  const start = ymdInTimeZone(now, tz);
  const res = await supabase.rpc('get_open_shifts', {
    p_restaurant_id: restaurantId,
    p_week_start: start,
    p_week_end: addDaysToDateStr(start, OPEN_SPOT_DAYS - 1),
  });
  const rows = must<{ template_id: string; open_spots: number }[]>(res, 'open spots');
  const out = new Map<string, number>();
  for (const r of rows) out.set(r.template_id, (out.get(r.template_id) ?? 0) + Number(r.open_spots ?? 0));
  return out;
}

/**
 * The first future linked shifts of each template, at most MAX_SHIFT_SAMPLES
 * per template. One query per template: a template with many shifts then
 * cannot take the samples of another template.
 */
async function loadShiftSamples(
  supabase: Client,
  restaurantId: string,
  ids: string[],
  now: Date,
): Promise<Map<string, LinkedShiftSample[]>> {
  const lists = await Promise.all(
    ids.map(async (id) => {
      const res = await supabase
        .from('shifts')
        .select('start_time, end_time, is_published, employee:employees(name)')
        .eq('restaurant_id', restaurantId)
        .eq('shift_template_id', id)
        .gt('start_time', now.toISOString())
        .order('start_time')
        .limit(MAX_SHIFT_SAMPLES);
      const rows = must<
        { start_time: string; end_time: string; is_published: boolean; employee: { name: string } | null }[]
      >(res, 'linked shifts');
      const samples: LinkedShiftSample[] = rows.map((r) => ({
        start_time: r.start_time,
        end_time: r.end_time,
        employee_name: r.employee?.name ?? null,
        is_published: r.is_published,
      }));
      return [id, samples] as const;
    }),
  );
  return new Map(lists);
}

async function loadPendingClaimNames(supabase: Client, restaurantId: string, ids: string[]): Promise<Map<string, string[]>> {
  const res = await supabase
    .from('open_shift_claims')
    .select('shift_template_id, employee:employees!claimed_by_employee_id(name)')
    .eq('restaurant_id', restaurantId)
    .in('shift_template_id', ids)
    .eq('status', 'pending_approval');
  const rows = must<{ shift_template_id: string; employee: { name: string } | null }[]>(res, 'pending claims');
  const out = new Map<string, string[]>();
  for (const r of rows) {
    if (!r.employee?.name) continue;
    out.set(r.shift_template_id, [...(out.get(r.shift_template_id) ?? []), r.employee.name]);
  }
  return out;
}

async function currentUserId(supabase: Client): Promise<string | null> {
  const { data } = await supabase.auth.getUser();
  return data?.user?.id ?? null;
}

function isWriteToolName(name: string): name is ShiftTemplateWriteToolName {
  return Object.prototype.hasOwnProperty.call(WRITE_RPC_BY_TOOL, name);
}

interface WriteContext {
  name: ShiftTemplateWriteToolName;
  args: Record<string, unknown>;
  restaurantId: string;
  supabase: Client;
  tz: string;
  now: Date;
}

/** Preview: make the token. Confirm: check the token, then call the write RPC. */
interface PreviewConfirmSteps {
  normalizedArgs: unknown;
  /** `compact` holds smaller forms of `data`, largest first, for a preview over the text budget. */
  preview: () => Promise<{ data: object; rows: PreviewFingerprint[]; compact?: object[] }>;
  rpcParams: (payload: PreviewTokenPayload) => Record<string, unknown>;
  /** The template ids the token rows must hold, in order. Create has none. */
  tokenIds?: string[];
}

async function previewOrConfirm(
  ctx: WriteContext,
  { normalizedArgs, preview, rpcParams, tokenIds = [] }: PreviewConfirmSteps,
): Promise<ToolResult> {
  const userId = await currentUserId(ctx.supabase);
  if (!userId) return fail('TOOL_PERMISSION_DENIED', 'No signed-in user.', { required_capability: 'edit:scheduling' });
  const argsHash = await canonicalArgsHash(normalizedArgs);
  const nowSec = Math.floor(ctx.now.getTime() / 1000);

  if (ctx.args.preview === true) {
    const built = await preview();
    const preview_token = encodePreviewToken({
      v: 1, tool: ctx.name, user_id: userId, exp: nowSec + PREVIEW_TOKEN_TTL_SECONDS, args_sha256: argsHash, rows: built.rows,
    });
    for (const data of [built.data, ...(built.compact ?? [])]) {
      const result = { preview: true, ...data, preview_token };
      if (JSON.stringify(result).length <= PREVIEW_TEXT_BUDGET) return { ok: true, data: result };
    }
    return fail(
      'PREVIEW_TOO_LARGE',
      'The preview is too large for one tool result. No row changed. Split the batch into smaller calls.',
    );
  }
  if (ctx.args.confirmed !== true) {
    return fail('INVALID_ARGUMENTS', 'Set preview: true first. Then send confirmed: true with the preview_token.');
  }
  const decoded = decodePreviewToken(ctx.args.preview_token, { tool: ctx.name, userId, argsHash, now: nowSec });
  if (!decoded.ok) return fail(decoded.code, decoded.message);
  // The args hash does not cover the token rows. Bind their ids to the arguments.
  if (!sameIds(decoded.payload.rows.map((r) => r.id), tokenIds)) {
    return fail('PREVIEW_MISMATCH', 'The preview_token rows do not match the arguments. Call the tool with preview: true again.');
  }
  const { data, error } = await ctx.supabase.rpc(WRITE_RPC_BY_TOOL[ctx.name], rpcParams(decoded.payload));
  if (error) return mapShiftTemplateRpcError(error);
  return { ok: true, data: { tz: ctx.tz, ...data } };
}

function sameIds(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((id, index) => id === b[index]);
}

function rowErrors(errors: RowError[]): ToolResult {
  return fail('INVALID_ARGUMENTS', 'One or more rows are not valid. No row changed.', { errors });
}

/** A preview step stops with a full tool result through this signal. */
class ToolResultSignal extends Error {
  constructor(readonly result: ToolResult) {
    super('tool result');
  }
}

// ---------------------------------------------------------------------------
// List cursor. It is a keyset cursor: base64url JSON of the sort key of the
// last returned row (area, start_time, position, id). The next page starts
// after that key, with the same filters and the same order. Thus a row that
// leaves the result between calls does not make the next page skip a row.

/** The sort key of a list row. */
interface ListKey {
  id: string;
  area: string | null;
  start_time: string;
  position: string;
}

/** A decoded cursor. `key` is null for an id-only cursor: the tool then reads the key of that row. */
type ListCursor = { id: string; key: ListKey | null };

function encodeListCursor(row: ListKey): string {
  // A long area or position makes a long cursor. Then the cursor holds only the id.
  const long = (row.area?.length ?? 0) > CURSOR_TEXT_MAX || row.position.length > CURSOR_TEXT_MAX;
  const body = long
    ? { v: 1, i: row.id }
    : { v: 1, i: row.id, a: row.area, s: row.start_time, p: row.position };
  return toBase64Url(new TextEncoder().encode(JSON.stringify(body)));
}

function decodeListCursor(text: unknown): ListCursor | null {
  if (typeof text !== 'string' || text === '') return null;
  let body: unknown;
  try {
    body = JSON.parse(new TextDecoder().decode(fromBase64Url(text)));
  } catch {
    return null;
  }
  if (!isPlainObject(body) || body.v !== 1 || typeof body.i !== 'string' || !UUID_RE.test(body.i)) return null;
  const id = body.i.toLowerCase();
  const keys = Object.keys(body).sort().join(',');
  if (keys === 'i,v') return { id, key: null };
  if (
    keys !== 'a,i,p,s,v' ||
    !(body.a === null || typeof body.a === 'string') ||
    typeof body.p !== 'string' ||
    typeof body.s !== 'string' ||
    !DB_TIME_RE.test(body.s)
  ) {
    return null;
  }
  return { id, key: { id, area: body.a, start_time: body.s, position: body.p } };
}

/** A PostgREST filter value in double quotes. A backslash goes before a quote or a backslash. */
function filterValue(value: string): string {
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

/**
 * The PostgREST `or` filter for the rows after `key` in the list order:
 * area ascending with NULL last, then start_time, position, and id.
 */
export function listRowsAfter(key: ListKey): string {
  const s = filterValue(key.start_time);
  const p = filterValue(key.position);
  const tail =
    `or(start_time.gt.${s},and(start_time.eq.${s},` +
    `or(position.gt.${p},and(position.eq.${p},id.gt.${filterValue(key.id)}))))`;
  if (key.area === null) return `and(area.is.null,${tail})`;
  const a = filterValue(key.area);
  return `area.gt.${a},area.is.null,and(area.eq.${a},${tail})`;
}

const BAD_CURSOR = 'cursor must be the next_cursor value of an earlier list_shift_templates call.';

/** Read the sort key of the row of an id-only cursor. Gives null when the row is gone. */
async function loadListKey(supabase: Client, restaurantId: string, id: string): Promise<ListKey | null> {
  const res = await supabase
    .from('shift_templates')
    .select('id, area, start_time, position')
    .eq('restaurant_id', restaurantId)
    .eq('id', id);
  const rows = must<ListKey[]>(res, 'the cursor row');
  return rows[0] ?? null;
}

/** Abbreviate the long text fields of one list row. `truncated_fields` names them. */
function abbreviateListRow<T extends { name: string; position: string; area: string | null }>(
  row: T,
): T & { truncated_fields?: string[] } {
  const out: T & { truncated_fields?: string[] } = { ...row };
  const cut: string[] = [];
  for (const field of ['name', 'position', 'area'] as const) {
    const value = row[field];
    if (typeof value === 'string' && value.length > LIST_TEXT_ABBREVIATION) {
      (out as Record<string, unknown>)[field] = `${value.slice(0, LIST_TEXT_ABBREVIATION)}…`;
      cut.push(field);
    }
  }
  if (cut.length) out.truncated_fields = cut;
  return out;
}

async function runList(args: Record<string, unknown>, restaurantId: string, supabase: Client, tz: string): Promise<ToolResult> {
  const status = args.status ?? 'active';
  if (status !== 'active' && status !== 'inactive' && status !== 'all') {
    return fail('INVALID_ARGUMENTS', 'status must be active, inactive, or all.');
  }
  let after: ListKey | null = null;
  if (args.cursor !== undefined && args.cursor !== null) {
    const cursor = decodeListCursor(args.cursor);
    if (!cursor) return fail('INVALID_ARGUMENTS', BAD_CURSOR);
    after = cursor.key ?? (await loadListKey(supabase, restaurantId, cursor.id));
    if (!after) {
      return fail(
        'INVALID_ARGUMENTS',
        'The template of the cursor no longer exists. Call list_shift_templates without cursor to start again.',
      );
    }
  }
  let query = supabase.from('shift_templates').select(TEMPLATE_COLUMNS).eq('restaurant_id', restaurantId);
  if (status !== 'all') query = query.eq('is_active', status === 'active');
  if (typeof args.area === 'string' && args.area.trim()) query = query.eq('area', args.area.trim());
  if (typeof args.position === 'string' && args.position.trim()) query = query.eq('position', args.position.trim());
  if (after) query = query.or(listRowsAfter(after));
  // Ask for one extra row. It tells if a next page exists.
  const res = await query
    .order('area', { ascending: true, nullsFirst: false })
    .order('start_time', { ascending: true })
    .order('position', { ascending: true })
    .order('id', { ascending: true })
    .limit(LIST_PAGE_SIZE + 1);
  const all = must<TemplateRow[]>(res, 'shift templates');
  const rows = all.slice(0, LIST_PAGE_SIZE);
  const impact = await loadImpact(supabase, restaurantId, rows.map((r) => r.id));
  const templates = rows.map((r) => ({
    template_id: r.id,
    ...toView(rowToNormalized(r)),
    is_active: r.is_active,
    updated_at: r.updated_at,
    linked_future_shifts: impact.get(r.id)?.future_linked_shifts ?? 0,
  }));
  // The cursor is the key of the last row that the page returns.
  const page = (count: number, shown: object[] = templates.slice(0, count)) => {
    const more = all.length > count;
    return { tz, truncated: more, next_cursor: more ? encodeListCursor(rows[count - 1]) : null, templates: shown };
  };
  // Drop rows from the end until the page fits.
  let count = templates.length;
  while (count > 1 && JSON.stringify(page(count)).length > PREVIEW_TEXT_BUDGET) count -= 1;
  const fit = page(count);
  if (count === 1 && JSON.stringify(fit).length > PREVIEW_TEXT_BUDGET) {
    // One row alone is over the budget. Abbreviate its long text fields. The cursor still uses the full row.
    return { ok: true, data: page(1, [abbreviateListRow(templates[0])]) };
  }
  return { ok: true, data: fit };
}

async function runCreate(ctx: WriteContext): Promise<ToolResult> {
  const countError = checkRowCount(ctx.args.templates, 'templates');
  if (countError) return fail('INVALID_ARGUMENTS', countError);
  const errors: RowError[] = [];
  const rows: NormalizedTemplate[] = [];
  (ctx.args.templates as unknown[]).forEach((raw, index) => {
    const res = normalizeTemplateInput(raw);
    if (res.ok) rows.push(res.row);
    else errors.push(...res.errors.map((e) => ({ ...e, index })));
  });
  if (errors.length) return rowErrors(errors);

  return previewOrConfirm(ctx, {
    normalizedArgs: { restaurant_id: ctx.restaurantId, templates: rows },
    preview: async () => {
      const existing = await loadActiveSlots(ctx.supabase, ctx.restaurantId);
      const slotErrors = checkSlotsInOrder(rows.map((r) => ({ key: slotKey(r), active: true })), existing);
      if (slotErrors.length) throw new ToolResultSignal(rowErrors(slotErrors));
      return { data: buildCreatePreview(rows, ctx.tz), rows: [] };
    },
    rpcParams: () => ({ p_restaurant_id: ctx.restaurantId, p_rows: rows.map(toRpcRow) }),
  });
}

function readIds(value: unknown, field: string): { ids: string[] } | { error: string } {
  const countError = checkRowCount(value, field);
  if (countError) return { error: countError };
  const raw = value as unknown[];
  const bad = raw.findIndex((id) => typeof id !== 'string' || !UUID_RE.test(id));
  if (bad !== -1) return { error: `row ${bad}: template_id must be a template id (a uuid) from list_shift_templates` };
  // Postgres returns a uuid in lowercase. Lowercase each id before the repeat
  // check, the lookup, the args hash, and the token compare.
  const ids = (raw as string[]).map((id) => id.toLowerCase());
  const repeated = ids.findIndex((id, index) => ids.indexOf(id) !== index);
  if (repeated !== -1) return { error: `row ${repeated}: template ${ids[repeated]} is repeated; send each template once` };
  return { ids };
}

function notFound(ids: string[], found: TemplateRow[]): ToolResult | null {
  const known = new Set(found.map((r) => r.id));
  const errors = ids
    .map((id, index) => ({ id, index }))
    .filter(({ id }) => !known.has(id))
    .map(({ id, index }) => ({ index, field: 'template_id', message: `row ${index}: template ${id} is not in this restaurant` }));
  return errors.length ? fail('NOT_FOUND', 'One or more templates are not in this restaurant. No row changed.', { errors }) : null;
}

/**
 * The preview shows the first template read. The token uses the impact read.
 * Read the rows again after the impact read: a changed or missing updated_at
 * means an edit between the reads. Then stop with STALE_PREVIEW, so that the
 * token never holds a version that the preview did not show.
 */
async function assertUnchangedSinceRead(ctx: WriteContext, ids: string[], shown: Map<string, TemplateRow>): Promise<void> {
  const again = await loadTemplates(ctx.supabase, ctx.restaurantId, ids);
  const stampNow = new Map(again.map((r) => [r.id, r.updated_at]));
  if (ids.some((id) => stampNow.get(id) !== shown.get(id)?.updated_at)) {
    throw new ToolResultSignal(fail('STALE_PREVIEW', SQLSTATE_HINTS.STALE_PREVIEW));
  }
}

async function runUpdate(ctx: WriteContext): Promise<ToolResult> {
  const countError = checkRowCount(ctx.args.updates, 'updates');
  if (countError) return fail('INVALID_ARGUMENTS', countError);
  const patches = ctx.args.updates as Record<string, unknown>[];
  const read = readIds(patches.map((p) => (isPlainObject(p) ? p.template_id : undefined)), 'updates');
  if ('error' in read) return fail('INVALID_ARGUMENTS', `Each row in updates needs its own template_id: ${read.error}`);
  const ids = read.ids;
  const current = await loadTemplates(ctx.supabase, ctx.restaurantId, ids);
  const missing = notFound(ids, current);
  if (missing) return missing;
  const byId = new Map(current.map((r) => [r.id, r]));

  const errors: RowError[] = [];
  const merged: (MergedTemplate & { id: string })[] = [];
  patches.forEach((patch, index) => {
    const res = mergeTemplatePatch(byId.get(ids[index])!, patch);
    if (res.ok) merged.push({ ...res.row, id: ids[index] });
    else errors.push(...res.errors.map((e) => ({ ...e, index })));
  });
  if (errors.length) return rowErrors(errors);

  return previewOrConfirm(ctx, {
    // Hash only the patched fields. The RPC compares updated_at for the other fields.
    normalizedArgs: {
      restaurant_id: ctx.restaurantId,
      updates: merged.map((m, index) => ({ id: m.id, ...patchedColumns(patches[index], m) })),
    },
    preview: async () => {
      const existing = await loadActiveSlots(ctx.supabase, ctx.restaurantId);
      const slotErrors = checkSlotsInOrder(merged.map((m) => ({ id: m.id, key: slotKey(m), active: m.is_active })), existing);
      if (slotErrors.length) throw new ToolResultSignal(rowErrors(slotErrors));
      // Load samples only for the templates whose days or hours change.
      const hoursIds = merged.filter((m) => hoursChanged(byId.get(m.id)!, m)).map((m) => m.id);
      const staffTouched = patches.some((p) => p.staff_needed !== undefined);
      const [impact, samples, spots] = await Promise.all([
        loadImpact(ctx.supabase, ctx.restaurantId, ids),
        loadShiftSamples(ctx.supabase, ctx.restaurantId, hoursIds, ctx.now),
        staffTouched ? loadOpenSpots(ctx.supabase, ctx.restaurantId, ctx.tz, ctx.now) : Promise.resolve(new Map()),
      ]);
      await assertUnchangedSinceRead(ctx, ids, byId);
      const items = merged.map((m) => ({
        current: byId.get(m.id)!,
        merged: m,
        linkedShifts: { count: impact.get(m.id)?.future_linked_shifts ?? 0, samples: samples.get(m.id) ?? [] },
        openSpots: spots.get(m.id) ?? 0,
      }));
      return {
        data: buildUpdatePreview(items, ctx.tz),
        compact: [
          buildUpdatePreview(items, ctx.tz, { maxSamples: 3, sharedNotes: true }),
          buildUpdatePreview(items, ctx.tz, { maxSamples: 0, sharedNotes: true }),
        ],
        rows: ids.map((id) => ({ id, updated_at: impact.get(id)?.updated_at_text ?? '' })),
      };
    },
    rpcParams: (payload) => {
      const stamps = new Map(payload.rows.map((r) => [r.id, r.updated_at]));
      return {
        p_restaurant_id: ctx.restaurantId,
        p_rows: merged.map((m) => ({ id: m.id, updated_at: stamps.get(m.id) ?? null, ...toRpcRow(m) })),
      };
    },
    tokenIds: ids,
  });
}

async function runDelete(ctx: WriteContext): Promise<ToolResult> {
  const mode = ctx.args.mode;
  if (mode !== 'hide' && mode !== 'delete') return fail('INVALID_ARGUMENTS', 'mode is required: hide or delete.');
  const read = readIds(ctx.args.template_ids, 'template_ids');
  if ('error' in read) return fail('INVALID_ARGUMENTS', read.error);
  const ids = read.ids;

  return previewOrConfirm(ctx, {
    normalizedArgs: { restaurant_id: ctx.restaurantId, mode, template_ids: ids },
    preview: async () => {
      const templates = await loadTemplates(ctx.supabase, ctx.restaurantId, ids);
      const missing = notFound(ids, templates);
      if (missing) throw new ToolResultSignal(missing);
      const byId = new Map(templates.map((r) => [r.id, r]));
      const [impact, names, spots] = await Promise.all([
        loadImpact(ctx.supabase, ctx.restaurantId, ids),
        mode === 'delete' ? loadPendingClaimNames(ctx.supabase, ctx.restaurantId, ids) : Promise.resolve(new Map()),
        loadOpenSpots(ctx.supabase, ctx.restaurantId, ctx.tz, ctx.now),
      ]);
      // Every id needs an impact row. Else the token rows do not match template_ids.
      // A missing row means a concurrent delete between the two reads.
      const items: DeletePreviewInput[] = [];
      for (const [index, id] of ids.entries()) {
        const template = byId.get(id);
        const row = impact.get(id);
        if (!template || !row) {
          const message = `row ${index}: template ${id} was deleted during the preview`;
          throw new ToolResultSignal(
            fail('NOT_FOUND', 'One or more templates were deleted during the preview. No row changed.', {
              errors: [{ index, field: 'template_id', message }],
            }),
          );
        }
        items.push({ template, impact: row, pendingClaimNames: names.get(id) ?? [], openSpots: spots.get(id) ?? 0 });
      }
      await assertUnchangedSinceRead(ctx, ids, byId);
      const rows = items.map(({ impact: i }) =>
        mode === 'delete'
          ? { id: i.template_id, updated_at: i.updated_at_text, shifts_hash: i.shifts_hash, claims_hash: i.claims_hash }
          : { id: i.template_id, updated_at: i.updated_at_text },
      );
      return { data: buildDeletePreview(mode, items, ctx.tz), rows };
    },
    rpcParams: (payload) => ({ p_restaurant_id: ctx.restaurantId, p_mode: mode, p_rows: payload.rows }),
    tokenIds: ids,
  });
}

/**
 * The entry for the 4 shift template tools. The dispatcher calls it after the
 * restaurant access check. It checks the capability before any read.
 */
export async function runShiftTemplateTool(
  name: string,
  args: Record<string, unknown> | null | undefined,
  restaurantId: string,
  supabase: Client,
  tz: string,
  now: Date = new Date(),
): Promise<ToolResult> {
  const isList = name === 'list_shift_templates';
  const writeName = isWriteToolName(name) ? name : null;
  if (!isList && !writeName) return fail('INVALID_ARGUMENTS', `Unknown shift template tool: ${name}`);
  const capability = isList ? 'view:scheduling' : 'edit:scheduling';
  if (!(await hasCapability(restaurantId, supabase, capability))) {
    return fail('TOOL_PERMISSION_DENIED', `You don't have permission to use ${name}.`, {
      tool: name,
      required_capability: capability,
    });
  }
  const safeArgs = isPlainObject(args) ? args : {};
  try {
    if (!writeName) return await runList(safeArgs, restaurantId, supabase, tz);
    const ctx: WriteContext = { name: writeName, args: safeArgs, restaurantId, supabase, tz, now };
    if (writeName === 'create_shift_template') return await runCreate(ctx);
    if (writeName === 'update_shift_template') return await runUpdate(ctx);
    return await runDelete(ctx);
  } catch (err) {
    if (err instanceof ToolResultSignal) return err.result;
    console.error('runShiftTemplateTool failed', { name, restaurantId, err });
    return fail('INTERNAL_ERROR', err instanceof Error ? err.message : 'The tool failed.');
  }
}
