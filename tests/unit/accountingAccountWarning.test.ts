import { describe, it, expect, vi } from 'vitest';
import { accountWarning } from '../../supabase/functions/_shared/accounting/accountWarning';

const client = (data: unknown, error: { message: string } | null = null) => ({ rpc: vi.fn(async () => ({ data, error })) });
const account = { id: 'acc', account_name: 'Owner Draws' };

describe('accountWarning', () => {
  it('gives no warning for a normal account', async () => {
    expect(await accountWarning(client(false), 'rest', account, 'connector')).toBeNull();
  });
  it('warns the person before a connector change', async () => {
    const c = client(true);
    expect(await accountWarning(c, 'rest', account, 'connector')).toMatch(/WARNING.*Owner Draws.*Ask the user/s);
    expect(c.rpc).toHaveBeenCalledWith('account_needs_person', { p_restaurant_id: 'rest', p_account_id: 'acc' });
  });
  it('says that the connector cannot post there', async () => {
    expect(await accountWarning(client(true), 'rest', account, 'ai')).toMatch(/cannot use.*Banking page/s);
  });
  it('fails when the check fails, so that no preview hides a warning', async () => {
    await expect(accountWarning(client(null, { message: 'down' }), 'rest', account, 'connector')).rejects.toThrow('down');
  });
});
