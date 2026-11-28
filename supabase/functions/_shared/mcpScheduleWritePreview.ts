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

import { formatInstant, parseWallClock } from './labor/restaurantClock.ts';
import {
  deriveShiftChangeRecipients,
  type ShiftChangeRecipient,
} from './shiftChangedNotification.ts';

export interface PreviewTokenInput {
  restaurantId: string;
  tool: string;
  shiftId: string | null;
  /** Raw updated_at string from the row. Null for a create. */
  updatedAt: string | null;
  args: Record<string, unknown>;
  notify: boolean;
}

export interface PreviewTokenParts {
  updatedAt: string | null;
  hash: string;
}

export type PreviewTokenCheck = 'ok' | 'mismatch' | 'malformed';

const TOKEN_VERSION = 1;
const HASH_RE = /^[0-9a-f]{64}$/;
const BASE64URL_RE = /^[A-Za-z0-9_-]+$/;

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
    tool: input.tool,
    shift_id: input.shiftId,
    updated_at: input.updatedAt,
    args: input.args,
    notify: input.notify,
  });
}

/** Make the preview token for one write. */
export async function makePreviewToken(input: PreviewTokenInput): Promise<string> {
  const head = base64UrlEncode(JSON.stringify({ v: TOKEN_VERSION, u: input.updatedAt }));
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
  const { v, u } = payload as { v?: unknown; u?: unknown };
  if (v !== TOKEN_VERSION) return null;
  if (u !== null && typeof u !== 'string') return null;
  return { updatedAt: u, hash };
}

/** Check that the confirm input hashes to the token. */
export async function checkPreviewToken(
  token: string,
  input: PreviewTokenInput,
): Promise<PreviewTokenCheck> {
  const parts = readPreviewToken(token);
  if (!parts) return 'malformed';
  if (parts.updatedAt !== input.updatedAt) return 'mismatch';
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
    offsetMinutes = sign * (Number(digits.slice(0, 2)) * 60 + Number(digits.slice(2) || '0'));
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
  const micros = toMicros(text);
  if (micros !== null) return new Date(Number(micros / 1000n)).toISOString();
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
 * error, a non-200 status, or an unknown 200 body gives `failed`.
 */
export function notifyStatusFrom(answer: NotifyAnswer): NotifyStatus {
  if (answer.thrown !== undefined || answer.httpStatus !== 200) return 'failed';
  const body = answer.body;
  if (typeof body !== 'object' || body === null) return 'failed';
  const record = body as Record<string, unknown>;
  const sent = countOf(record.sent);
  const failed = countOf(record.failed);
  if (sent > 0) return failed > 0 ? 'partial' : 'sent';
  if (record.alreadyNotified === true) return 'already_sent';
  return failed > 0 ? 'failed' : 'none_needed';
}

/**
 * Design D2 "no call" row. A published shift with notify false gives
 * `not_requested`. A draft, or a published shift with no recipients, gives
 * `none_needed`.
 */
export function notifyStatusWithoutCall(input: { published: boolean; notify: boolean }): NotifyStatus {
  return input.published && !input.notify ? 'not_requested' : 'none_needed';
}
