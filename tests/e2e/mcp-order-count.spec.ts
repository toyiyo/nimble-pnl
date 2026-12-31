import { test, expect, type APIRequestContext } from '@playwright/test';
import { createClient } from '@supabase/supabase-js';
import { generateTestUser } from '../helpers/e2e-supabase';
import { getServiceRoleClient, readEnv } from '../helpers/e2e-service-role';

/**
 * The connector counts orders, not order lines. The spec has no page: it sends
 * the same HTTP requests as Claude and ChatGPT to the `mcp` function on local
 * Supabase, and `mcp` calls `ai-execute-tool`. The service-role client stays in
 * this Node process. See docs/superpowers/specs/2026-12-31-use-claude-or-chatgpt-design.md.
 */

function env(key: string): string {
  const value = readEnv(key);
  if (!value) throw new Error(`${key} is required for this spec.`);
  return value;
}

async function seedOwner() {
  const admin = getServiceRoleClient();
  const user = generateTestUser('mcp-orders');
  const { data: created, error: userError } = await admin.auth.admin.createUser({
    email: user.email, password: user.password, email_confirm: true,
  });
  if (userError) throw userError;
  const { data: restaurant, error: restaurantError } = await admin
    .from('restaurants').insert({ name: user.restaurantName, timezone: 'America/Chicago' }).select('id').single();
  if (restaurantError) throw restaurantError;
  const { error: memberError } = await admin
    .from('user_restaurants').insert({ user_id: created.user.id, restaurant_id: restaurant.id, role: 'owner' });
  if (memberError) throw memberError;

  const client = createClient(env('SUPABASE_URL'), env('VITE_SUPABASE_ANON_KEY'), { auth: { persistSession: false, autoRefreshToken: false } });
  const { data: session, error } = await client.auth.signInWithPassword({ email: user.email, password: user.password });
  if (error) throw error;
  return { userId: created.user.id, restaurantId: restaurant.id as string, token: session.session.access_token };
}

type Seed = Awaited<ReturnType<typeof seedOwner>>;

function mcp(request: APIRequestContext, token: string) {
  let id = 0;
  return async (method: string, params: Record<string, unknown> = {}) => {
    const response = await request.post(`${env('SUPABASE_URL')}/functions/v1/mcp`, {
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json, text/event-stream' },
      data: { jsonrpc: '2.0', id: ++id, method, params },
    });
    expect(response.status()).toBe(200);
    const body = await response.json();
    expect(body.error).toBeUndefined();
    return body.result;
  };
}

test('the connector gives one order for an order with three items', async ({ request }) => {
  let seed: Seed | undefined;
  const admin = getServiceRoleClient();
  try {
    seed = await seedOwner();
    const { restaurantId } = seed;
    const line = (date: string, order: string, item: string, price: number) => ({
      restaurant_id: restaurantId, pos_system: 'toast', external_order_id: order, external_item_id: `${order}-${item}`,
      item_name: item, quantity: 1, unit_price: price, total_price: price, sale_date: date, item_type: 'sale',
    });
    const { error } = await admin.from('unified_sales').insert([
      line('2025-03-10', 'o-1', 'Burger', 10), line('2025-03-10', 'o-1', 'Fries', 4), line('2025-03-10', 'o-1', 'Soda', 2),
      // The previous period: two orders of one item.
      line('2025-03-09', 'o-2', 'Burger', 10), line('2025-03-09', 'o-3', 'Burger', 10),
    ]);
    if (error) throw error;

    const rpc = mcp(request, seed.token);
    const { tools } = await rpc('tools/list');
    const names = tools.map((tool: { name: string }) => tool.name);
    expect(names).toEqual(expect.arrayContaining(['list_restaurants', 'get_sales_summary', 'get_daily_sales_totals', 'get_kpis', 'create_shift', 'create_journal_entry']));

    const call = async (name: string, args: Record<string, unknown>) => {
      const result = await rpc('tools/call', { name, arguments: args });
      expect(result.isError, `${name}: ${result.content?.[0]?.text}`).toBe(false);
      return JSON.parse(result.content[0].text);
    };
    const period = { restaurant_id: restaurantId, period: 'custom', start_date: '2025-03-10', end_date: '2025-03-10' };
    const data = async (name: string) => {
      const body = await call(name, period);
      return body.data ?? body;
    };

    expect((await call('list_restaurants', {})).restaurants).toEqual([expect.objectContaining({ id: restaurantId, role: 'owner' })]);

    const summary = await data('get_sales_summary');
    expect(summary).toMatchObject({ order_count: 1, line_item_count: 3, total_sales: 16, average_order_value: 16 });
    expect(summary.comparison).toMatchObject({ previous_start_date: '2025-03-09', previous_total: 20, previous_order_count: 2, order_change_percent: -50 });

    const daily = await data('get_daily_sales_totals');
    expect(daily.daily_totals).toEqual([{ date: '2025-03-10', revenue: 16, orders: 1, line_items: 3 }]);
    expect(daily.summary).toMatchObject({ total_orders: 1, total_line_items: 3, total_revenue: 16 });

    const kpis = await data('get_kpis');
    expect(kpis.revenue).toMatchObject({ order_count: 1, line_item_count: 3, net_revenue: 16 });
  } finally {
    if (seed) {
      await admin.from('restaurants').delete().eq('id', seed.restaurantId);
      await admin.auth.admin.deleteUser(seed.userId);
    }
  }
});
