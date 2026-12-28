// Pure planner for the store step of `stripe-sync-transactions`.
// No Stripe client, no Supabase client, no fetch. Directly unit-testable
// under vitest (same pattern as `_shared/bankSyncAccountDecision.ts`).
//
// A new Stripe transaction re-keys an existing orphan row when the Stripe
// values match. See docs/superpowers/specs/2026-11-05-bank-reconnect-dedupe-design.md.
// An existing row follows its Stripe transaction. The planner only finds the
// rows to send: `apply_bank_feed_updates` decides again under the row lock.
// See docs/superpowers/specs/2026-12-26-bank-feed-follow-design.md.

/** Projection for the page read of bank rows. Aliases avoid the real columns. */
export const BANK_ROW_MATCH_SELECT =
  'id, stripe_transaction_id, created_at, ta:raw_data->>transacted_at, amt:raw_data->>amount, descr:raw_data->>description, acct:raw_data->>account, rid:raw_data->>id, st:raw_data->>status, upd:raw_data->>updated, pat:raw_data->status_transitions->>posted_at, vat:raw_data->status_transitions->>void_at, excluded_reason';

/** Projection for the page read of `bank_feed_changes`. The row ID is the ID of the bank row. */
export const REVIEW_ROW_SELECT =
  'id:bank_transaction_id, reason, dismissed_at, ta:stripe_data->>transacted_at, amt:stripe_data->>amount, descr:stripe_data->>description, rid:stripe_data->>id, st:stripe_data->>status, upd:stripe_data->>updated, pat:stripe_data->status_transitions->>posted_at, vat:stripe_data->status_transitions->>void_at';

/** Maximum re-keys (rows and tombstones together) for one run. */
export const MAX_REKEYS_PER_RUN = 500;

/** Prefix of a Stripe Financial Connections transaction ID. */
export const STRIPE_TXN_ID_PREFIX = 'fctxn_';

export interface StripeTxn {
  id: string;
  account?: string;
  transacted_at: number;
  amount: number;
  description?: string | null;
  status?: string;
  updated?: number;
  status_transitions?: { posted_at?: number | null; void_at?: number | null } | null;
  [key: string]: unknown;
}

/** The values of a stored Stripe copy. `bank_feed_facts` in SQL reads the same fields. */
interface StoredFacts {
  ta: string | number | null;
  amt: string | number | null;
  descr: string | null;
  rid: string | null;
  st: string | null;
  upd: string | number | null;
  pat: string | number | null;
  vat: string | number | null;
}

export interface BankRowMatch extends StoredFacts {
  id: string;
  stripe_transaction_id: string;
  created_at: string;
  acct: string | null;
  excluded_reason: string | null;
}

export interface ReviewRowMatch extends StoredFacts {
  id: string;
  reason: string;
  dismissed_at: string | null;
}

export interface TombstoneMatch {
  id: string;
  external_transaction_id: string | null;
  transaction_date: string | null;
  amount: number | string | null;
  description: string | null;
  source: string | null;
  connected_bank_id: string | null;
}

export type StoreDecision =
  | { kind: 'skip_existing'; txn: StripeTxn }
  | { kind: 'update_existing'; txn: StripeTxn }
  | { kind: 'skip_tombstoned'; txn: StripeTxn }
  | { kind: 'rekey_row'; txn: StripeTxn; rowId: string; previousStripeId: string }
  | { kind: 'rekey_tombstone'; txn: StripeTxn; tombstoneId: string; previousExternalId: string }
  | { kind: 'defer_rekey'; txn: StripeTxn }
  | { kind: 'insert'; txn: StripeTxn };

function compareStrings(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function toNumber(v: string | number | null | undefined): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

/** Key for a bank row, from the Stripe values. Null when a value is missing. */
export function rowKey(
  transactedAt: string | number | null | undefined,
  amount: string | number | null | undefined,
  description: string | null | undefined,
): string | null {
  const ta = toNumber(transactedAt);
  const amt = toNumber(amount);
  if (ta === null || amt === null) return null;
  return JSON.stringify([ta, amt, description ?? null]);
}

/** Same normalization as `compute_transaction_fingerprint`. */
function normalizeDescription(description: string | null | undefined): string {
  return (description ?? '').toLowerCase().trim().replace(/[^a-z0-9 ]/g, '');
}

function utcDate(value: string | number | null | undefined): string | null {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const d = new Date(typeof value === 'number' ? value * 1000 : value);
  return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
}

/**
 * Key for a tombstone. `amountDollars` is in dollars. The key uses cents.
 * `date` is a DATE string or an ISO instant.
 */
export function tombstoneKey(
  date: string | number | null | undefined,
  amountDollars: string | number | null | undefined,
  description: string | null | undefined,
): string | null {
  const d = utcDate(date);
  const amt = toNumber(amountDollars);
  if (d === null || amt === null) return null;
  return JSON.stringify([d, Math.round(amt * 100), normalizeDescription(description)]);
}

function txnTombstoneKey(txn: StripeTxn): string | null {
  const d = utcDate(txn.transacted_at);
  const amt = toNumber(txn.amount);
  if (d === null || amt === null) return null;
  return JSON.stringify([d, Math.round(amt), normalizeDescription(txn.description)]);
}

/** The time that the bank posted the transaction. Stripe has no top-level `posted_at`. */
export function postedDate(txn: StripeTxn): string | null {
  const postedAt = txn.status_transitions?.posted_at;
  return postedAt ? new Date(postedAt * 1000).toISOString() : null;
}

function hasSameFacts(stored: StoredFacts, txn: StripeTxn): boolean {
  return (
    stored.rid === txn.id &&
    stored.st === (txn.status ?? null) &&
    toNumber(stored.amt) === txn.amount &&
    toNumber(stored.pat) === (txn.status_transitions?.posted_at ?? null) &&
    toNumber(stored.vat) === (txn.status_transitions?.void_at ?? null) &&
    stored.descr === (txn.description ?? null) &&
    toNumber(stored.ta) === txn.transacted_at
  );
}

/** True when the copy is newer than the stored one. A copy with no `updated` is never newer. */
function isNewer(stored: StoredFacts, txn: StripeTxn): boolean {
  return (txn.updated ?? 0) > (toNumber(stored.upd) ?? 0);
}

/**
 * True when the stored row must go to `apply_bank_feed_updates`. A newer `updated` alone is not a change
 * of the line, but the database keeps it. Without it, a slow run can bring an older copy.
 */
export function rowNeedsUpdate(row: BankRowMatch, txn: StripeTxn, review?: ReviewRowMatch): boolean {
  if (review) {
    // The same copy cannot end the wait for the owner, or the choice of a person. All other reviews
    // must see the newest copy: the bank can return to the stored values. When a person excludes the
    // line after "Keep as is", the database can store the copy, because the books do not change.
    const keptByPerson = review.dismissed_at !== null && (row.excluded_reason === null || review.reason === 'returned');
    const waits = review.reason === 'older_line' || keptByPerson;
    return !(waits && hasSameFacts(review, txn)) || isNewer(review, txn);
  }
  // An older version of the sync stored canceled transactions as normal rows.
  if (txn.status === 'void' && row.excluded_reason === null) return true;
  const storedUpdated = toNumber(row.upd);
  if (row.rid === txn.id && storedUpdated !== null && (txn.updated ?? storedUpdated) < storedUpdated) return false;
  return !hasSameFacts(row, txn) || isNewer(row, txn);
}

/**
 * The other stored statuses that a copy can take, best first. A `pending` copy can be old, so it can
 * take a `posted` row. A `posted` copy and a `void` copy never join, because these statuses are final.
 */
const REKEY_STATUSES: Record<string, readonly (string | null)[]> = {
  pending: ['posted', null],
  posted: ['pending', null],
  void: ['pending', null],
};

/** Takes the oldest row with one of the statuses out of the pool. An earlier status is better. */
function takeRow(
  pool: BankRowMatch[] | undefined,
  statuses: readonly (string | null)[],
  isFree: (row: BankRowMatch) => boolean,
): BankRowMatch | undefined {
  if (!pool) return undefined;
  for (const status of statuses) {
    const index = pool.findIndex((r) => r.st === status && isFree(r));
    if (index >= 0) return pool.splice(index, 1)[0];
  }
  return undefined;
}

export interface PlanInput {
  txns: StripeTxn[];
  rows: BankRowMatch[];
  tombstones: TombstoneMatch[];
  bankId: string;
  reviews?: ReviewRowMatch[];
}

/** Returns one decision for each Stripe transaction, in input order. */
export function planTransactionStore(input: PlanInput): StoreDecision[] {
  const { txns, rows, tombstones, bankId, reviews } = input;
  const stripeIds = new Set(txns.map((t) => t.id));
  const rowsByStripeId = new Map(rows.map((r) => [r.stripe_transaction_id, r]));
  const reviewsByRowId = new Map((reviews ?? []).map((r) => [r.id, r]));
  const tombIds = new Set(
    tombstones.map((t) => t.external_transaction_id).filter((x): x is string => !!x),
  );
  const liveAccounts = new Set(txns.map((t) => t.account));

  // Orphan rows, oldest first, grouped by key.
  const rowPools = new Map<string, BankRowMatch[]>();
  const sortedRows = [...rows].sort(
    (a, b) => compareStrings(a.created_at, b.created_at) || compareStrings(a.id, b.id),
  );
  for (const r of sortedRows) {
    // Imported rows (csv_, manual_) are never orphans.
    if (!r.stripe_transaction_id.startsWith(STRIPE_TXN_ID_PREFIX)) continue;
    if (stripeIds.has(r.stripe_transaction_id)) continue;
    const k = rowKey(r.ta, r.amt, r.descr);
    if (k === null) continue;
    const pool = rowPools.get(k);
    if (pool) pool.push(r);
    else rowPools.set(k, [r]);
  }

  // Orphan tombstones, grouped by key.
  const tombPools = new Map<string, TombstoneMatch[]>();
  const sortedTombs = [...tombstones].sort((a, b) => compareStrings(a.id, b.id));
  for (const t of sortedTombs) {
    const ext = t.external_transaction_id;
    if (!ext || !ext.startsWith(STRIPE_TXN_ID_PREFIX)) continue;
    if (t.source !== 'bank_integration' || t.connected_bank_id !== bankId) continue;
    if (stripeIds.has(ext)) continue;
    const k = tombstoneKey(t.transaction_date, t.amount, t.description);
    if (k === null) continue;
    const pool = tombPools.get(k);
    if (pool) pool.push(t);
    else tombPools.set(k, [t]);
  }

  // An equal status goes first, for all transactions, and a canceled copy goes last. So a canceled
  // copy cannot take the row of a posted copy that has the same date, amount and text.
  const newTxns = txns.filter((t) => !rowsByStripeId.has(t.id) && !tombIds.has(t.id));
  const rowsByTxnId = new Map<string, BankRowMatch>();
  const assignRows = (copies: StripeTxn[], statusesOf: (txn: StripeTxn) => readonly (string | null)[]) => {
    for (const txn of copies) {
      const k = rowsByTxnId.has(txn.id) ? null : rowKey(txn.transacted_at, txn.amount, txn.description);
      if (k === null) continue;
      // A row of a different live account is a different transaction. A rotated fca_ is not live.
      const r = takeRow(rowPools.get(k), statusesOf(txn),
        (row) => !row.acct || row.acct === txn.account || !liveAccounts.has(row.acct));
      if (r) rowsByTxnId.set(txn.id, r);
    }
  };
  const otherStatuses = (txn: StripeTxn) => REKEY_STATUSES[txn.status ?? ''] ?? [null];
  assignRows(newTxns, (txn) => [txn.status ?? null]);
  assignRows(newTxns.filter((t) => t.status !== 'void'), otherStatuses);
  assignRows(newTxns.filter((t) => t.status === 'void'), otherStatuses);

  let rekeys = 0;
  const decisions: StoreDecision[] = [];
  for (const txn of txns) {
    const existing = rowsByStripeId.get(txn.id);
    if (existing) {
      const needsUpdate = rowNeedsUpdate(existing, txn, reviewsByRowId.get(existing.id));
      decisions.push({ kind: needsUpdate ? 'update_existing' : 'skip_existing', txn });
      continue;
    }
    if (tombIds.has(txn.id)) {
      decisions.push({ kind: 'skip_tombstoned', txn });
      continue;
    }
    const r = rowsByTxnId.get(txn.id);
    const tk = txnTombstoneKey(txn);
    const t = r || tk === null ? undefined : tombPools.get(tk)?.shift();

    if (!r && !t) {
      decisions.push({ kind: 'insert', txn });
      continue;
    }
    // The candidate is already taken, so one orphan holds back one transaction only.
    if (rekeys >= MAX_REKEYS_PER_RUN) {
      decisions.push({ kind: 'defer_rekey', txn });
      continue;
    }
    rekeys++;
    if (r) {
      decisions.push({
        kind: 'rekey_row',
        txn,
        rowId: r.id,
        previousStripeId: r.stripe_transaction_id,
      });
    } else if (t) {
      decisions.push({
        kind: 'rekey_tombstone',
        txn,
        tombstoneId: t.id,
        // The pool holds only tombstones with an ID.
        previousExternalId: t.external_transaction_id as string,
      });
    }
  }
  return decisions;
}
