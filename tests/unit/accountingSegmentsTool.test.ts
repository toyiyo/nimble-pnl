import { describe, it, expect, vi } from 'vitest';
import {
  addTransactionSegments, buildSegmentIncomeStatement,
} from '../../supabase/functions/_shared/accounting/segments';
import { getTools } from '../../supabase/functions/_shared/tools-registry';

const report = [
  { line_order: 1, section: 'sales', line_type: 'account', line_key: '4901', account_code: '4901', account_name: 'Test Sales', column_order: 1, column_type: 'segment', segment_id: 's1', segment_name: 'Noodle Example', amount: '600.00', direct_amount: '600.00', shared_amount: '0' },
  { line_order: 1, section: 'sales', line_type: 'account', line_key: '4901', account_code: '4901', account_name: 'Test Sales', column_order: 3, column_type: 'total', segment_id: null, segment_name: 'Total', amount: '900.00', direct_amount: '900.00', shared_amount: '0' },
  { line_order: 9, section: 'shares', line_type: 'share', line_key: 'share:2026-03', account_code: null, account_name: null, column_order: 1, column_type: 'segment', segment_id: 's1', segment_name: 'Noodle Example', amount: '0.6667', direct_amount: '600.00', shared_amount: '0' },
  { line_order: 10, section: 'shares', line_type: 'share', line_key: 'share:2026-05', account_code: null, account_name: null, column_order: 2, column_type: 'shared', segment_id: null, segment_name: 'Shared', amount: '1', direct_amount: '0', shared_amount: '0' },
];

function client(data: unknown, error: { message: string } | null = null) {
  return { rpc: vi.fn().mockResolvedValue({ data, error }) };
}

describe('buildSegmentIncomeStatement', () => {
  it('returns the lines by brand, the shares and the months that are not divided', async () => {
    const supabase = client(report);
    const result = await buildSegmentIncomeStatement(supabase, 'r1', '2026-03-01', '2026-05-31');
    expect(supabase.rpc).toHaveBeenCalledWith('get_income_statement_by_segment_json', {
      p_restaurant_id: 'r1', p_start: '2026-03-01', p_end: '2026-05-31',
    });
    expect(result.lines).toEqual([
      { section: 'sales', line: 'Test Sales', account_code: '4901', is_total: false, amounts: { 'Noodle Example': 600, Total: 900 } },
    ]);
    expect(result.share_of_net_sales).toEqual({ '2026-03': { 'Noodle Example': 0.6667 }, '2026-05': { Shared: 1 } });
    expect(result.months_not_divided).toEqual(['2026-05']);
  });

  it('raises the error of the database', async () => {
    await expect(buildSegmentIncomeStatement(client(null, { message: 'no access' }), 'r1', '2026-03-01', '2026-03-31'))
      .rejects.toThrow('get_income_statement_by_segment_json failed: no access');
  });
});

describe('addTransactionSegments', () => {
  const transactions = [{ id: 't1', amount: -50 }, { id: 't2', amount: -5 }];

  it('adds the brand of each account to the transactions', async () => {
    const supabase = client([
      { transaction_id: 't1', account_id: 'a2', account_name: 'Test Supplies', segment_id: 's1', segment_name: 'Noodle Example', amount: '50.00', is_user_choice: true },
    ]);
    const result = await addTransactionSegments(supabase, 'r1', transactions);
    expect(supabase.rpc).toHaveBeenCalledWith('get_transaction_segments', { p_restaurant_id: 'r1', p_transaction_ids: ['t1', 't2'] });
    expect(result[0].brands).toEqual([{ category: 'Test Supplies', brand: 'Noodle Example', amount: 50 }]);
    expect(result[1].brands).toEqual([]);
  });

  it('makes no request for an empty list', async () => {
    const supabase = client([]);
    expect(await addTransactionSegments(supabase, 'r1', [])).toEqual([]);
    expect(supabase.rpc).not.toHaveBeenCalled();
  });
});

describe('the tool definition', () => {
  it('get_financial_statement has the by_brand argument', () => {
    const tool = getTools('r1', 'owner').find((t: { name: string }) => t.name === 'get_financial_statement');
    expect(tool?.parameters.properties.by_brand?.type).toBe('boolean');
  });
});
