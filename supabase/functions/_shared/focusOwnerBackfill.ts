/**
 * focusOwnerBackfill.ts
 *
 * The second loop of focus-backfill-sync (design D2). It re-reads the 90 old
 * days of each Focus connection after its first backfill ends. The item upsert
 * then fills the POS login (pos_employee_id, pos_employee_name) on old lines.
 *
 * Rules:
 *  - Reads rows with is_active, initial_sync_done, NOT owner_backfill_done,
 *    and api_key IS NOT NULL, oldest last_sync_time first, at most 2 rows.
 *  - Writes only owner_backfill_cursor and owner_backfill_done, with a CAS on
 *    the read owner_backfill_cursor. A lost CAS writes nothing.
 *  - Final pass: at cursor TARGET_DAYS, one more step re-reads cursor 0
 *    (yesterday). Then it sets owner_backfill_done.
 *  - An error is logged. It does not move the cursor and does not write
 *    connection_status, last_error, sync_cursor, initial_sync_done, or
 *    last_sync_time. The next tick tries the same day.
 *  - It does not run the unified_sales rollup.
 *
 * TLA+ model: specs/tla/focus-owner-backfill/FocusOwnerBackfill.tla.
 */

import { focusApiBaseUrl } from './focusLynkClient.ts';
import {
  TARGET_DAYS,
  type processBackfillBatch,
  type BackfillBatchDeps,
} from './focusBackfillBatch.ts';
import type { TransactionSyncConfig } from './focusTransactionSyncHandler.ts';

// ── Constants ─────────────────────────────────────────────────────────────────

/** Maximum connections for each run of the owner backfill. */
export const OWNER_BACKFILL_LIMIT = 2;

/** The loop does not start a connection with less wall time than this. */
export const OWNER_BACKFILL_MIN_MS = 10_000;

/** Maximum days for each connection in one run. */
const MAX_DAYS = 5;

/** Maximum wall time for one connection. */
const MAX_CONNECTION_MS = 50_000;

// ── Types ─────────────────────────────────────────────────────────────────────

interface OwnerBackfillRow {
  id: string;
  restaurant_id: string;
  store_id: string | null;
  timezone: string | null;
  owner_backfill_cursor: number;
  api_key: string | null;
  api_secret_encrypted: string | null;
  environment: string | null;
}

interface CasResult {
  data: unknown[] | null;
  error: { message: string } | null;
}

/** Minimal Supabase service-role client surface for the owner backfill. */
export interface OwnerBackfillServiceClient {
  from(table: string): {
    select(columns: string): {
      eq(col: string, val: unknown): {
        eq(col: string, val: unknown): {
          eq(col: string, val: unknown): {
            not(col: string, op: string, val: null): {
              order(col: string, opts: { ascending: boolean; nullsFirst: boolean }): {
                limit(n: number): Promise<{
                  data: OwnerBackfillRow[] | null;
                  error: { message: string } | null;
                }>;
              };
            };
          };
        };
      };
    };
    update(data: Record<string, unknown>): {
      eq(col: string, val: unknown): {
        eq(col: string, val: unknown): {
          eq(col: string, val: unknown): { select(): Promise<CasResult> };
        };
      };
    };
  };
}

export interface OwnerBackfillDeps {
  serviceClient: OwnerBackfillServiceClient;
  now: () => number;
  decrypt: (ciphertext: string) => Promise<string>;
  processBackfillBatch: typeof processBackfillBatch;
  batchDeps: BackfillBatchDeps;
  sandboxBaseUrl?: string;
}

export interface OwnerBackfillResult {
  processed: number;
  errors: string[];
}

// ── Main export ───────────────────────────────────────────────────────────────

/**
 * Run the owner backfill within `remainingMs` of wall time.
 * Returns the count of rows with a won CAS, and the error messages.
 */
export async function runOwnerBackfill(
  deps: OwnerBackfillDeps,
  opts: { remainingMs: number },
): Promise<OwnerBackfillResult> {
  const result: OwnerBackfillResult = { processed: 0, errors: [] };
  if (opts.remainingMs < OWNER_BACKFILL_MIN_MS) return result;

  const startMs = deps.now();
  const timeLeft = () => opts.remainingMs - (deps.now() - startMs);

  const { data: rows, error: queryError } = await deps.serviceClient
    .from('focus_connections')
    .select(
      'id, restaurant_id, store_id, timezone, owner_backfill_cursor, ' +
        'api_key, api_secret_encrypted, environment',
    )
    .eq('is_active', true)
    .eq('initial_sync_done', true)
    .eq('owner_backfill_done', false)
    .not('api_key', 'is', null)
    .order('last_sync_time', { ascending: true, nullsFirst: true })
    .limit(OWNER_BACKFILL_LIMIT);

  if (queryError) {
    console.error('focus-owner-backfill: failed to fetch connections:', queryError.message);
    result.errors.push(`query: ${queryError.message}`);
    return result;
  }

  for (const row of rows ?? []) {
    const left = timeLeft();
    if (left < OWNER_BACKFILL_MIN_MS) break;

    try {
      if (await runOneConnection(deps, row, left)) result.processed++;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error(`focus-owner-backfill: error for restaurant ${row.restaurant_id}:`, message);
      result.errors.push(`${row.restaurant_id}: ${message}`);
    }
  }

  return result;
}

/**
 * Re-read the days of one connection and write the owner cursor with a CAS.
 * Returns true when the CAS wins. Throws on an error; then nothing is written.
 */
async function runOneConnection(
  deps: OwnerBackfillDeps,
  row: OwnerBackfillRow,
  budgetMs: number,
): Promise<boolean> {
  if (!row.api_key || !row.api_secret_encrypted || !row.store_id) {
    throw new Error(
      'Focus POS API credentials are incomplete (missing api_key, api_secret_encrypted, or store_id)',
    );
  }

  const apiSecret = await deps.decrypt(row.api_secret_encrypted);
  const config: TransactionSyncConfig = {
    restaurantId: row.restaurant_id,
    storeId: row.store_id,
    apiKey: row.api_key,
    apiSecret,
    baseUrl: focusApiBaseUrl(
      (row.environment as 'production' | 'sandbox') ?? 'production',
      deps.sandboxBaseUrl,
    ),
  };

  const readCursor = row.owner_backfill_cursor;
  const finalPass = readCursor >= TARGET_DAYS;

  // The final pass re-reads only cursor 0 (yesterday).
  const batch = await deps.processBackfillBatch(deps.batchDeps, config, {
    syncCursor: finalPass ? 0 : readCursor,
    timezone: row.timezone ?? 'America/Chicago',
    now: new Date(deps.now()),
    budgetMs: Math.min(MAX_CONNECTION_MS, budgetMs),
    maxDays: finalPass ? 1 : MAX_DAYS,
    ...(finalPass ? { targetDays: 1 } : {}),
  });

  if (batch.status === 'error') {
    console.error(
      `focus-owner-backfill: batch error for restaurant ${row.restaurant_id}:`,
      batch.lastError,
    );
  }

  let payload: { owner_backfill_cursor: number; owner_backfill_done: boolean };
  if (finalPass) {
    if (batch.syncCursor < 1) {
      if (batch.status === 'error') throw new Error(batch.lastError ?? 'Unknown backfill error');
      return false;
    }
    payload = { owner_backfill_cursor: TARGET_DAYS + 1, owner_backfill_done: true };
  } else {
    if (batch.syncCursor <= readCursor) {
      if (batch.status === 'error') throw new Error(batch.lastError ?? 'Unknown backfill error');
      return false;
    }
    payload = { owner_backfill_cursor: batch.syncCursor, owner_backfill_done: false };
  }

  const { data: casRows, error: casErr } = await deps.serviceClient
    .from('focus_connections')
    .update(payload)
    .eq('id', row.id)
    .eq('restaurant_id', row.restaurant_id)
    .eq('owner_backfill_cursor', readCursor)
    .select();

  if (casErr) throw new Error(`CAS write failed: ${casErr.message}`);
  if (!casRows?.length) {
    console.log(
      `focus-owner-backfill: CAS miss for restaurant ${row.restaurant_id} (cursor ${readCursor}), skipping`,
    );
    return false;
  }
  return true;
}
