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
 */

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
