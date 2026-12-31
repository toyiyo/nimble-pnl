import { test, expect, type APIRequestContext } from '@playwright/test';
import { createClient } from '@supabase/supabase-js';
import { generateTestUser } from '../helpers/e2e-supabase';
import { getServiceRoleClient, readEnv } from '../helpers/e2e-service-role';

/**
 * The server gives sales only to a role that can see sales in the app. The spec
 * has no page: it sends HTTP requests with a real sign-in for each role to
 * `ai-execute-tool`, the function that makes the decision for the connector.
 * See docs/superpowers/specs/2026-12-31-connector-sales-access-design.md.
 */

const REVENUE = 7313;
const DAY = new Date(Date.now() - 2 * 86_400_000).toISOString().slice(0, 10);
const LONG_AGO = new Date(Date.now() - 12 * 86_400_000).toISOString().slice(0, 10);
const PERIOD = { period: 'custom', start_date: DAY, end_date: DAY };

type Answer = 'sales' | 'hidden' | 'refused';
type Row = { kpis: Answer; hourly: Answer; totals: Answer; foodCost?: number };

/** What each role gets. `hidden` is a result with `sales_hidden` and no sales value. */
const ALL: Row = { totals: 'sales', hourly: 'sales', kpis: 'sales' };
const HIDDEN: Row = { totals: 'refused', hourly: 'refused', kpis: 'hidden', foodCost: 8 };
/** No view:inventory: the table rules give no stock use. */
const HIDDEN_NO_STOCK: Row = { ...HIDDEN, foodCost: 0 };
const ROLES: Record<string, Row> = {
  owner: ALL,
  manager: ALL,
  operations_manager: ALL,
  chef: ALL,
  collaborator_accountant: ALL,
  // No financial tools for this role: get_kpis was refused before this rule too.
  collaborator_operations_manager: { ...ALL, kpis: 'refused' },
  collaborator_inventory: HIDDEN,
  collaborator_chef: HIDDEN,
  staff: HIDDEN_NO_STOCK,
  kiosk: HIDDEN_NO_STOCK,
  collaborator_tax_preparer: { totals: 'refused', hourly: 'refused', kpis: 'refused' },
};

/** Custom roles: the areas decide, not the name. */
const CUSTOM: Record<string, { areas: string[]; row: Row }> = {
  'custom with sales': { areas: ['recipes', 'scheduling', 'sales'], row: ALL },
  'custom with statements': { areas: ['recipes', 'scheduling', 'financial_statements'], row: ALL },
  'custom with no sales': { areas: ['recipes', 'scheduling', 'payroll'], row: HIDDEN_NO_STOCK },
};

/** Tools that a role with no sales can call or not: no answer can hold the sales. */
const OTHER_TOOLS = [
  'get_item_sales', 'get_scheduling_context', 'get_labor_costs', 'get_schedule_overview', 'get_inventory_status',
  'get_inventory_transactions', 'get_monthly_trends', 'get_break_even_progress', 'get_expense_health',
  'get_operating_costs', 'get_tip_summary', 'get_payroll_summary', 'list_journal_entries', 'get_ai_insights',
];

const admin = getServiceRoleClient();
const userIds: string[] = [];
const restaurantIds: string[] = [];

function env(key: string): string {
  const value = readEnv(key);
  if (!value) throw new Error(`${key} is required for this spec.`);
  return value;
}

function must<T>({ data, error }: { data: T | null; error: { message: string } | null }): T {
  if (error) throw new Error(error.message);
  return data as T;
}

async function seedRestaurant(revenue: number): Promise<string> {
  const { id } = must(await admin.from('restaurants')
    .insert({ name: generateTestUser('mcp-sales').restaurantName, timezone: 'America/Chicago' }).select('id').single());
  restaurantIds.push(id);
  const sale = (order: string, price: number) => ({
    restaurant_id: id, pos_system: 'toast', external_order_id: order, external_item_id: `${order}-1`, item_name: 'Burger',
    quantity: 1, unit_price: price, total_price: price, sale_date: DAY, sale_time: '12:00:00', item_type: 'sale',
  });
  must(await admin.from('unified_sales').insert([sale('s-1', revenue - 1000), sale('s-2', 1000)]));
  must(await admin.from('unified_sales').insert({ ...sale('s-3', 10), item_name: 'Tea', sale_date: LONG_AGO }));
  // Tea sells less than Burger and has the higher margin, so each order gives a different first row.
  must(await admin.from('recipes').insert([
    { restaurant_id: id, name: 'Burger', pos_item_name: 'Burger', estimated_cost: 2000 },
    { restaurant_id: id, name: 'Tea', pos_item_name: 'Tea', estimated_cost: 1 },
  ]));
  const product = must(await admin.from('products').insert({ restaurant_id: id, name: 'Beef', sku: 'beef-1' }).select('id').single());
  must(await admin.from('inventory_transactions').insert({
    restaurant_id: id, product_id: product.id, quantity: -2, unit_cost: 4, total_cost: -8, transaction_type: 'usage',
    reason: 'POS sale: Burger (Recipe: Burger) [Beef: 2 lb → 2 lb]', reference_id: `s-1_Burger_${DAY}`, created_at: `${DAY}T18:00:00Z`,
  }));
  return id;
}

/** A person with one membership for each restaurant. Gives the access token. */
async function seedMember(memberships: { restaurant_id: string; role: string; role_id?: string }[]): Promise<string> {
  const { email, password } = generateTestUser('mcp-sales');
  const { user } = must(await admin.auth.admin.createUser({ email, password, email_confirm: true }));
  userIds.push(user!.id);
  must(await admin.from('user_restaurants').insert(memberships.map((m) => ({ ...m, user_id: user!.id }))));
  const client = createClient(env('SUPABASE_URL'), env('VITE_SUPABASE_ANON_KEY'), { auth: { persistSession: false, autoRefreshToken: false } });
  return must(await client.auth.signInWithPassword({ email, password })).session!.access_token;
}

async function seedCustomRole(restaurantId: string, name: string, areas: string[]): Promise<string> {
  const { id } = must(await admin.from('roles')
    .insert({ restaurant_id: restaurantId, name, flavor: 'collaborator', builtin: false }).select('id').single());
  must(await admin.from('role_areas').insert(areas.map((area_key) => ({ role_id: id, area_key, level: 'view' }))));
  return id;
}

function caller(request: APIRequestContext, token: string, restaurantId: string) {
  return async (tool_name: string, args: Record<string, unknown> = PERIOD) => {
    const response = await request.post(`${env('SUPABASE_URL')}/functions/v1/ai-execute-tool`, {
      headers: { Authorization: `Bearer ${token}` },
      data: { tool_name, arguments: args, restaurant_id: restaurantId },
    });
    return { status: response.status(), text: await response.text() };
  };
}

type Call = ReturnType<typeof caller>;
type Reply = Awaited<ReturnType<Call>>;

/** The sales of the seed: 7313, and 6313 for its larger order. The characters on each side exclude a part of a UUID. */
const holdsSales = (text: string) => /(?<![0-9a-f-])[67],?313(?![0-9a-f-])/i.test(text);

function check(label: string, reply: Reply, expected: Answer) {
  if (expected === 'refused') {
    expect(reply.status, `${label}: ${reply.text}`).toBe(403);
    expect(reply.text).toContain('TOOL_PERMISSION_DENIED');
  } else {
    expect(reply.status, `${label}: ${reply.text}`).toBe(200);
    expect(JSON.parse(reply.text).ok, `${label}: ${reply.text}`).toBe(true);
  }
  expect(holdsSales(reply.text), `${label}: ${reply.text}`).toBe(expected === 'sales');
  expect(reply.text.includes('"sales_hidden":{'), `${label}: ${reply.text}`).toBe(expected === 'hidden');
}

async function checkRow(label: string, call: Call, row: Row) {
  check(`${label} get_sales_summary`, await call('get_sales_summary'), row.totals);
  check(`${label} get_daily_sales_totals`, await call('get_daily_sales_totals'), row.totals);
  check(`${label} get_hourly_sales`, await call('get_hourly_sales', { view: 'by_date', start_date: DAY, end_date: DAY }), row.hourly);
  const kpis = await call('get_kpis');
  check(`${label} get_kpis`, kpis, row.kpis);
  if (row.kpis === 'hidden') {
    const { data } = JSON.parse(kpis.text);
    // Each key, so that a new field with a sales value fails here.
    const allowed = ['period', 'start_date', 'end_date', 'costs', 'sales_hidden', 'labor_omitted', 'pay_hidden', 'inventory_value', 'bank_transaction_count'];
    expect(Object.keys(data).filter((key) => !allowed.includes(key))).toEqual([]);
    expect(Object.keys(data.costs).filter((key) => !['food_cost', 'labor_cost', 'prime_cost'].includes(key))).toEqual([]);
    expect(data.costs.food_cost, label).toBe(row.foodCost);
  }
}

test.afterAll(async () => {
  for (const id of restaurantIds) await admin.from('restaurants').delete().eq('id', id);
  for (const id of userIds) await admin.auth.admin.deleteUser(id);
});

test('each role gets sales only when it can see sales in the app', async ({ request }) => {
  test.setTimeout(240_000);
  const restaurantId = await seedRestaurant(REVENUE);
  const people: { label: string; token: string; row: Row }[] = [];
  for (const [role, row] of Object.entries(ROLES)) {
    people.push({ label: role, row, token: await seedMember([{ restaurant_id: restaurantId, role }]) });
  }
  for (const [label, { areas, row }] of Object.entries(CUSTOM)) {
    const role_id = await seedCustomRole(restaurantId, label, areas);
    people.push({ label, row, token: await seedMember([{ restaurant_id: restaurantId, role: 'collaborator_custom', role_id }]) });
  }

  for (const { label, token, row } of people) {
    await test.step(label, async () => {
      const call = caller(request, token, restaurantId);
      await checkRow(label, call, row);
      if (row.totals === 'sales') return;
      for (const tool of OTHER_TOOLS) {
        const reply = await call(tool);
        expect([200, 403], `${label} ${tool}: ${reply.text}`).toContain(reply.status);
        expect(holdsSales(reply.text), `${label} ${tool}: ${reply.text}`).toBe(false);
      }
    });
  }
});

test('the recipe tool leaves out the sales for a role with no sales access', async ({ request }) => {
  const restaurantId = await seedRestaurant(REVENUE);
  const recipe = async (role: string) => {
    const token = await seedMember([{ restaurant_id: restaurantId, role }]);
    const reply = await caller(request, token, restaurantId)('get_recipe_analytics', { sort_by: 'sales', days_back: 30 });
    expect(reply.status, reply.text).toBe(200);
    return JSON.parse(reply.text).data;
  };

  const chef = await recipe('chef');
  expect(chef.recipes.map((r: { name: string }) => r.name)).toEqual(['Burger', 'Tea']);
  expect(chef.recipes[0]).toMatchObject({ name: 'Burger', total_sales: REVENUE, total_quantity_sold: 2 });
  expect(chef.sales_hidden).toBeUndefined();

  const helper = await recipe('collaborator_chef');
  // The order is by margin. The price and the margin stay, because the Recipes page shows them to this role.
  expect(helper.recipes.map((r: { name: string }) => r.name)).toEqual(['Tea', 'Burger']);
  expect(helper.recipes[1]).toMatchObject({ estimated_cost: 2000, selling_price: REVENUE / 2 });
  for (const row of helper.recipes) {
    expect(row).not.toHaveProperty('total_sales');
    expect(row).not.toHaveProperty('total_quantity_sold');
  }
  expect(helper.sales_hidden.reason).toContain('hidden for your role');
});

test('a stock use row names the sale only for a role that can see sales', async ({ request }) => {
  const restaurantId = await seedRestaurant(REVENUE);
  const stock = async (role: string) => {
    const token = await seedMember([{ restaurant_id: restaurantId, role }]);
    const reply = await caller(request, token, restaurantId)('get_inventory_transactions', { days_back: 5, group_by: 'product' });
    expect(reply.status, reply.text).toBe(200);
    return reply.text;
  };
  expect(await stock('chef')).toContain(`s-1_Burger_${DAY}`);
  for (const role of ['collaborator_inventory', 'collaborator_chef']) {
    const text = await stock(role);
    expect(text, role).not.toMatch(/Burger|s-1/);
    expect(JSON.parse(text).data.transactions[0], role).toMatchObject({ quantity: -2, total_cost: -8, reference_id: null });
  }
});

test('the role in each restaurant decides, not the best role of the person', async ({ request }) => {
  const own = await seedRestaurant(REVENUE);
  const other = await seedRestaurant(REVENUE);
  const token = await seedMember([
    { restaurant_id: own, role: 'owner' },
    { restaurant_id: other, role: 'collaborator_inventory' },
  ]);
  await checkRow('owner here', caller(request, token, own), ALL);
  await checkRow('inventory helper there', caller(request, token, other), HIDDEN);

  // The same through the connector address, where the tool list names the tool.
  const rpc = async (restaurant_id: string) => {
    const response = await request.post(`${env('SUPABASE_URL')}/functions/v1/mcp`, {
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json, text/event-stream' },
      data: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_sales_summary', arguments: { restaurant_id, ...PERIOD } } },
    });
    return (await response.json()).result;
  };
  const allowed = await rpc(own);
  expect(allowed.isError).toBe(false);
  expect(holdsSales(allowed.content[0].text)).toBe(true);
  const refused = await rpc(other);
  expect(refused.isError).toBe(true);
  expect(refused.content[0].text).toContain('Your role cannot see sales.');
  expect(holdsSales(refused.content[0].text)).toBe(false);
});
