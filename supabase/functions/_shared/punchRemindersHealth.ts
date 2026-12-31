/**
 * The response of the public `punch-reminders-health` and `auto-bank-transfers-health` endpoints.
 * Design: docs/superpowers/specs/2026-12-24-punch-reminders-design.md, 6.3.
 *
 * The body is `{"ok": boolean}` only: no counts, ids, names or error text.
 */

const CACHE_MS = 30_000;

export function createHealthResponder(
  check: () => Promise<boolean>,
  now: () => number,
): () => Promise<Response> {
  // The cache holds the promise, so calls at the same time share one check.
  let cache: { at: number; ok: Promise<boolean> } | null = null;

  return async () => {
    if (!cache || now() - cache.at >= CACHE_MS) {
      cache = { at: now(), ok: check().catch(() => false) };
    }
    const ok = await cache.ok;
    return new Response(JSON.stringify({ ok }), {
      status: ok ? 200 : 503,
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
    });
  };
}
