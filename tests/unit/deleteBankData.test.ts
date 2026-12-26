import { describe, it, expect, vi } from 'vitest';
import { deleteBankData } from '../../supabase/functions/_shared/accounting/deleteBankData';

const batch = (deleted: number, remaining: number, kept = 0) => ({
  data: { deleted, remaining, kept_closed_month: kept }, error: null,
});

describe('deleteBankData', () => {
  it('repeats the batch until no line remains', async () => {
    const rpc = vi.fn().mockResolvedValueOnce(batch(500, 120)).mockResolvedValueOnce(batch(120, 0, 3));
    expect(await deleteBankData({ rpc }, 'bank-1')).toEqual({ deleted: 620, remaining: 0, keptClosedMonth: 3 });
    expect(rpc).toHaveBeenCalledWith('delete_connected_bank_data', { p_connected_bank_id: 'bank-1', p_limit: 500 });
  });

  it('stops when a batch deletes nothing', async () => {
    const rpc = vi.fn().mockResolvedValue(batch(0, 7));
    expect(await deleteBankData({ rpc }, 'bank-1')).toEqual({ deleted: 0, remaining: 7, keptClosedMonth: 0 });
    expect(rpc).toHaveBeenCalledTimes(1);
  });

  it('raises the database error', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: null, error: { message: 'no access' } });
    await expect(deleteBankData({ rpc }, 'bank-1')).rejects.toThrow('no access');
  });
});
