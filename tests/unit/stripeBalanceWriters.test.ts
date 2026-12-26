/**
 * Runs the real edge function handlers with fakes for Stripe and Supabase.
 * Stripe sends cents. Each writer must save dollars.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Handler = (req: Request) => Promise<Response>;
type Amounts = Record<string, number>;
interface Write { current_balance: number; available_balance: number | null; currency?: string }

const h = vi.hoisted(() => ({
  handler: undefined as unknown,
  account: {} as Record<string, unknown>,
  eventType: '',
  rpcCalls: [] as Array<{ name: string; args: Record<string, unknown> }>,
  updates: [] as Array<{ table: string; payload: Record<string, unknown> }>,
}));

// The two versions of each URL come from the edge functions.
const mocks = vi.hoisted(() => {
  const serve = () => ({ serve: (fn: unknown) => { h.handler = fn; } });

  const stripe = () => ({
    default: class FakeStripe {
      static createSubtleCryptoProvider() { return {}; }
      static createFetchHttpClient() { return {}; }
      financialConnections = {
        sessions: { retrieve: async () => ({ accounts: { data: [h.account] } }) },
        accounts: { retrieve: async () => h.account, refresh: async () => h.account },
      };
      customers = { retrieve: async () => ({ metadata: { restaurant_id: 'restaurant-1' } }) };
      webhooks = {
        constructEventAsync: async () => ({
          id: 'evt_1', type: h.eventType, data: { object: h.account },
        }),
      };
    },
  });

  // Every read finds this row, except the duplicate-event check.
  const row = {
    id: 'bank-1', restaurant_id: 'restaurant-1', role: 'owner',
    stripe_financial_account_id: 'fca_1', stripe_customer_id: 'cus_1',
    created_at: '2026-01-01T00:00:00Z', connected_at: '2026-01-01T00:00:00Z',
  };
  const query = (table: string) => {
    const data = table === 'stripe_events' ? null : row;
    const builder: Record<string, unknown> = {
      then: (ok: (v: unknown) => unknown) => Promise.resolve({ data, error: null }).then(ok),
      update: (payload: Record<string, unknown>) => {
        h.updates.push({ table, payload });
        return builder;
      },
    };
    for (const m of ['select', 'insert', 'eq', 'in', 'is', 'limit', 'order', 'single', 'maybeSingle']) {
      builder[m] = () => builder;
    }
    return builder;
  };
  const supabase = () => ({
    createClient: () => ({
      auth: { getUser: async () => ({ data: { user: { id: 'user-1' } }, error: null }) },
      functions: { invoke: async () => ({ data: null, error: null }) },
      from: query,
      rpc: (name: string, args: Record<string, unknown>) => {
        h.rpcCalls.push({ name, args });
        return query(name);
      },
    }),
  });
  return { serve, stripe, supabase };
});

vi.mock('https://deno.land/std@0.168.0/http/server.ts', mocks.serve);
vi.mock('https://deno.land/std@0.208.0/http/server.ts', mocks.serve);
vi.mock('https://esm.sh/stripe@14.21.0?target=deno', mocks.stripe);
vi.mock('https://esm.sh/stripe@18.5.0', mocks.stripe);
vi.mock('https://esm.sh/@supabase/supabase-js@2', mocks.supabase);
vi.mock('https://esm.sh/@supabase/supabase-js@2.57.4', mocks.supabase);
vi.mock('../../supabase/functions/_shared/callerAccess.ts', () => ({
  checkCaller: async () => ({ ok: true, allowed: true }),
}));

const FUNCTIONS_DIR = resolve(__dirname, '../../supabase/functions');

const load: Record<string, () => Promise<unknown>> = {
  'stripe-verify-connection-session': () =>
    import('../../supabase/functions/stripe-verify-connection-session/index.ts'),
  'stripe-refresh-balance': () =>
    import('../../supabase/functions/stripe-refresh-balance/index.ts'),
  'stripe-financial-connections-webhook': () =>
    import('../../supabase/functions/stripe-financial-connections-webhook/index.ts'),
};

async function run(fn: string, current: Amounts | null, available: Amounts | null, eventType = '') {
  // The verify function reads `cash.available`. The others read `available`.
  // The path that a function does not read holds a wrong amount.
  const wrong = { usd: 7777, cad: 7777 };
  const readsCash = fn === 'stripe-verify-connection-session';
  h.eventType = eventType;
  h.account = {
    id: 'fca_1', display_name: 'Test Checking', institution_name: 'Test Bank',
    category: 'cash', subcategory: 'checking', last4: '0000',
    account_holder: { type: 'customer', customer: 'cus_1' },
    balance: {
      as_of: 1767225600,
      current,
      available: readsCash ? wrong : available,
      cash: { available: readsCash ? available : wrong },
    },
  };
  vi.resetModules();
  await load[fn]();
  const res = await (h.handler as Handler)(new Request('http://localhost/', {
    method: 'POST',
    headers: { Authorization: 'Bearer test', 'stripe-signature': 'test' },
    body: JSON.stringify({ sessionId: 'fcsess_1', restaurantId: 'restaurant-1', bankId: 'bank-1' }),
  }));
  expect(res.status, await res.clone().text()).toBe(200);
}

function rpcWrite(): Write {
  const calls = h.rpcCalls.filter((c) => c.name === 'upsert_stripe_bank_balance');
  expect(calls).toHaveLength(1);
  const { p_current_balance, p_available_balance, p_currency } = calls[0].args;
  return {
    current_balance: p_current_balance as number,
    available_balance: p_available_balance as number | null,
    currency: p_currency as string,
  };
}

function tableWrite(): Write {
  const writes = h.updates.filter((u) => u.table === 'bank_account_balances');
  expect(writes).toHaveLength(1);
  return writes[0].payload as unknown as Write;
}

const WRITERS = [
  { fn: 'stripe-verify-connection-session', event: '', written: rpcWrite },
  { fn: 'stripe-refresh-balance', event: '', written: rpcWrite },
  { fn: 'stripe-financial-connections-webhook', event: 'financial_connections.account.created', written: rpcWrite },
  { fn: 'stripe-financial-connections-webhook', event: 'financial_connections.account.refreshed_balance', written: tableWrite },
];

beforeEach(() => {
  h.rpcCalls.length = 0;
  h.updates.length = 0;
  vi.stubGlobal('Deno', { env: { get: () => 'test' } });
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}')));
  vi.spyOn(console, 'log').mockImplementation(() => {});
  return () => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  };
});

describe.each(WRITERS)('$fn $event', ({ fn, event, written }) => {
  it.each([
    ['cents', { usd: 123456 }, { usd: 100050 }, 1234.56, 1000.5],
    ['a real 0', { usd: 0 }, { usd: 0 }, 0, 0],
    ['a negative balance', { usd: -2599 }, { usd: -2599 }, -25.99, -25.99],
    ['a missing current balance', null, { usd: 500 }, 0, 5],
    ['a missing available balance', { usd: 500 }, null, 5, null],
  ])('saves dollars for %s', async (_name, current, available, dollars, availableDollars) => {
    await run(fn, current, available, event);
    expect(written()).toMatchObject({
      current_balance: dollars,
      available_balance: availableDollars,
    });
  });
});

describe('currency', () => {
  it('verify saves the two amounts and the label from one currency', async () => {
    await run('stripe-verify-connection-session', { cad: 500 }, { usd: 400, cad: 300 });
    expect(rpcWrite()).toEqual({ current_balance: 5, available_balance: 3, currency: 'CAD' });
  });

  it('verify does not save an available amount from a different currency', async () => {
    await run('stripe-verify-connection-session', { cad: 500 }, { usd: 400 });
    expect(rpcWrite()).toEqual({ current_balance: 5, available_balance: null, currency: 'CAD' });
  });

  it('refresh does not save a non-usd amount as USD', async () => {
    await run('stripe-refresh-balance', { cad: 500 }, { cad: 400 });
    expect(rpcWrite()).toEqual({ current_balance: 0, available_balance: null, currency: 'USD' });
  });
});

it('has one WRITERS case for each upsert_stripe_bank_balance call', () => {
  const calls = readdirSync(FUNCTIONS_DIR, { recursive: true, encoding: 'utf-8' })
    .filter((f) => f.endsWith('.ts'))
    .flatMap((f) => {
      const source = readFileSync(join(FUNCTIONS_DIR, f), 'utf-8');
      return (source.match(/upsert_stripe_bank_balance/g) ?? []).map(() => f);
    });
  const cases = WRITERS.filter((w) => w.written === rpcWrite).map((w) => `${w.fn}/index.ts`);
  const byName = (a: string, b: string) => a.localeCompare(b);
  // If this fails, add a WRITERS case for the new call.
  expect(calls.sort(byName)).toEqual(cases.sort(byName));
});
