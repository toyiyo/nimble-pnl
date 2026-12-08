/**
 * The preview and confirm flow of the web-only MCP write tools.
 * Design: docs/superpowers/specs/2026-12-06-mcp-web-only-tools-design.md D2.
 *
 * The token is the token of the shift template tools: an args hash, the user
 * id, a 15 minute life, and row fingerprints (`id`, `updated_at`). This file
 * adds the flow, the `updated_at` check, the SQLSTATE map, and the arg checks
 * that the tool groups share. It has no I/O except through the given client.
 */

import {
  canonicalArgsHash,
  decodePreviewToken,
  peekPreviewTokenRows,
  encodePreviewToken,
  PREVIEW_TOKEN_TTL_SECONDS,
  type PreviewFingerprint,
} from './mcpShiftTemplateTools.ts';
import { sameInstant } from './mcpScheduleWritePreview.ts';
import { fetchAllRows, SUPABASE_MAX_ROWS } from './labor/fetchAllRows.ts';
import { MAX_TEXT } from './mcpWebToolLimits.ts';

export type { PreviewFingerprint } from './mcpShiftTemplateTools.ts';

// The Deno client and the Vitest fake have different types. Deno reads the
// ignore directive on the line above. ESLint reads the directive at the end
// of the same line.
// deno-lint-ignore no-explicit-any
export type Client = any; // eslint-disable-line @typescript-eslint/no-explicit-any

export interface ToolError {
  code: string;
  message: string;
  [key: string]: unknown;
}

export type ToolResult =
  | { ok: true; data: Record<string, unknown> }
  | { ok: false; error: ToolError };

/** The context of one web tool call. */
export interface WebToolContext {
  supabase: Client;
  restaurantId: string;
  /** The restaurant IANA time zone. */
  tz: string;
  now: Date;
  /** The role of the caller in the restaurant (user_restaurants.role). */
  userRole: string;
}

/** A tool failure that a handler throws. The entry turns it into `{ ok: false, error }`. */
export class ToolFail extends Error {
  constructor(readonly code: string, message: string, readonly extra: Record<string, unknown> = {}) {
    super(message);
    this.name = 'ToolFail';
  }
}

export function fail(code: string, message: string, extra: Record<string, unknown> = {}): never {
  throw new ToolFail(code, message, extra);
}

/** Runs a handler. A `ToolFail` becomes a tool error. Other errors go to the caller. */
export async function runHandler(handler: () => Promise<ToolResult>): Promise<ToolResult> {
  try {
    return await handler();
  } catch (err) {
    if (err instanceof ToolFail) {
      return { ok: false, error: { code: err.code, message: err.message, ...err.extra } };
    }
    throw err;
  }
}

/** Postgres `invalid_text_representation`: an id in the args is not a UUID. */
const INVALID_TEXT = '22P02';

/** The data of a read. A read error throws. A bad UUID gives `INVALID_ARGUMENTS`. */
export function must<T>(res: { data: T | null; error: { message: string; code?: string } | null }, what: string): T {
  if (res.error?.code === INVALID_TEXT) fail('INVALID_ARGUMENTS', `An id in the args is not valid: ${res.error.message}`);
  if (res.error) throw new Error(`Failed to load ${what}: ${res.error.message}`);
  return res.data as T;
}

/** A stop for a runaway paged read: 50 pages is 50,000 rows. */
const MAX_READ_PAGES = 50;

type PageAnswer<T> = { data: T[] | null; error: { message: string; code?: string } | null };

/**
 * Reads every row of a query, one page of max_rows at a time. One PostgREST
 * request stops at max_rows (1000) with no error, also with a larger
 * limit(). `buildPage` must give the same query with a stable order and
 * `.range(from, to)`. More than MAX_READ_PAGES pages throws.
 */
export async function readAllRows<T>(
  buildPage: (from: number, to: number) => PromiseLike<PageAnswer<T>>,
  what: string,
): Promise<T[]> {
  const { rows, capped } = await fetchAllRows<T>(
    async (from, to) => ({ data: must<T[] | null>(await buildPage(from, to), what) ?? [], error: null }),
    { pageSize: SUPABASE_MAX_ROWS, maxPages: MAX_READ_PAGES },
  );
  if (capped) throw new Error(`Failed to load ${what}: more than ${MAX_READ_PAGES * SUPABASE_MAX_ROWS} rows.`);
  return rows;
}

/** The fingerprint stamp of a row: `updated_at`, else `created_at`. */
export function rowStamp(row: Record<string, unknown>): string {
  return String(row.updated_at ?? row.created_at ?? '');
}

// ---------------------------------------------------------------------------
// Arg checks
// ---------------------------------------------------------------------------

export { MAX_TEXT };

const YMD_RE = /^\d{4}-\d{2}-\d{2}$/;
export const HHMM_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A required id. A value that is not a UUID gives `INVALID_ARGUMENTS`. */
export function requireId(args: Record<string, unknown>, key: string): string {
  const value = args[key];
  if (typeof value !== 'string' || !UUID_RE.test(value)) fail('INVALID_ARGUMENTS', `${key} must be a UUID.`);
  return value.toLowerCase();
}

/** True when `value` is a real calendar day `YYYY-MM-DD`. */
export function isRealDay(value: unknown): value is string {
  if (typeof value !== 'string' || !YMD_RE.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}

export function requireDay(args: Record<string, unknown>, key: string): string {
  const value = args[key];
  if (!isRealDay(value)) fail('INVALID_ARGUMENTS', `${key} must be a real YYYY-MM-DD date.`);
  return value;
}

export function requireReason(args: Record<string, unknown>): string {
  const value = args.reason;
  if (typeof value !== 'string' || value.trim() === '') fail('INVALID_ARGUMENTS', 'reason is required.');
  if (value.trim().length > MAX_TEXT) fail('INVALID_ARGUMENTS', `reason must be ${MAX_TEXT} characters or fewer.`);
  return value.trim();
}

// ---------------------------------------------------------------------------
// Preview and confirm
// ---------------------------------------------------------------------------

/** True for a confirm call. Any other call of a write tool is a preview. */
export function isConfirm(args: Record<string, unknown>): boolean {
  return args.confirmed === true && args.preview !== true;
}

export interface WriteFlowSteps {
  tool: string;
  /** The checked args. The token binds their hash. */
  normalizedArgs: unknown;
  /** Builds the preview data and the fingerprints of the rows that the write changes. */
  preview: () => Promise<{ data: Record<string, unknown>; rows: PreviewFingerprint[] }>;
  /** Writes. It gets the fingerprints of the token. */
  confirm: (rows: PreviewFingerprint[]) => Promise<Record<string, unknown>>;
  /** The ids that the token rows must hold, in order. `null` skips the check (a create). */
  tokenIds: string[] | null;
}

/** The id of the signed-in user, or null. */
export async function currentUserId(supabase: Client): Promise<string | null> {
  const { data } = await supabase.auth.getUser();
  return data?.user?.id ?? null;
}

/** The id of the signed-in user. No user gives `TOOL_PERMISSION_DENIED`. */
export async function requireUserId(supabase: Client): Promise<string> {
  const id = await currentUserId(supabase);
  if (!id) fail('TOOL_PERMISSION_DENIED', 'No signed-in user.');
  return id;
}

/**
 * The flow of one write tool. A preview gives `{ preview: true, preview_token,
 * ...data }`. The token is the first field, so a cut result keeps it. A
 * confirm checks the token, then calls `confirm`.
 */
export async function runWriteFlow(
  supabase: Client,
  args: Record<string, unknown>,
  now: Date,
  steps: WriteFlowSteps,
): Promise<ToolResult> {
  const userId = await requireUserId(supabase);
  const argsHash = await canonicalArgsHash(steps.normalizedArgs);
  const nowSec = Math.floor(now.getTime() / 1000);

  if (!isConfirm(args)) {
    const built = await steps.preview();
    const previewToken = encodePreviewToken({
      v: 1,
      tool: steps.tool,
      user_id: userId,
      exp: nowSec + PREVIEW_TOKEN_TTL_SECONDS,
      args_sha256: argsHash,
      rows: built.rows,
    });
    return { ok: true, data: { preview: true, preview_token: previewToken, ...built.data } };
  }

  const decoded = decodePreviewToken(args.preview_token, { tool: steps.tool, userId, argsHash, now: nowSec });
  if (!decoded.ok) fail(decoded.code, decoded.message);
  const rows = decoded.payload.rows;
  if (steps.tokenIds && !sameIds(rows.map((r) => r.id), steps.tokenIds)) {
    fail('PREVIEW_MISMATCH', 'The preview_token rows do not match the arguments. Run the preview again.');
  }
  return { ok: true, data: { changed: true, ...(await steps.confirm(rows)) } };
}

function sameIds(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((id, index) => id === b[index]);
}

const STALE_MESSAGE = 'The data changed after the preview. Run the preview again.';

/**
 * Checks each token row against the current `updated_at`. A missing row or a
 * different instant gives `STALE_PREVIEW`.
 */
export function assertFresh(rows: PreviewFingerprint[], current: ReadonlyMap<string, string | null | undefined>): void {
  for (const row of rows) {
    const now = current.get(row.id);
    if (now === undefined || now === null || !sameInstant(now, row.updated_at)) fail('STALE_PREVIEW', STALE_MESSAGE);
  }
}

/** The `updated_at` of a token row, by id. */
/**
 * Gives STALE_PREVIEW on a confirm when the token stamp of the row `id`
 * differs from `current`. A tool calls it before it checks the args against
 * the current row, so a changed row gives STALE_PREVIEW, not an args error.
 */
export function assertFreshBeforeEdit(args: Record<string, unknown>, id: string, current: string): void {
  if (!isConfirm(args)) return;
  const row = peekPreviewTokenRows(args.preview_token)?.find((r) => r.id === id);
  if (row && !sameInstant(row.updated_at, current)) fail('STALE_PREVIEW', STALE_MESSAGE);
}

export function stampOf(rows: PreviewFingerprint[], id: string): string {
  const row = rows.find((r) => r.id === id);
  if (!row) fail('PREVIEW_MISMATCH', 'The preview_token does not hold this row. Run the preview again.');
  return row.updated_at;
}

const SQLSTATE_CODES: Record<string, string> = {
  PT409: 'STALE_PREVIEW',
  '23505': 'DUPLICATE',
  P0002: 'NOT_FOUND',
  '22023': 'INVALID_ARGUMENTS',
  '42501': 'TOOL_PERMISSION_DENIED',
  '40P01': 'CONFLICT_RETRY',
  '55P03': 'CONFLICT_RETRY',
};

/** True when failFromRpc has a tool error for the SQLSTATE of the error. */
export function hasMappedSqlstate(error: { code?: string }): boolean {
  return Object.prototype.hasOwnProperty.call(SQLSTATE_CODES, error.code ?? '');
}

/**
 * Throws the tool error of an RPC error by its SQLSTATE. An unknown SQLSTATE
 * throws a plain error, so the entry reports an internal error.
 */
export function failFromRpc(error: { code?: string; message?: string }, what: string): never {
  const code = SQLSTATE_CODES[error.code ?? ''];
  if (!code) throw new Error(`${what} failed: ${error.message ?? 'unknown error'}`);
  if (code === 'STALE_PREVIEW') fail(code, STALE_MESSAGE);
  if (code === 'CONFLICT_RETRY') fail(code, 'Another write held a lock. Nothing changed. Run the preview again.');
  fail(code, error.message ?? `${what} failed.`);
}

/** The rounded dollars of a cents value. Null stays null. */
export function dollars(cents: number | null | undefined): number | null {
  return typeof cents === 'number' && Number.isFinite(cents) ? Math.round(cents) / 100 : null;
}
