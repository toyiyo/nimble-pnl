// The store step of stripe-sync-transactions, without Supabase imports, so that vitest can test it.
// See docs/superpowers/specs/2026-12-26-bank-feed-follow-design.md.

import { postedDate, type StripeTxn } from './bankTransactionRekey.ts';

/** `apply_bank_feed_updates` refuses a larger batch. */
export const BANK_FEED_BATCH_SIZE = 200;

/** `bank_feed_void_reason()` in SQL has the same text. */
export const VOID_REASON = 'The bank canceled this transaction (Stripe status: void)';

/** The result of `apply_bank_feed_updates`: one count for each result, and the IDs with no result. */
export interface BankFeedBatchResult {
  updated: number;
  reposted: number;
  excluded: number;
  /** The good copy took the place of a canceled line. An older database does not send it. */
  swapped?: number;
  review: number;
  held: number;
  remaining: string[];
}

export interface BankFeedTotals {
  updated: number;
  needsReview: number;
  held: number;
  failed: boolean;
}

/**
 * Sends the transactions in batches, one after the other. The function in the database stops after
 * some seconds and gives back the IDs that remain. They go again, but only while the list gets shorter.
 */
export async function sendBankFeedUpdates(
  txns: StripeTxn[],
  applyBatch: (batch: StripeTxn[]) => PromiseLike<{ data: unknown; error: { message: string } | null }>,
): Promise<BankFeedTotals> {
  const totals: BankFeedTotals = { updated: 0, needsReview: 0, held: 0, failed: false };
  for (let start = 0; start < txns.length; start += BANK_FEED_BATCH_SIZE) {
    let batch = txns.slice(start, start + BANK_FEED_BATCH_SIZE);
    while (batch.length > 0) {
      const { data, error } = await applyBatch(batch);
      if (error) {
        console.error('[SYNC-TRANSACTIONS] Error updating transactions:', error.message);
        totals.failed = true;
        break;
      }
      const result = data as BankFeedBatchResult;
      totals.updated += result.updated + result.reposted + result.excluded + (result.swapped ?? 0);
      totals.needsReview += result.review;
      totals.held += result.held;

      const remaining = new Set(result.remaining);
      const next = batch.filter((txn) => remaining.has(txn.id));
      if (next.length === batch.length) {
        console.error('[SYNC-TRANSACTIONS] The update batch made no progress');
        totals.failed = true;
        break;
      }
      batch = next;
    }
  }
  return totals;
}

/** The columns of a new row that come from the Stripe transaction. A canceled one never enters the books. */
export function newRowFacts(txn: StripeTxn) {
  return {
    stripe_transaction_id: txn.id,
    transaction_date: new Date(txn.transacted_at * 1000).toISOString(),
    posted_date: postedDate(txn),
    amount: txn.amount / 100, // Stripe gives cents
    description: txn.description,
    status: txn.status,
    excluded_reason: txn.status === 'void' ? VOID_REASON : null,
    raw_data: txn,
  };
}

/** A canceled transaction is excluded, so the count of new transactions does not have it. */
export function isNewForUser(txn: StripeTxn): boolean {
  return txn.status !== 'void';
}

/** A failed store step, or the reason why a run has no new, changed or review transaction. The screen has its own text for other runs. */
export function syncMessage(run: {
  synced: number;
  feed: BankFeedTotals;
  subscribing: boolean;
  needsReauth: boolean;
  /** The result of `storeSucceeded`. */
  stored: boolean;
}): string | undefined {
  if (!run.stored) return 'Some changes from the bank were not saved. Sync again.';
  if (run.synced + run.feed.updated + run.feed.needsReview > 0) return undefined;
  if (run.subscribing) {
    return "Transaction sync initiated for one or more accounts. This will take a few minutes as we fetch your transaction history from the bank. You'll see transactions appear automatically once the sync completes.";
  }
  return run.needsReauth ? 'One or more accounts need to be reconnected before they can sync.' : undefined;
}

/** `last_sync_at` advances only when each step of the store succeeded. */
export function storeSucceeded(step: { readOk: boolean; rekeyFailed: boolean; feed: BankFeedTotals }): boolean {
  return step.readOk && !step.rekeyFailed && !step.feed.failed;
}
