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

export interface BankRowMatch {
  id: string;
  stripe_transaction_id: string;
  created_at: string;
  ta: string | number | null;
  amt: string | number | null;
  descr: string | null;
  acct: string | null;
  rid: string | null;
  st: string | null;
  upd: string | number | null;
  pat: string | number | null;
  vat: string | number | null;
  excluded_reason: string | null;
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

/**
 * True when the stored row must go to `apply_bank_feed_updates`. A new
 * `updated` alone is not a change. `bank_feed_facts` compares the same fields.
 */
export function rowNeedsUpdate(row: BankRowMatch, txn: StripeTxn, hasReview: boolean): boolean {
  // A row with a review must see the newest copy: the bank can return to the stored values.
  if (hasReview) return true;
  // An older version of the sync stored canceled transactions as normal rows.
  if (txn.status === 'void' && row.excluded_reason === null) return true;
  const storedUpdated = toNumber(row.upd);
  if (row.rid === txn.id && storedUpdated !== null && (txn.updated ?? storedUpdated) < storedUpdated) return false;
  return (
    row.rid !== txn.id ||
    row.st !== (txn.status ?? null) ||
    toNumber(row.amt) !== txn.amount ||
    toNumber(row.pat) !== (txn.status_transitions?.posted_at ?? null) ||
    toNumber(row.vat) !== (txn.status_transitions?.void_at ?? null) ||
    row.descr !== (txn.description ?? null) ||
    toNumber(row.ta) !== txn.transacted_at
  );
}

export interface PlanInput {
  txns: StripeTxn[];
  rows: BankRowMatch[];
  tombstones: TombstoneMatch[];
  bankId: string;
  /** Row IDs in `bank_feed_changes`. */
  reviewIds?: ReadonlySet<string>;
}

/** Returns one decision for each Stripe transaction, in input order. */
export function planTransactionStore(input: PlanInput): StoreDecision[] {
  const { txns, rows, tombstones, bankId, reviewIds } = input;
  const stripeIds = new Set(txns.map((t) => t.id));
  const rowsByStripeId = new Map(rows.map((r) => [r.stripe_transaction_id, r]));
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

  let rekeys = 0;
  const decisions: StoreDecision[] = [];
  for (const txn of txns) {
    const existing = rowsByStripeId.get(txn.id);
    if (existing) {
      const needsUpdate = rowNeedsUpdate(existing, txn, reviewIds?.has(existing.id) ?? false);
      decisions.push({ kind: needsUpdate ? 'update_existing' : 'skip_existing', txn });
      continue;
    }
    if (tombIds.has(txn.id)) {
      decisions.push({ kind: 'skip_tombstoned', txn });
      continue;
    }
    const rk = rowKey(txn.transacted_at, txn.amount, txn.description);
    const rowPool = rk === null ? undefined : rowPools.get(rk);
    // A row of a different live account is a different transaction. A rotated fca_ is not live.
    const rowIndex = rowPool
      ? rowPool.findIndex((r) => !r.acct || r.acct === txn.account || !liveAccounts.has(r.acct))
      : -1;
    const r = rowIndex >= 0 ? rowPool?.splice(rowIndex, 1)[0] : undefined;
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
