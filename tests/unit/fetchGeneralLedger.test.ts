import { describe, expect, it, vi } from 'vitest';
import { fetchGeneralLedger, type LedgerRpcClient } from '../../supabase/functions/_shared/accounting/ledgerReports';

const params = { restaurantId: 'r1', start: '2026-04-01', end: '2026-04-30', accountId: 'a1' };

/** A ledger in memory. onPage runs before each page, so a test can add a row. */
function ledger(rows: string[], onPage?: (call: number) => void) {
  let call = 0;
  const rpc = vi.fn(async (_fn: string, args: Record<string, unknown>) => {
    onPage?.(++call);
    const offset = Number(args.p_offset);
    const page = [...rows].sort().slice(offset, offset + Number(args.p_limit));
    return { data: page.map((line_id) => ({ line_id, total_count: rows.length })), error: null };
  });
  return { rpc } as unknown as LedgerRpcClient & { rpc: typeof rpc };
}
const ids = (n: number) => Array.from({ length: n }, (_, i) => `l${String(i).padStart(5, '0')}`);

describe('fetchGeneralLedger', () => {
  it('reads all pages', async () => {
    const client = ledger(ids(2500));
    const rows = await fetchGeneralLedger(client, params);
    expect(rows).toHaveLength(2500);
    expect(client.rpc).toHaveBeenCalledTimes(3);
    expect(client.rpc).toHaveBeenLastCalledWith('get_general_ledger', {
      p_restaurant_id: 'r1', p_start: '2026-04-01', p_end: '2026-04-30', p_account_id: 'a1', p_limit: 1000, p_offset: 2000,
    });
  });

  it('starts again when an entry posts between two pages', async () => {
    const data = ids(1500);
    const client = ledger(data, (call) => { if (call === 2) data.push('a-new-first-row'); });
    const rows = await fetchGeneralLedger(client, params);
    expect(new Set(rows.map((r) => r.line_id)).size).toBe(1501);
    expect(rows).toHaveLength(1501);
  });

  it('stops with an error when the ledger does not stop changing', async () => {
    const data = ids(1500);
    const client = ledger(data, (call) => data.push(`x${call}`));
    await expect(fetchGeneralLedger(client, params)).rejects.toThrow(/changed/);
  });

  it('returns an empty list for an account with no lines', async () => {
    expect(await fetchGeneralLedger(ledger([]), params)).toEqual([]);
  });

  it('reports a database error', async () => {
    const client = { rpc: async () => ({ data: null, error: { message: 'no access' } }) } as unknown as LedgerRpcClient;
    await expect(fetchGeneralLedger(client, params)).rejects.toThrow(/no access/);
  });
});
