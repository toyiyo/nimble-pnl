import { describe, it, expect } from 'vitest';
import {
  BANK_ROW_MATCH_SELECT,
  MAX_REKEYS_PER_RUN,
  rowKey,
  tombstoneKey,
  planTransactionStore,
  postedDate,
  type StripeTxn,
  type BankRowMatch,
  type ReviewRowMatch,
  type TombstoneMatch,
} from '../../supabase/functions/_shared/bankTransactionRekey';

const T0 = 1_760_000_000;
const txn = (id: string, o: Partial<StripeTxn> = {}): StripeTxn => ({
  id,
  account: 'fca_1',
  transacted_at: T0,
  amount: -1250,
  description: 'Acme Foods',
  status: 'posted',
  updated: T0,
  status_transitions: { posted_at: T0, void_at: null },
  ...o,
});
const row = (id: string, sid: string, o: Partial<BankRowMatch> = {}): BankRowMatch => ({
  id,
  stripe_transaction_id: sid,
  created_at: '2026-01-01T00:00:00Z',
  ta: String(T0),
  amt: '-1250',
  descr: 'Acme Foods',
  acct: null,
  rid: sid,
  st: 'posted',
  upd: String(T0),
  pat: String(T0),
  vat: null,
  excluded_reason: null,
  ...o,
});
const tomb = (id: string, ext: string | null, o: Partial<TombstoneMatch> = {}): TombstoneMatch => ({
  id,
  external_transaction_id: ext,
  transaction_date: new Date(T0 * 1000).toISOString().slice(0, 10),
  amount: -12.5,
  description: 'Acme Foods',
  source: 'bank_integration',
  connected_bank_id: 'bank1',
  ...o,
});
const plan = (txns: StripeTxn[], rows: BankRowMatch[] = [], tombstones: TombstoneMatch[] = []) =>
  planTransactionStore({ txns, rows, tombstones, bankId: 'bank1' });

describe('constants', () => {
  it('has the expected select projection', () => {
    expect(BANK_ROW_MATCH_SELECT).toBe(
      'id, stripe_transaction_id, created_at, ta:raw_data->>transacted_at, amt:raw_data->>amount, descr:raw_data->>description, acct:raw_data->>account, rid:raw_data->>id, st:raw_data->>status, upd:raw_data->>updated, pat:raw_data->status_transitions->>posted_at, vat:raw_data->status_transitions->>void_at, excluded_reason',
    );
    expect(MAX_REKEYS_PER_RUN).toBe(500);
  });
});

describe('rowKey', () => {
  it('matches text and number forms', () => {
    expect(rowKey(String(T0), '-1250', 'a')).toBe(rowKey(T0, -1250, 'a'));
  });
  it('returns null with no raw_data', () => {
    expect(rowKey(null, null, null)).toBeNull();
    expect(rowKey('x', '1', 'a')).toBeNull();
  });
  it('matches a null description with a null description', () => {
    expect(rowKey(T0, 1, null)).toBe(rowKey(T0, 1, undefined));
  });
});

describe('tombstoneKey', () => {
  it('uses the UTC date, cents, and normalized description', () => {
    const t = tomb('t1', 'fctxn_old', { description: '  Acme, Foods! #1 ' });
    expect(tombstoneKey(t.transaction_date, t.amount, t.description)).toBe(
      tombstoneKey(new Date(T0 * 1000).toISOString(), -12.5, 'acme foods 1'),
    );
  });
  it('keys a 23:30Z instant on the UTC date', () => {
    const ts = Date.UTC(2026, 0, 5, 23, 30) / 1000;
    const k = JSON.parse(tombstoneKey(new Date(ts * 1000).toISOString(), -1, 'a')!);
    expect(k[0]).toBe('2026-01-05');
  });
  it('returns null for a bad date', () => {
    expect(tombstoneKey(null, 1, 'a')).toBeNull();
    expect(tombstoneKey('2026-01-01', Number.NaN, 'a')).toBeNull();
  });
});

describe('planTransactionStore: section 3.1 table', () => {
  it('1 orphan, 1 new: 1 rekey', () => {
    const d = plan([txn('fctxn_new')], [row('r1', 'fctxn_old')]);
    expect(d).toEqual([
      { kind: 'rekey_row', txn: txn('fctxn_new'), rowId: 'r1', previousStripeId: 'fctxn_old' },
    ]);
  });
  it('2 orphans, 2 new: 2 rekeys', () => {
    const d = plan(
      [txn('n1'), txn('n2')],
      [row('r1', 'fctxn_o1'), row('r2', 'fctxn_o2')],
    );
    expect(d).toMatchObject([
      { kind: 'rekey_row', txn: txn('n1'), rowId: 'r1', previousStripeId: 'fctxn_o1' },
      { kind: 'rekey_row', txn: txn('n2'), rowId: 'r2', previousStripeId: 'fctxn_o2' },
    ]);
  });
  it('1 orphan, 2 new: 1 rekey, 1 insert', () => {
    const d = plan([txn('n1'), txn('n2')], [row('r1', 'fctxn_o1')]);
    expect(d.map((x) => x.kind)).toEqual(['rekey_row', 'insert']);
  });
  it('2 orphans, 1 new: 1 rekey, orphan stays', () => {
    const d = plan([txn('n1')], [row('r1', 'fctxn_o1'), row('r2', 'fctxn_o2')]);
    expect(d).toHaveLength(1);
    expect(d[0].kind).toBe('rekey_row');
  });
  it('0 orphans, 1 new: insert', () => {
    expect(plan([txn('n1')]).map((x) => x.kind)).toEqual(['insert']);
  });
});

describe('planTransactionStore: rules', () => {
  it('keeps two real identical transactions and inserts a third', () => {
    const d = plan(
      [txn('a'), txn('b'), txn('c')],
      [row('r1', 'a'), row('r2', 'b')],
    );
    expect(d.map((x) => x.kind)).toEqual(['skip_existing', 'skip_existing', 'insert']);
  });
  it('handles fca_ rotation', () => {
    const d = plan([txn('n1', { account: 'fca_2' })], [row('r1', 'fctxn_o1')]);
    expect(d[0].kind).toBe('rekey_row');
  });
  it('never matches a row with no raw_data', () => {
    const d = plan([txn('n1')], [row('r1', 'fctxn_o1', { ta: null, amt: null, descr: null })]);
    expect(d[0].kind).toBe('insert');
  });
  it('never matches a csv_ row', () => {
    const d = plan([txn('n1')], [row('r1', 'csv_abc', { ta: null, amt: null, descr: null })]);
    expect(d[0].kind).toBe('insert');
  });
  it('never matches an imported row with Stripe-shaped raw_data', () => {
    const d = plan([txn('n1'), txn('n2')], [row('r1', 'csv_abc'), row('r2', 'manual_abc')]);
    expect(d.map((x) => x.kind)).toEqual(['insert', 'insert']);
  });
  it('does not match a row of a different live account', () => {
    const d = plan(
      [txn('n1', { account: 'fca_1' }), txn('n2', { account: 'fca_2', amount: -1 })],
      [row('r1', 'fctxn_o1', { acct: 'fca_2' })],
    );
    expect(d.map((x) => x.kind)).toEqual(['insert', 'insert']);
  });
  it('matches a row of the same account', () => {
    const d = plan([txn('n1')], [row('r1', 'fctxn_o1', { acct: 'fca_1' })]);
    expect(d[0].kind).toBe('rekey_row');
  });
  it('matches a row of an account that is not live', () => {
    const d = plan([txn('n1')], [row('r1', 'fctxn_o1', { acct: 'fca_rotated' })]);
    expect(d[0].kind).toBe('rekey_row');
  });
  it('passes over a live-account row to a row of the same account', () => {
    const d = plan(
      [txn('n1', { account: 'fca_1' }), txn('n2', { account: 'fca_2', amount: -1 })],
      [row('r1', 'fctxn_o1', { acct: 'fca_2' }), row('r2', 'fctxn_o2', { acct: 'fca_1' })],
    );
    expect(d[0]).toMatchObject({ kind: 'rekey_row', rowId: 'r2' });
  });
  it('matches a zero amount and an epoch timestamp on a row', () => {
    const t = { transacted_at: 0, amount: 0 };
    expect(rowKey('0', '0', 'Acme Foods')).not.toBeNull();
    const d = plan([txn('n1', t)], [row('r1', 'fctxn_o1', { ta: '0', amt: '0' })]);
    expect(d[0].kind).toBe('rekey_row');
  });
  it('matches a zero amount and an epoch timestamp on a tombstone', () => {
    const t = { transacted_at: 0, amount: 0 };
    expect(tombstoneKey('1970-01-01', 0, 'Acme Foods')).not.toBeNull();
    const d = plan(
      [txn('fctxn_a', t)],
      [],
      [tomb('t1', 'fctxn_old', { transaction_date: '1970-01-01', amount: 0 })],
    );
    expect(d[0].kind).toBe('rekey_tombstone');
  });
  it('matches a null description with a null description', () => {
    const d = plan(
      [txn('n1', { description: null })],
      [row('r1', 'fctxn_o1', { descr: null })],
    );
    expect(d[0].kind).toBe('rekey_row');
  });
  it('uses the oldest orphan first', () => {
    const d = plan(
      [txn('n1')],
      [
        row('r2', 'fctxn_o2', { created_at: '2026-02-01T00:00:00Z' }),
        row('r1', 'fctxn_o1', { created_at: '2026-01-01T00:00:00Z' }),
      ],
    );
    expect(d[0]).toMatchObject({ rowId: 'r1', previousStripeId: 'fctxn_o1' });
  });
  it('breaks a created_at tie by id', () => {
    const d = plan([txn('n1')], [row('rb', 'fctxn_ob'), row('ra', 'fctxn_oa')]);
    expect(d[0]).toMatchObject({ rowId: 'ra' });
  });
  it('does not match when the key differs', () => {
    const d = plan([txn('n1', { amount: -999 })], [row('r1', 'fctxn_o1')]);
    expect(d[0].kind).toBe('insert');
  });
});

describe('planTransactionStore: a re-key looks at the status', () => {
  const VOID = { status: 'void', status_transitions: { posted_at: null, void_at: T0 } };
  const PENDING = { status: 'pending', status_transitions: { posted_at: null, void_at: null } };
  const pairs = (txns: StripeTxn[], rows: BankRowMatch[]) =>
    plan(txns, rows).map((d) => `${d.txn.id} ${d.kind === 'rekey_row' ? d.rowId : d.kind}`);

  it('gives each copy the row with its status, in both orders', () => {
    const rows = [row('rp', 'fctxn_o1'), row('rv', 'fctxn_o2', { st: 'void' })];
    expect(pairs([txn('v', VOID), txn('p')], rows)).toEqual(['v rv', 'p rp']);
    expect(pairs([txn('p'), txn('v', VOID)], [...rows].reverse())).toEqual(['p rp', 'v rv']);
  });
  it('keeps the equal row for a later copy', () => {
    const rows = [row('r1', 'fctxn_o1', { st: 'pending' }), row('r2', 'fctxn_o2')];
    expect(pairs([txn('x', PENDING), txn('p')], rows)).toEqual(['x r1', 'p r2']);
    expect(pairs([txn('v', VOID), txn('p')], rows)).toEqual(['v r1', 'p r2']);
  });
  it('gives a pending row to a posted copy before a canceled copy', () => {
    const rows = [row('r1', 'fctxn_o1', { st: 'pending' })];
    expect(pairs([txn('v', VOID), txn('p')], rows)).toEqual(['v insert', 'p r1']);
  });
  it('lets an old pending copy take a posted row', () => {
    expect(pairs([txn('x', PENDING)], [row('r1', 'fctxn_o1')])).toEqual(['x r1']);
  });
  it('never joins a posted and a void transaction', () => {
    expect(pairs([txn('v', VOID)], [row('r1', 'fctxn_o1')])).toEqual(['v insert']);
    expect(pairs([txn('p')], [row('r1', 'fctxn_o1', { st: 'void' })])).toEqual(['p insert']);
    expect(pairs([txn('x', PENDING)], [row('r1', 'fctxn_o1', { st: 'void' })])).toEqual(['x insert']);
  });
  it('follows a pending row, and uses a row with no status last', () => {
    const rows = [row('r1', 'fctxn_o1', { st: null }), row('r2', 'fctxn_o2', { st: 'pending' })];
    expect(pairs([txn('v', VOID)], rows)).toEqual(['v r2']);
    expect(pairs([txn('p')], rows)).toEqual(['p r2']);
    expect(pairs([txn('p')], rows.slice(0, 1))).toEqual(['p r1']);
  });
});

describe('planTransactionStore: tombstones', () => {
  it('skips an ID hit', () => {
    const d = plan([txn('fctxn_x')], [], [tomb('t1', 'fctxn_x')]);
    expect(d[0].kind).toBe('skip_tombstoned');
  });
  it('rekeys a reissued ID', () => {
    const d = plan([txn('fctxn_new')], [], [tomb('t1', 'fctxn_old')]);
    expect(d[0]).toEqual({
      kind: 'rekey_tombstone',
      txn: txn('fctxn_new'),
      tombstoneId: 't1',
      previousExternalId: 'fctxn_old',
    });
  });
  it('limits one tombstone to one transaction', () => {
    const d = plan([txn('fctxn_a'), txn('fctxn_b')], [], [tomb('t1', 'fctxn_old')]);
    expect(d.map((x) => x.kind)).toEqual(['rekey_tombstone', 'insert']);
  });
  it('ignores a tombstone of another bank', () => {
    const d = plan([txn('fctxn_a')], [], [tomb('t1', 'fctxn_old', { connected_bank_id: 'other' })]);
    expect(d[0].kind).toBe('insert');
  });
  it('ignores a non-fctxn_ ID', () => {
    const d = plan([txn('fctxn_a')], [], [tomb('t1', 'csv_old')]);
    expect(d[0].kind).toBe('insert');
  });
  it('ignores a null ID and a non-bank source', () => {
    const d = plan(
      [txn('fctxn_a')],
      [],
      [tomb('t1', null), tomb('t2', 'fctxn_o', { source: 'manual' })],
    );
    expect(d[0].kind).toBe('insert');
  });
  it('ignores a tombstone whose ID is in the Stripe list', () => {
    const d = plan([txn('fctxn_a'), txn('fctxn_b')], [], [tomb('t1', 'fctxn_a')]);
    expect(d.map((x) => x.kind)).toEqual(['skip_tombstoned', 'insert']);
  });
  it('matches a normalized description', () => {
    const d = plan(
      [txn('fctxn_a', { description: 'SYSCO  Foods!' })],
      [],
      [tomb('t1', 'fctxn_old', { description: 'sysco  foods' })],
    );
    expect(d[0].kind).toBe('rekey_tombstone');
  });
  it('uses the row match before the tombstone match', () => {
    const d = plan([txn('fctxn_a')], [row('r1', 'fctxn_o')], [tomb('t1', 'fctxn_old')]);
    expect(d[0].kind).toBe('rekey_row');
  });
  it('skips an existing row before a tombstone', () => {
    const d = plan([txn('a')], [row('r1', 'a')], [tomb('t1', 'a')]);
    expect(d[0].kind).toBe('skip_existing');
  });
});

describe('planTransactionStore: limit', () => {
  const many = (n: number) => {
    const txns: StripeTxn[] = [];
    const rows: BankRowMatch[] = [];
    for (let i = 0; i < n; i++) {
      txns.push(txn(`n${i}`, { amount: -i - 1 }));
      rows.push(row(`r${i}`, `fctxn_o${i}`, { amt: String(-i - 1) }));
    }
    return { txns, rows };
  };
  it('defers match 501, does not insert', () => {
    const { txns, rows } = many(MAX_REKEYS_PER_RUN + 1);
    const d = plan(txns, rows);
    expect(d.filter((x) => x.kind === 'rekey_row')).toHaveLength(MAX_REKEYS_PER_RUN);
    expect(d[MAX_REKEYS_PER_RUN].kind).toBe('defer_rekey');
    expect(d.some((x) => x.kind === 'insert')).toBe(false);
  });
  it('holds one orphan for one deferred match and inserts the next', () => {
    const { txns, rows } = many(MAX_REKEYS_PER_RUN);
    const d = plan(
      [...txns, txn('same1', { description: 'Other' }), txn('same2', { description: 'Other' })],
      [...rows, row('rx', 'fctxn_ox', { descr: 'Other' })],
    );
    expect(d.slice(-2).map((x) => x.kind)).toEqual(['defer_rekey', 'insert']);
  });
  it('shares the limit between row and tombstone rekeys', () => {
    const { txns, rows } = many(MAX_REKEYS_PER_RUN);
    const extra = txn('fctxn_extra', { description: 'Other' });
    const d = plan([...txns, extra], rows, [tomb('t1', 'fctxn_old', { description: 'Other' })]);
    expect(d[MAX_REKEYS_PER_RUN].kind).toBe('defer_rekey');
  });
});

describe('planTransactionStore: an existing row follows Stripe', () => {
  const pending = { st: 'pending', pat: null } as const;
  const kind = (t: StripeTxn, r: BankRowMatch, reviews?: ReviewRowMatch[]) =>
    planTransactionStore({ txns: [t], rows: [r], tombstones: [], bankId: 'bank1', reviews })[0].kind;
  const review = (o: Partial<ReviewRowMatch> = {}): ReviewRowMatch => ({
    id: 'r1', reason: 'split', dismissed_at: null, ta: String(T0), amt: '-1250', descr: 'Acme Foods', rid: 'a',
    st: 'posted', upd: String(T0), pat: String(T0), vat: null, ...o,
  });

  it.each([
    ['pending to posted', txn('a'), row('r1', 'a', pending)],
    ['pending to void', txn('a', { status: 'void', status_transitions: { posted_at: null, void_at: T0 } }), row('r1', 'a', pending)],
    ['a new amount', txn('a', { amount: -1400 }), row('r1', 'a')],
    ['a new description', txn('a', { description: 'ACME 12' }), row('r1', 'a')],
    ['a new date', txn('a', { transacted_at: T0 + 60 }), row('r1', 'a')],
    ['a re-key that stopped before the update', txn('a'), row('r1', 'a', { rid: 'fctxn_old' })],
    ['a restored row with no raw_data', txn('a'), row('r1', 'a', { rid: null, st: null, amt: null, ta: null, descr: null, upd: null, pat: null })],
  ])('updates the row: %s', (_, t, r) => {
    expect(kind(t, r)).toBe('update_existing');
  });

  it('skips the same copy, and sends a newer version so that the row keeps it', () => {
    expect(kind(txn('a'), row('r1', 'a'))).toBe('skip_existing');
    expect(kind(txn('a', { updated: T0 + 100 }), row('r1', 'a'))).toBe('update_existing');
    expect(kind(txn('a', { updated: undefined }), row('r1', 'a', { upd: null }))).toBe('skip_existing');
  });
  it('skips an older copy', () => {
    expect(kind(txn('a', { amount: -1400, updated: T0 - 1 }), row('r1', 'a'))).toBe('skip_existing');
  });
  it('sends an equal copy when the row has a review', () => {
    expect(kind(txn('a'), row('r1', 'a'), [review()])).toBe('update_existing');
    expect(kind(txn('a'), row('r1', 'a'), [review({ id: 'r2' })])).toBe('skip_existing');
  });
  it.each([
    ['waits for the owner', { reason: 'older_line' }],
    ['a person dismissed', { dismissed_at: '2026-03-05T00:00:00Z' }],
  ])('sends a review that %s only for a new copy', (_, o) => {
    const stored = row('r1', 'a', pending);
    expect(kind(txn('a'), stored, [review(o)])).toBe('skip_existing');
    expect(kind(txn('a', { amount: -1400 }), stored, [review(o)])).toBe('update_existing');
    expect(kind(txn('a', { updated: T0 + 100 }), stored, [review(o)])).toBe('update_existing');
  });
  it('sends a dismissed change again after a person excludes the line', () => {
    const dismissed = { dismissed_at: '2026-03-05T00:00:00Z' };
    const excluded = row('r1', 'a', { ...pending, excluded_reason: 'Personal' });
    expect(kind(txn('a'), excluded, [review(dismissed)])).toBe('update_existing');
    expect(kind(txn('a'), excluded, [review({ ...dismissed, reason: 'returned' })])).toBe('skip_existing');
  });
  it('sends a void transaction until its row is excluded', () => {
    const t = txn('a', { status: 'void', status_transitions: { posted_at: null, void_at: T0 } });
    const r = { st: 'void', pat: null, vat: String(T0) };
    expect(kind(t, row('r1', 'a', r))).toBe('update_existing');
    expect(kind(t, row('r1', 'a', { ...r, excluded_reason: 'Personal' }))).toBe('skip_existing');
  });
  it('leaves a transaction that a user deleted', () => {
    expect(plan([txn('a', { amount: -1400 })], [], [tomb('t1', 'a')])[0].kind).toBe('skip_tombstoned');
  });
});

describe('postedDate', () => {
  it('reads status_transitions, not a top-level field', () => {
    expect(postedDate(txn('a'))).toBe(new Date(T0 * 1000).toISOString());
    expect(postedDate(txn('a', { posted_at: T0, status_transitions: { posted_at: null } }))).toBeNull();
    expect(postedDate(txn('a', { status_transitions: null }))).toBeNull();
  });
});
