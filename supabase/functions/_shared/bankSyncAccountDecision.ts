// Pure per-account sync decision logic for `stripe-sync-transactions`.
// No Stripe client, no Supabase client, no fetch — directly unit-testable
// under vitest (mirrors the pattern already used by `_shared/resolveChannels.ts`
// and `_shared/bankReauthStages.ts`).
//
// See docs/superpowers/specs/2026-07-23-bank-reauth-flow-design.md §4.3.

/** What the sync run should do next for a single Financial Connections account. */
export type AccountAction =
  | { kind: 'needs_reauth' }
  | { kind: 'subscribe' }
  | { kind: 'refresh_and_fetch' };

/** The per-account entry the response's `accounts` array reports. */
export type AccountSyncStatus = 'ok' | 'subscribing' | 'needs_reauth' | 'refresh_failed';

export interface AccountSyncResult {
  accountId: string;
  synced: number;
  status: AccountSyncStatus;
  error?: string;
}

/**
 * Decides what to do with one account, given Stripe's account status and
 * whether it already carries the `transactions` feature subscription.
 *
 * `accountStatus !== 'active'` always wins — an inactive account cannot be
 * refreshed or fetched regardless of subscription state (design §4.3.1).
 */
export function decideAccountAction(input: {
  accountStatus: string;
  hasTransactionsSub: boolean;
}): AccountAction {
  if (input.accountStatus !== 'active') {
    return { kind: 'needs_reauth' };
  }
  if (!input.hasTransactionsSub) {
    return { kind: 'subscribe' };
  }
  return { kind: 'refresh_and_fetch' };
}

/** Result entry for an account that needed re-authorization: no fetch happened. */
export function resultForNeedsReauth(accountId: string): AccountSyncResult {
  return { accountId, synced: 0, status: 'needs_reauth' };
}

/** Result entry for an account newly subscribed to `transactions`: Stripe is
 * still backfilling, so there is nothing to fetch on this run. */
export function resultForSubscribing(accountId: string): AccountSyncResult {
  return { accountId, synced: 0, status: 'subscribing' };
}

/**
 * Result entry for an account whose refresh was attempted. A
 * `transaction_refresh.status === 'failed'` is a hard signal (design
 * §4.3.2/.3): it produces an error result with `synced: 0` regardless of
 * `syncedCount`, so a failed refresh never gets credited with rows that in
 * fact came from stale, previously-fetched data. Any other status (including
 * `undefined`, when Stripe reports no refresh was attempted) reports the
 * real synced count as `ok`.
 */
export function resultForRefresh(
  accountId: string,
  refreshStatus: string | undefined,
  syncedCount: number,
): AccountSyncResult {
  if (refreshStatus === 'failed') {
    return {
      accountId,
      synced: 0,
      status: 'refresh_failed',
      error: `Transaction refresh failed for account ${accountId}`,
    };
  }
  return { accountId, synced: syncedCount, status: 'ok' };
}

/**
 * Result entry for an account whose transaction fetch threw. The status is
 * `refresh_failed` and `synced` is 0, so `shouldStampLastSyncAt` stays false
 * when no other account succeeded.
 */
export function resultForFetchFailed(accountId: string): AccountSyncResult {
  // The error text is stored in `connected_banks.sync_error` and shown to
  // users. Keep Stripe error text out of it. The caller logs the detail.
  return {
    accountId,
    synced: 0,
    status: 'refresh_failed',
    error: `Transaction fetch failed for account ${accountId}`,
  };
}

/**
 * Whether `connected_banks.last_sync_at` should be stamped for this run.
 * Only true when at least one account actually completed a successful
 * refresh+fetch (design §4.3.3: "last_sync_at = now() only when the refresh
 * succeeded"). A bank where every account needs reauth, is still
 * subscribing, or whose only refresh attempt failed must not claim it
 * "synced".
 */
export function shouldStampLastSyncAt(results: AccountSyncResult[]): boolean {
  return results.some((r) => r.status === 'ok');
}

/** The fields of `account.transaction_refresh` that this module reads. Times are in seconds. */
type TransactionRefresh = { status: string; last_attempted_at: number } | null | undefined;

/**
 * The two times that the job for clear transfers waits for. A bank that is not
 * complete can hold the true other side of a transfer.
 *
 * `transactions_stored_at`: the start of a run that stored each transaction of each
 * account. It is not the end, because two runs can overlap. An older run can end
 * while a newer run still stores lines. A run that starts after a line reads each
 * line that the run of that line read.
 * `transactions_synced_at`: the app has the transactions up to this time. It is
 * the oldest finished refresh, and not the time of this run. Read each refresh
 * from the account before this run starts a new one: the list can miss the
 * transactions of a refresh that is pending.
 */
export function transactionStamps(run: {
  results: AccountSyncResult[];
  refreshes: TransactionRefresh[];
  insertFailed: boolean;
  /** Re-keys that wait for the next run. */
  deferredCount: number;
  /** The time before the first list call of this run. */
  startedAt: string;
}): { transactions_stored_at?: string; transactions_synced_at?: string } {
  const isStored =
    run.results.length > 0 && run.results.every((r) => r.status === 'ok') && !run.insertFailed && run.deferredCount === 0;
  if (!isStored) return {};
  const isFresh =
    run.refreshes.length === run.results.length && run.refreshes.every((refresh) => refresh?.status === 'succeeded');
  if (!isFresh) return { transactions_stored_at: run.startedAt };
  const oldest = Math.min(...run.refreshes.map((refresh) => refresh!.last_attempted_at));
  return { transactions_stored_at: run.startedAt, transactions_synced_at: new Date(oldest * 1000).toISOString() };
}

/**
 * `data_current_through` = MAX(transaction_date) over the rows actually held
 * for the bank (design §4.3.3), recomputed after insert. Never invents a
 * date: an empty/all-null input returns null rather than `now()`.
 */
export function computeDataCurrentThrough(
  dates: Array<string | Date | null | undefined>,
): string | null {
  let max: number | null = null;
  for (const d of dates) {
    if (!d) continue;
    const t = new Date(d).getTime();
    if (Number.isNaN(t)) continue;
    if (max === null || t > max) max = t;
  }
  return max === null ? null : new Date(max).toISOString();
}
