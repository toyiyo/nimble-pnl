/**
 * focusTransactionSyncHandler.ts
 *
 * Orchestrates a single business-day fetch-parse-upsert cycle for Focus POS
 * item-level transactions (checks → items → payments) using the Lynk Legacy
 * Datafeed API.
 *
 * Responsibilities:
 *  1. Call fetchDatafeed (focusLynkClient) for the given business date.
 *  2. Parse the returned XML with parseFocusDatafeed.
 *  3. For each check:
 *       a. Upsert focus_orders (one row per check).
 *       b. Upsert focus_order_items as ONE array per check (skip kitchen-comment lines — PII).
 *       c. Upsert focus_payments as ONE array per check.
 *  4. Call sync_focus_transactions_to_unified_sales RPC (unless skipUnifiedSalesSync).
 *  5. Return a discriminated result: ok / empty / inprogress / error.
 *
 * Design ref: spec §4 (sync flow), §3 (data model), §7 (testing), §8.4 (batch upserts);
 *             plan Tasks B2.
 *
 * Injectable deps (TransactionSyncDeps) make this fully Vitest-testable without
 * real network or Supabase connections — mirrors the existing focusSyncHandler.ts pattern.
 */

import {
  fetchDatafeed,
  type FocusLynkDeps,
  type FocusLynkConfig,
} from './focusLynkClient.ts';

import {
  parseFocusDatafeed,
  type FocusCheck,
} from './focusDatafeedParser.ts';

import {
  computeChecksFingerprint,
  type DatafeedStateStore,
  type ChecksFingerprint,
} from './focusDatafeedFingerprint.ts';

// ── Helpers ───────────────────────────────────────────────────────────────────

/**
 * Run a DatafeedStateStore operation, swallowing any rejection.
 *
 * The real implementation (createDatafeedStateStore) is already internally
 * fail-open — get/touch/record never throw. This wrapper defends the fail-open
 * CONTRACT at the call site too, so a future/alternate DatafeedStateStore that
 * *does* throw can't turn a bookkeeping hiccup into a false sync failure (e.g.
 * a `record()` throwing after a fully-successful upsert+RPC would otherwise
 * surface as `{ status: 'error' }` here, causing the bulk handler to write
 * exponential backoff onto an otherwise-healthy connection — CodeRabbit major
 * finding).
 */
async function safeStateStoreCall<T>(
  label: string,
  restaurantId: string,
  businessDate: string,
  op: () => Promise<T>,
): Promise<T | undefined> {
  try {
    return await op();
  } catch (err: unknown) {
    console.warn(
      `focus_datafeed_state ${label} threw for ${restaurantId}/${businessDate}: ${err instanceof Error ? err.message : String(err)}`,
    );
    return undefined;
  }
}

// ── Types ─────────────────────────────────────────────────────────────────────

/** Minimal Supabase client surface needed by this handler. */
export interface TransactionSupabaseDeps {
  from(table: string): {
    upsert(
      data: Record<string, unknown> | Record<string, unknown>[],
      options?: Record<string, unknown>,
    ): {
      select(): Promise<{ data: unknown; error: { message: string } | null }>;
    };
    update(
      data: Record<string, unknown>,
    ): {
      eq(col: string, val: string): {
        eq(col: string, val: string): {
          eq(col: string, val: string): Promise<{ error: { message: string } | null }>;
        };
      };
    };
  };
  rpc(
    fn: string,
    args: Record<string, unknown>,
  ): Promise<{ data: unknown; error: { message: string } | null }>;
}

/**
 * Injectable dependencies for processDayTransactions.
 *
 * - supabase:      Supabase client (service-role in production; mock in tests).
 * - fetchDatafeed: The Lynk client function. Injectable for tests.
 * - stateStore:    Optional delta-skip fingerprint store. Only the bulk-sync
 *                  handler wires this; manual/custom-range/backfill callers
 *                  omit it and get exactly today's (pre-delta-skip) behavior.
 */
export interface TransactionSyncDeps {
  supabase: TransactionSupabaseDeps;
  /** Injectable Lynk fetcher — production: the imported fetchDatafeed from focusLynkClient. */
  fetchDatafeed: typeof fetchDatafeed;
  /** Optional: when present, skip parse/upserts/RPC if the <Checks> block is unchanged. */
  stateStore?: DatafeedStateStore;
}

/**
 * Extended deps for processDateRangeTransactions: includes an injectable
 * processDayTransactions so the function can be tested without real network
 * calls. Production callers omit it (falls back to the module's own impl).
 */
export interface DateRangeSyncDeps extends TransactionSyncDeps {
  /**
   * Injectable per-day processor. Production: the module's processDayTransactions.
   * Tests: a vi.fn() mock returning controlled results.
   */
  processDayTransactions?: typeof processDayTransactions;
}

/**
 * Per-connection config for the Lynk API.
 * Drawn from the focus_connections row.
 */
export interface TransactionSyncConfig {
  restaurantId: string;
  /** Restaurant GUID (UUID) — the `store_id` column on focus_connections. */
  storeId: string;
  apiKey: string;
  apiSecret: string;
  /** Base URL for the Focus POS API, e.g. https://pos-api.focuspos.com */
  baseUrl: string;
}

/** Options for controlling unified_sales behaviour during bulk imports. */
export interface TransactionSyncOptions {
  /** Skip the unified_sales RPC — set true during bulk backfill (call at end). */
  skipUnifiedSalesSync?: boolean;
}

/** Discriminated result from processDayTransactions. */
export type TransactionSyncResult =
  | { status: 'ok'; checksWritten: number }
  | { status: 'empty' }
  | { status: 'unchanged' }
  | { status: 'inprogress' }
  | { status: 'error'; error?: string };

/** Result from processDateRangeTransactions. */
export type DateRangeSyncResult =
  | { status: 'ok'; daysSynced: number }
  | { status: 'empty'; daysSynced: number }
  | { status: 'error'; error?: string; daysSynced: number };

// ── Upsert helpers ────────────────────────────────────────────────────────────

async function upsertOrder(
  supabase: TransactionSupabaseDeps,
  check: FocusCheck,
  restaurantId: string,
  businessDate: string,
  fetchedAt: string,
): Promise<void> {
  const { error } = await supabase
    .from('focus_orders')
    .upsert(
      {
        restaurant_id: restaurantId,
        business_date: businessDate,
        focus_check_id: check.checkId,
        opened_at_local: check.openedAt,
        closed_at_local: check.closedAt,
        station_opened_id: check.stationOpenedId,
        // The database keeps the row of the newer file (focus_keep_newer_file).
        feed_fetched_at: fetchedAt,
        order_type_id: check.orderTypeId,
        revenue_center_id: check.revenueCenterId,
        guests: check.guests,
        total: check.total,
        discount_total: check.discountTotal,
        taxable_sales: check.taxableSales,
        tax_amount: check.taxAmount,
        // A check present in the <Checks> section is active. Clear any prior
        // void state so a previously-voided check that reappears (un-void) is
        // treated as active again — the sync RPC then drops its stale _void
        // offset. Voided checks arrive via <DeleteRecord>, not here.
        is_voided: false,
        voided_at: null,
      },
      { onConflict: 'restaurant_id,business_date,focus_check_id' },
    )
    .select();

  if (error) {
    throw new Error(`focus_orders upsert failed: ${error.message}`);
  }
}

/**
 * Upsert all non-kitchen-comment items for a check as a single array upsert
 * (§8.4 — collapses per-item round-trips into two per check).
 */
async function upsertItems(
  supabase: TransactionSupabaseDeps,
  check: FocusCheck,
  restaurantId: string,
  businessDate: string,
  fetchedAt: string,
): Promise<void> {
  const rows = check.items
    .filter((item) => !item.isKitchenComment)
    .map((item) => ({
      restaurant_id: restaurantId,
      business_date: businessDate,
      focus_check_id: check.checkId,
      item_key: item.key,
      record_number: item.recordNumber,
      item_code: item.code,
      name: item.name,
      report_group_id: item.reportGroupId,
      price: item.price,
      parent_key: item.parentKey,
      is_modifier: item.isModifier,
      discount_amount: item.discountAmount,
      pos_employee_id: item.ownerId,
      pos_employee_name: item.ownerName,
      feed_fetched_at: fetchedAt,
    }));

  if (rows.length === 0) return;

  const { error } = await supabase
    .from('focus_order_items')
    .upsert(rows, { onConflict: 'restaurant_id,business_date,focus_check_id,item_key' })
    .select();

  if (error) {
    throw new Error(`focus_order_items upsert failed: ${error.message}`);
  }
}

/**
 * Upsert all payments for a check as a single array upsert (§8.4).
 */
async function upsertPayments(
  supabase: TransactionSupabaseDeps,
  check: FocusCheck,
  restaurantId: string,
  businessDate: string,
  fetchedAt: string,
): Promise<void> {
  const rows = check.payments.map((payment) => ({
    restaurant_id: restaurantId,
    business_date: businessDate,
    focus_check_id: check.checkId,
    payment_key: payment.key,
    payment_id: payment.paymentId,
    name: payment.name,
    amount: payment.amount,
    tip: payment.tip,
    card_last4: payment.cardLast4,
    feed_fetched_at: fetchedAt,
  }));

  if (rows.length === 0) return;

  const { error } = await supabase
    .from('focus_payments')
    .upsert(rows, { onConflict: 'restaurant_id,business_date,focus_check_id,payment_key' })
    .select();

  if (error) {
    throw new Error(`focus_payments upsert failed: ${error.message}`);
  }
}

/**
 * Store the keys of the lines in this file. The unified_sales rollup deletes a
 * line or a check that left the file, because the upserts above only add and
 * change rows. `fetchedAt` is the time before the fetch: the rollup never
 * deletes a row that a newer import wrote.
 */
async function recordFeedKeys(
  supabase: TransactionSupabaseDeps,
  checks: FocusCheck[],
  restaurantId: string,
  businessDate: string,
  fetchedAt: string,
): Promise<void> {
  const keys = Object.fromEntries(
    checks.map((check) => [
      check.checkId,
      {
        items: check.items.filter((item) => !item.isKitchenComment).map((item) => item.key),
        payments: check.payments.map((payment) => payment.key),
      },
    ]),
  );
  const { error } = await supabase
    .from('focus_day_feeds')
    .upsert(
      { restaurant_id: restaurantId, business_date: businessDate, fetched_at: fetchedAt, checks: keys },
      { onConflict: 'restaurant_id,business_date' },
    )
    .select();
  if (error) {
    throw new Error(`focus_day_feeds upsert failed: ${error.message}`);
  }
}

// ── Main export ───────────────────────────────────────────────────────────────

/**
 * Process one business day of Focus POS transaction data.
 *
 * @param deps         Injectable supabase + fetchDatafeed.
 * @param config       Per-connection Lynk API config.
 * @param businessDate ISO date string ('YYYY-MM-DD') to sync.
 * @param options      Optional flags (skipUnifiedSalesSync).
 */
export async function processDayTransactions(
  deps: TransactionSyncDeps,
  config: TransactionSyncConfig,
  businessDate: string,
  options: TransactionSyncOptions = {},
): Promise<TransactionSyncResult> {
  try {
    // ── 1. Build the Lynk config from the connection ─────────────────────────

    const lynkConfig: FocusLynkConfig = {
      baseUrl: config.baseUrl,
      restaurantGuid: config.storeId,
      apiKey: config.apiKey,
      apiSecret: config.apiSecret,
    };

    // ── 2. Fetch the datafeed XML ─────────────────────────────────────────────

    const fetchedAt = new Date().toISOString();
    const lynkDeps: FocusLynkDeps = { fetch: globalThis.fetch };
    const result = await deps.fetchDatafeed(lynkDeps, lynkConfig, businessDate);

    if (!result.ok) {
      if (result.kind === 'inprogress') {
        return { status: 'inprogress' };
      }
      return {
        status: 'error',
        error: result.error,
      };
    }

    // ── 2.5 Delta skip (optional; bulk-sync wires a stateStore) ───────────────
    // Fingerprint the <Checks> block; if it matches the stored state, nothing
    // changed since the last pull — skip parse, upserts, and the day RPC, so
    // focus_orders.updated_at stays untouched and unified_sales sees no
    // phantom churn. Fail-open: store errors → prev=null → normal processing.
    let fingerprint: ChecksFingerprint | null = null;
    if (deps.stateStore) {
      fingerprint = await computeChecksFingerprint(result.xml);
      const stateStore = deps.stateStore;
      const prev = await safeStateStoreCall(
        'get', config.restaurantId, businessDate,
        () => stateStore.get(config.restaurantId, businessDate),
      );
      if (prev && prev.bytes === fingerprint.bytes && prev.sha256 === fingerprint.sha256) {
        await safeStateStoreCall(
          'touch', config.restaurantId, businessDate,
          () => stateStore.touch(config.restaurantId, businessDate, fingerprint as ChecksFingerprint),
        );
        return { status: 'unchanged' };
      }
    }

    // ── 3. Parse the XML ──────────────────────────────────────────────────────

    const { checks, deletedCheckIds } = parseFocusDatafeed(result.xml);

    if (checks.length === 0 && deletedCheckIds.length === 0) {
      // Record the (empty) fingerprint so a subsequent quiet pull for this
      // date can delta-skip via step 2.5 above instead of re-parsing forever
      // (sound-logic review: without this, a repeatedly-empty business date
      // — e.g. "today" before a restaurant opens — never gets a state row,
      // so the fingerprint match at step 2.5 can never trigger for it).
      if (deps.stateStore && fingerprint) {
        const stateStore = deps.stateStore;
        const fp = fingerprint;
        await safeStateStoreCall(
          'record', config.restaurantId, businessDate,
          () => stateStore.record(config.restaurantId, businessDate, fp),
        );
      }
      return { status: 'empty' };
    }

    // ── 4. Soft-delete voided checks (DeleteRecord entries) ───────────────────
    // Voided checks are marked is_voided/voided_at on focus_orders instead of
    // being hard-deleted — this preserves the check + its items/payments so
    // the void amount stays knowable, and gives sync_focus_transactions_to_
    // unified_sales_impl an auditable negative offset row to emit (rather than
    // an orphaned/vanished unified_sales row).

    let voidMarkFailed = false;
    const voidedAt = new Date().toISOString();
    for (const voidedCheckId of deletedCheckIds) {
      const { error: updateError } = await deps.supabase
        .from('focus_orders')
        .update({ is_voided: true, voided_at: voidedAt })
        .eq('restaurant_id', config.restaurantId)
        .eq('business_date', businessDate)
        .eq('focus_check_id', voidedCheckId);
      if (updateError) {
        // Non-fatal for THIS run: log and continue — the check may not exist
        // locally yet. But remember the failure: recording the fingerprint
        // below would make the next tick delta-skip this identical feed and
        // never retry the void, leaving the check un-voided in focus_orders /
        // unified_sales indefinitely (codex review).
        voidMarkFailed = true;
        console.warn(
          `focus_orders void-mark (voided check ${voidedCheckId}): ${updateError.message}`,
        );
      }
    }

    // ── 5. Upsert active checks → items (batched) → payments (batched) ────────
    // §8.4: replace per-item/per-payment await loops with one array upsert per check.

    for (const check of checks) {
      await upsertOrder(deps.supabase, check, config.restaurantId, businessDate, fetchedAt);
      await upsertItems(deps.supabase, check, config.restaurantId, businessDate, fetchedAt);
      await upsertPayments(deps.supabase, check, config.restaurantId, businessDate, fetchedAt);
    }
    if (checks.length > 0) {
      await recordFeedKeys(deps.supabase, checks, config.restaurantId, businessDate, fetchedAt);
    }

    // ── 6. Sync to unified_sales ──────────────────────────────────────────────

    let unifiedSalesSyncFailed = false;
    if (!options.skipUnifiedSalesSync) {
      const { error: rpcError } = await deps.supabase.rpc(
        'sync_focus_transactions_to_unified_sales',
        {
          p_restaurant_id: config.restaurantId,
          p_start_date: businessDate,
          p_end_date: businessDate,
        },
      );
      if (rpcError) {
        // Log but do not abort — data is written, RPC failure is not fatal here.
        console.warn(
          `sync_focus_transactions_to_unified_sales warning: ${rpcError.message}`,
        );
        unifiedSalesSyncFailed = true;
      }
    }

    // Record the fingerprint only once the day is fully synced (voids applied,
    // data written, AND unified_sales caught up). If the RPC or any void
    // mark failed above, deliberately skip the record so the next tick
    // re-fetches, re-parses, and retries instead of matching a
    // "stale-success" fingerprint and delta-skipping forever (codex review:
    // prevents unified_sales — a P&L-critical table — and voided checks from
    // silently drifting stale after a transient failure).
    if (deps.stateStore && fingerprint && !unifiedSalesSyncFailed && !voidMarkFailed) {
      const stateStore = deps.stateStore;
      const fp = fingerprint;
      await safeStateStoreCall(
        'record', config.restaurantId, businessDate,
        () => stateStore.record(config.restaurantId, businessDate, fp),
      );
    }

    return { status: 'ok', checksWritten: checks.length };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    return { status: 'error', error: message };
  }
}

// ── processDateRangeTransactions ──────────────────────────────────────────────

/**
 * Generate the list of ISO date strings between startDate and endDate inclusive,
 * in ascending order.
 */
function dateRange(startDate: string, endDate: string): string[] {
  const dates: string[] = [];
  const start = new Date(startDate + 'T00:00:00Z');
  const end = new Date(endDate + 'T00:00:00Z');
  const current = new Date(start);
  while (current <= end) {
    dates.push(current.toISOString().slice(0, 10));
    current.setUTCDate(current.getUTCDate() + 1);
  }
  return dates;
}

/**
 * Process an explicit date range of Focus POS transaction data.
 *
 * Iterates each date in [startDate, endDate] inclusive, calling
 * processDayTransactions for each with skipUnifiedSalesSync=true (each
 * per-day upsert lands in focus_orders/focus_order_items/focus_payments
 * immediately, so partial progress survives a mid-range worker crash).
 *
 * The unified_sales aggregation is intentionally NOT performed here.
 * A 5-minute pg_cron job (focus-transactions-unified-sales-sync) runs
 * sync_all_focus_transactions_to_unified_sales() in Postgres, which picks up
 * recently written focus_orders rows automatically. Removing the in-worker
 * RPC call is the fix for HTTP 546 edge-worker CPU-limit errors on 6-day
 * custom-range syncs: parsing N × 4.5 MB XML documents was already near the
 * limit, and the final RPC over that many rows pushed the invocation over.
 *
 * Stops early on a day error.
 *
 * Design ref: spec §5.2 / §8.2 (custom range, synchronous, capped at 14 days by caller).
 *
 * @param deps         Injectable supabase + fetchDatafeed + optional processDayTransactions.
 * @param config       Per-connection Lynk API config.
 * @param startDate    ISO date string ('YYYY-MM-DD') — range start (inclusive).
 * @param endDate      ISO date string ('YYYY-MM-DD') — range end (inclusive).
 * @param options      Optional flags (skipUnifiedSalesSync — kept for API compat but unused here).
 */
export async function processDateRangeTransactions(
  deps: DateRangeSyncDeps,
  config: TransactionSyncConfig,
  startDate: string,
  endDate: string,
  options: TransactionSyncOptions = {},
): Promise<DateRangeSyncResult> {
  // Resolve the injectable per-day processor (production: this module's impl).
  const dayProcessor = deps.processDayTransactions ?? processDayTransactions;

  // options.skipUnifiedSalesSync is accepted but no longer acted upon — the
  // range path never calls the RPC regardless (see doc comment above).
  void options;

  const dates = dateRange(startDate, endDate);
  let daysSynced = 0;
  let lastStatus: 'ok' | 'empty' = 'ok';

  for (const date of dates) {
    const result = await dayProcessor(
      { supabase: deps.supabase, fetchDatafeed: deps.fetchDatafeed },
      config,
      date,
      { skipUnifiedSalesSync: true },
    );

    if (result.status === 'error') {
      return {
        status: 'error',
        error: (result as { error?: string }).error,
        daysSynced,
      };
    }

    if (result.status === 'inprogress') {
      // Treat inprogress as a soft error for the range — stop without any RPC.
      return { status: 'error', error: 'InProgress on ' + date, daysSynced };
    }

    daysSynced++;
    // 'unchanged' cannot actually occur here — this path never wires a
    // stateStore (design: range/backfill/manual paths don't delta-skip) — but
    // TransactionSyncResult is a shared type, so fold it into 'ok' rather
    // than widening DateRangeSyncResult['status'] for an unreachable case.
    lastStatus = result.status === 'empty' ? 'empty' : 'ok';
  }

  // unified_sales aggregation is handled by the Postgres cron
  // (focus-transactions-unified-sales-sync), not here. See doc comment above.

  return { status: lastStatus, daysSynced };
}
