import { describe, expect, it, vi } from 'vitest';
import { checkCaller, POS_SYNC_CAPABILITIES } from '../../supabase/functions/_shared/callerAccess';

const KEY = 'service-key';
const call = (authHeader: string | null, granted: string[], over: Partial<Parameters<typeof checkCaller>[0]> = {}) => {
  const rpc = vi.fn(async (_name: string, args: { p_capability: string }) => ({ data: granted.includes(args.p_capability), error: null }));
  return { rpc, result: checkCaller({ authHeader, serviceRoleKey: KEY, restaurantId: 'r1', capabilities: ['edit:transactions'], userClient: () => ({ rpc }), ...over }) };
};

describe('checkCaller', () => {
  it('accepts a user with the capability, with the token of the user', async () => {
    const { rpc, result } = call('Bearer user', ['edit:transactions']);
    expect(await result).toEqual({ ok: true, isService: false });
    expect(rpc).toHaveBeenCalledWith('user_has_capability', { p_restaurant_id: 'r1', p_capability: 'edit:transactions' });
  });
  it('refuses a member with view rights only', async () => {
    expect(await call('Bearer user', ['view:transactions', 'view:financial_statements']).result).toMatchObject({ ok: false, status: 403 });
  });
  it('accepts one of more capabilities', async () => {
    expect(await call('Bearer user', ['view:pos_sales'], { capabilities: POS_SYNC_CAPABILITIES }).result).toMatchObject({ ok: true });
  });
  it('accepts the service role only with the exact key', async () => {
    expect(await call(`Bearer ${KEY}`, []).result).toEqual({ ok: true, isService: true });
    expect(await call(`Bearer x${KEY}`, []).result).toMatchObject({ ok: false });
    expect(await call('Bearer ', [], { serviceRoleKey: '' }).result).toMatchObject({ ok: false });
  });
  it('refuses a call with no token, no restaurant or an error of the check', async () => {
    expect(await call(null, []).result).toMatchObject({ ok: false, status: 401 });
    expect(await call('Bearer user', ['edit:transactions'], { restaurantId: undefined }).result).toMatchObject({ ok: false, status: 403 });
    const rpc = async () => ({ data: null, error: { message: 'bad token' } });
    expect(await call('Bearer user', [], { userClient: () => ({ rpc }) }).result).toMatchObject({ ok: false, status: 403 });
  });
});
