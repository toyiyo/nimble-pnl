/**
 * Pure helpers for the MCP shift write tools (preview and confirm).
 *
 * This module has no I/O. It runs in Deno (edge functions) and in Node
 * (Vitest). It uses only Web APIs: crypto.subtle, TextEncoder, btoa, atob.
 *
 * Preview token (design D1):
 *   base64url({ v: 1, u: <raw updated_at> }) + "." + sha256hex(canonicalJson(...))
 * The hash input holds restaurant_id, tool, shift_id, the raw updated_at,
 * the change args, and notify. A create has updated_at = null.
 *
 * Create id (design D8): the first 16 bytes of the token hash, with the
 * UUID version 4 and variant bits set.
 *
 * Time helpers (design D1, D3): `sameInstant` compares two timestamps to the
 * microsecond. `resolveInputTime` reads a tool input time. `showTime` gives
 * a UTC string and a restaurant-local string for a preview.
 *
 * Notification helpers (design D2): `previewRecipients` gives the employees
 * that a confirm notifies. `notifyStatusFrom` maps the `notify-shift-changed`
 * answer to a status. `notifyStatusWithoutCall` gives the status when the
 * tool does not call the function.
 */

import { computeDailyLaborPercent } from './labor/dailyLaborPercent.ts';
import { dayTokens } from './labor/dateOnly.ts';
import { scheduledLaborCosts } from './labor/scheduledLaborCost.ts';
import type { LaborEmployee, LaborShift } from './labor/types.ts';
import { formatInstant, parseWallClock, toBusinessDay, weekStartDateStr } from './labor/restaurantClock.ts';
import { computeHourBudget } from './schedule-prompt-builder.ts';
import { MIN_REST_HOURS, type ShiftWarning, type WarnShift } from './shiftWarnings.ts';
import {
  deriveShiftChangeRecipients,
  type ShiftChangeRecipient,
} from './shiftChangedNotification.ts';

export interface PreviewTokenInput {
  restaurantId: string;
  /** The restaurant time zone that resolved the wall-clock times of the preview. */
  tz?: string | null;
  tool: string;
  shiftId: string | null;
  /** Raw updated_at string from the row. Null for a create. */
  updatedAt: string | null;
  args: Record<string, unknown>;
  notify: boolean;
  /**
   * A random value of a create preview (D8). Each preview gives a new
   * shift id. A replay of the same token keeps its id. Null for an update
   * or a delete.
   */
  nonce?: string | null;
}

export interface PreviewTokenParts {
  updatedAt: string | null;
  nonce: string | null;
  hash: string;
}

export type PreviewTokenCheck = 'ok' | 'mismatch' | 'malformed';

const TOKEN_VERSION = 1;
const HASH_RE = /^[0-9a-f]{64}$/;
const BASE64URL_RE = /^[A-Za-z0-9_-]+$/;
const NONCE_RE = /^[0-9a-f]{32}$/;

/** A new random nonce for a create preview: 16 bytes as hex. */
export function newPreviewNonce(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** JSON with object keys sorted at every level and no whitespace. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value) ?? 'null';
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => (item === undefined ? 'null' : canonicalJson(item))).join(',')}]`;
  }
  const record = value as Record<string, unknown>;
  const parts = Object.keys(record)
    .filter((key) => record[key] !== undefined)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`);
  return `{${parts.join(',')}}`;
}

function base64UrlEncode(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlDecode(encoded: string): string | null {
  if (!BASE64URL_RE.test(encoded)) return null;
  try {
    const padded = encoded.replace(/-/g, '+').replace(/_/g, '/')
      + '='.repeat((4 - (encoded.length % 4)) % 4);
    const binary = atob(padded);
    const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function hashInput(input: PreviewTokenInput): string {
  return canonicalJson({
    restaurant_id: input.restaurantId,
    tz: input.tz ?? undefined,
    tool: input.tool,
    shift_id: input.shiftId,
    updated_at: input.updatedAt,
    args: input.args,
    notify: input.notify,
    nonce: input.nonce ?? undefined,
  });
}

/** Make the preview token for one write. */
export async function makePreviewToken(input: PreviewTokenInput): Promise<string> {
  const head = base64UrlEncode(JSON.stringify(
    input.nonce ? { v: TOKEN_VERSION, u: input.updatedAt, n: input.nonce } : { v: TOKEN_VERSION, u: input.updatedAt },
  ));
  return `${head}.${await sha256Hex(hashInput(input))}`;
}

/** Read a preview token. Returns null for a bad token. */
export function readPreviewToken(token: string): PreviewTokenParts | null {
  if (typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [head, hash] = parts;
  if (!HASH_RE.test(hash)) return null;
  const json = base64UrlDecode(head);
  if (json === null) return null;
  let payload: unknown;
  try {
    payload = JSON.parse(json);
  } catch {
    return null;
  }
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const { v, u, n } = payload as { v?: unknown; u?: unknown; n?: unknown };
  if (v !== TOKEN_VERSION) return null;
  if (u !== null && typeof u !== 'string') return null;
  if (n !== undefined && (typeof n !== 'string' || !NONCE_RE.test(n))) return null;
  return { updatedAt: u, nonce: n ?? null, hash };
}

/** Check that the confirm input hashes to the token. */
export async function checkPreviewToken(
  token: string,
  input: PreviewTokenInput,
): Promise<PreviewTokenCheck> {
  const parts = readPreviewToken(token);
  if (!parts) return 'malformed';
  if (parts.updatedAt !== input.updatedAt) return 'mismatch';
  if (parts.nonce !== (input.nonce ?? null)) return 'mismatch';
  return (await sha256Hex(hashInput(input))) === parts.hash ? 'ok' : 'mismatch';
}

/**
 * The shift id for a create: the first 16 bytes of the token hash,
 * with the version 4 and variant bits set. Throws for a bad token.
 */
export function createdShiftId(token: string): string {
  const parts = readPreviewToken(token);
  if (!parts) throw new Error('createdShiftId: malformed preview token');
  const bytes = parts.hash.slice(0, 32).match(/../g)!.map((pair) => parseInt(pair, 16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.map((byte) => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

// A Postgres or ISO timestamp: date, a space or "T", time, 0 to 6 fraction
// digits, then "Z" or an offset ("+00", "-06:00", "+0530").
const INSTANT_RE =
  /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,6}))?(Z|[+-]\d{2}(?::?\d{2})?)$/i;

// A naive wall clock in the restaurant zone, as `parseWallClock` reads it.
const WALL_CLOCK_INPUT_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/;

// An input time with "Z" or an offset and no seconds, for example "2026-12-01T09:00-06:00".
const NO_SECONDS_INSTANT_RE = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})(Z|[+-]\d{2}(?::?\d{2})?)$/i;

/** Microseconds since the epoch, or null when the value is not a timestamp. */
export function toMicros(value: unknown): bigint | null {
  if (typeof value !== 'string') return null;
  const m = INSTANT_RE.exec(value.trim());
  if (!m) return null;
  const [, y, mo, d, h, mi, sec, frac = '', zone] = m;
  const ms = Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(sec));
  if (Number.isNaN(ms)) return null;
  // Date.UTC rolls an out-of-range field over. Reject that.
  const check = new Date(ms);
  if (
    check.getUTCFullYear() !== Number(y) ||
    check.getUTCMonth() !== Number(mo) - 1 ||
    check.getUTCDate() !== Number(d) ||
    check.getUTCHours() !== Number(h) ||
    check.getUTCMinutes() !== Number(mi) ||
    check.getUTCSeconds() !== Number(sec)
  ) {
    return null;
  }
  let offsetMinutes = 0;
  if (zone.toUpperCase() !== 'Z') {
    const sign = zone.startsWith('-') ? -1 : 1;
    const digits = zone.slice(1).replace(':', '');
    const offsetHours = Number(digits.slice(0, 2));
    const offsetMins = Number(digits.slice(2) || '0');
    // An offset field out of range, for example "+00:75", is not a valid timestamp.
    if (offsetHours > 23 || offsetMins > 59) return null;
    offsetMinutes = sign * (offsetHours * 60 + offsetMins);
  }
  const micros = BigInt(ms - offsetMinutes * 60_000) * 1000n;
  return micros + BigInt(frac.padEnd(6, '0') || '0');
}

/** True when both values parse and name the same microsecond. */
export function sameInstant(a: unknown, b: unknown): boolean {
  const x = toMicros(a);
  const y = toMicros(b);
  return x !== null && y !== null && x === y;
}

/**
 * Read a tool input time. An ISO string with "Z" or an offset gives that
 * instant. A naive `YYYY-MM-DDTHH:mm` is a wall clock in `tz`. Any other
 * value gives null. The result is an ISO UTC string.
 */
export function resolveInputTime(value: unknown, tz: string): string | null {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  const noSeconds = NO_SECONDS_INSTANT_RE.exec(text);
  const micros = toMicros(noSeconds ? `${noSeconds[1]}:00${noSeconds[2]}` : text);
  if (micros !== null) {
    // A shift time keeps millisecond precision. Refuse a time that would lose digits.
    if (micros % 1000n !== 0n) return null;
    return new Date(Number(micros / 1000n)).toISOString();
  }
  if (!WALL_CLOCK_INPUT_RE.test(text)) return null;
  // parseWallClock does not check the field ranges. Check them here first.
  if (toMicros(`${text.length === 16 ? `${text}:00` : text}Z`) === null) return null;
  return parseWallClock(text, tz);
}

/** A UTC string and a restaurant-local string for one instant. */
export function showTime(iso: string, tz: string): { utc: string; local: string } {
  const micros = toMicros(iso);
  const at = micros === null ? new Date(iso) : new Date(Number(micros / 1000n));
  return { utc: at.toISOString(), local: formatInstant(at, tz, 'EEE MMM d, h:mm a') };
}

export type ShiftWriteOp = 'create' | 'update' | 'delete';

export interface PreviewRecipientsInput {
  published: boolean;
  notify: boolean;
  op: ShiftWriteOp;
  beforeEmployeeId: string | null;
  afterEmployeeId: string | null;
}

/**
 * Design D2 recipient table. A create, a draft, or notify false notifies
 * nobody. For a published update or delete, the rule comes from
 * `deriveShiftChangeRecipients` on a synthetic change log row. Thus the
 * preview and the edge function use one rule.
 */
export function previewRecipients(input: PreviewRecipientsInput): ShiftChangeRecipient[] {
  if (input.op === 'create' || !input.published || !input.notify) return [];
  const before = { employee_id: input.beforeEmployeeId };
  if (input.op === 'delete') {
    return deriveShiftChangeRecipients({ change_type: 'deleted', before_data: before, after_data: null });
  }
  return deriveShiftChangeRecipients({
    change_type: 'updated',
    before_data: before,
    after_data: { employee_id: input.afterEmployeeId },
  });
}

export type NotifyStatus =
  | 'sent'
  | 'partial'
  | 'already_sent'
  | 'none_needed'
  | 'no_channel'
  | 'failed'
  | 'not_requested';

export interface NotifyAnswer {
  httpStatus?: number;
  body?: unknown;
  thrown?: unknown;
}

const countOf = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : 0;

/**
 * Design D2 status table for a call to `notify-shift-changed`. A thrown
 * error, a non-200 status, or an unknown 200 body gives `failed`. A 502 with
 * a sent count above 0 gives `partial`. A 200 that sent nothing because the
 * employees have no email address and no app device gives `no_channel`: they
 * were not reached, so the manager must tell them directly.
 */
export function notifyStatusFrom(answer: NotifyAnswer): NotifyStatus {
  if (answer.thrown !== undefined) return 'failed';
  const body = answer.body;
  if (typeof body !== 'object' || body === null) return 'failed';
  const record = body as Record<string, unknown>;
  // The ledger notifier answers 502 when an employee was not reached, also
  // when another employee got the message. That run is a partial send.
  if (answer.httpStatus === 502 && countOf(record.sent) > 0) return 'partial';
  if (answer.httpStatus !== 200) return 'failed';
  const sent = countOf(record.sent);
  const failed = countOf(record.failed);
  if (sent > 0) return failed > 0 ? 'partial' : 'sent';
  if (record.alreadyNotified === true) return 'already_sent';
  if (failed > 0) return 'failed';
  return countOf(record.noChannel) > 0 ? 'no_channel' : 'none_needed';
}

/**
 * Design D2 "no call" row. A published shift with notify false gives
 * `not_requested`. A draft, or a published shift with no recipients, gives
 * `none_needed`.
 */
export function notifyStatusWithoutCall(input: { published: boolean; notify: boolean }): NotifyStatus {
  return input.published && !input.notify ? 'not_requested' : 'none_needed';
}

// ---------------------------------------------------------------------------
// Conflict merge and hour check (D6)
// ---------------------------------------------------------------------------

export type ConflictType =
  | 'overlap'
  | 'short_rest'
  | 'time_off'
  | 'availability'
  | 'max_weekly_hours'
  | 'open_trade';

export interface ShiftConflict {
  type: ConflictType;
  employee_id: string | null;
  /** The other shift, trade, or request. `null` when there is none. */
  other_id: string | null;
  /** The shift that has the conflict. `null` for a week-level conflict. */
  shift_id: string | null;
  /** The restaurant week (`YYYY-MM-DD`) of a `max_weekly_hours` conflict. */
  week_start?: string;
  detail: string;
}

export interface MarkedConflict extends ShiftConflict {
  new: boolean;
}

function conflictKey(c: ShiftConflict): string {
  return JSON.stringify([c.type, c.employee_id, c.other_id, c.shift_id, c.week_start ?? null]);
}

/** Marks each `after` conflict `new: true` when `before` has no conflict with the same key. */
export function diffConflicts(before: ShiftConflict[], after: ShiftConflict[]): MarkedConflict[] {
  const old = new Set(before.map(conflictKey));
  return after.map((c) => ({ ...c, new: !old.has(conflictKey(c)) }));
}

export interface HourShift extends WarnShift {
  /** Minutes (`shifts.break_duration`). */
  break_duration: number | null;
}

const MS_PER_HOUR = 3_600_000;

/**
 * The scheduled hours of one employee in the restaurant week that starts on
 * `weekStart`. Hours are net of breaks. Cancelled shifts do not count. A shift
 * counts in the week of its local start day.
 */
export function weeklyHours(
  shifts: HourShift[],
  employeeId: string,
  weekStart: string,
  tz: string,
): number {
  let total = 0;
  for (const s of shifts) {
    if (s.employee_id !== employeeId || s.status === 'cancelled') continue;
    if (weekStartDateStr(toBusinessDay(s.start_time, tz)) !== weekStart) continue;
    const ms = Date.parse(s.end_time) - Date.parse(s.start_time);
    const hours = ms / MS_PER_HOUR - (s.break_duration ?? 0) / 60;
    if (hours > 0) total += hours;
  }
  return Math.round(total * 100) / 100;
}

export interface HourLimitInput {
  employeeId: string;
  /** The scheduled hours in the week after the change. */
  hours: number;
  dob: string | null | undefined;
  weekStart: string;
  viewSaysMinor?: boolean;
}

/** A `max_weekly_hours` conflict when `hours` is more than the cap of `computeHourBudget`. */
export function hourLimitConflict(input: HourLimitInput): ShiftConflict | null {
  const budget = computeHourBudget(input.dob, input.weekStart, input.viewSaysMinor ?? false);
  if (input.hours <= budget.max_weekly_hours) return null;
  const who = budget.is_minor ? 'minor ' : '';
  return {
    type: 'max_weekly_hours',
    employee_id: input.employeeId,
    other_id: null,
    shift_id: null,
    week_start: input.weekStart,
    detail: `${input.hours}h scheduled in the week of ${input.weekStart} (${who}maximum ${budget.max_weekly_hours}h)`,
  };
}

/** Maps editor warnings to conflicts: `overlap` to `overlap`, `clopen` to `short_rest`. */
export function warningsToConflicts(warnings: ShiftWarning[], shifts: WarnShift[]): ShiftConflict[] {
  const employeeOf = new Map(shifts.map((s) => [s.id, s.employee_id]));
  return warnings.map((w) => ({
    type: w.type === 'overlap' ? 'overlap' : 'short_rest',
    employee_id: employeeOf.get(w.shift_id) ?? null,
    other_id: w.other_shift_id,
    shift_id: w.shift_id,
    detail:
      w.type === 'overlap'
        ? `overlaps shift ${w.other_shift_id}`
        : `${w.rest_hours}h rest before this shift (minimum ${MIN_REST_HOURS}h)`,
  }));
}

export interface LaborDeltaInput {
  shiftsBefore: LaborShift[];
  shiftsAfter: LaborShift[];
  employees: LaborEmployee[];
  /** Restaurant days, `YYYY-MM-DD`, in order. */
  days: string[];
  tz: string;
  /** Projected sales in dollars, keyed by `YYYY-MM-DD`. */
  projectedSalesByDay: ReadonlyMap<string, number>;
  targetPct: number;
}

export interface LaborDeltaSide {
  cost: number;
  /** `null` when the day has no projected sales. */
  percent: number | null;
}

export interface LaborDeltaDay {
  date: string;
  before: LaborDeltaSide;
  after: LaborDeltaSide;
  target_pct: number;
}

/**
 * The labor cost and percent of each day, before and after a change (D7).
 * It runs the pure engine of the Scheduling page on each shift set.
 */
export function laborDelta(input: LaborDeltaInput): LaborDeltaDay[] {
  const { days, tz, projectedSalesByDay, targetPct, employees } = input;
  if (days.length === 0) return [];
  const sorted = [...days].sort();
  const { dayStart, dayEnd } = dayTokens(sorted[0], sorted[sorted.length - 1]);
  const percentFor = (shifts: LaborShift[]) =>
    computeDailyLaborPercent({
      weekDays: days,
      dailyCosts: scheduledLaborCosts(shifts, employees, dayStart, dayEnd, tz).dailyCosts,
      projectedSalesByDay,
      targetLaborPct: targetPct,
    });
  const before = percentFor(input.shiftsBefore);
  const after = percentFor(input.shiftsAfter);
  const side = (map: Map<string, { laborCost: number; percent: number | null }>, day: string) => {
    const entry = map.get(day);
    return { cost: entry?.laborCost ?? 0, percent: entry?.percent ?? null };
  };
  return days.map((date) => ({
    date,
    before: side(before, date),
    after: side(after, date),
    target_pct: targetPct,
  }));
}
