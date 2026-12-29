import { test, expect, type APIRequestContext } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { generateTestUser } from '../helpers/e2e-supabase';
import { getServiceRoleClient, readEnv } from '../helpers/e2e-service-role';

/**
 * The MCP web tools apply_week_template, batch_update_shifts and
 * get_time_punches through
 * `ai-execute-tool` over HTTP on local Supabase. See
 * docs/superpowers/specs/2026-12-06-mcp-web-only-tools-design.md.
 *
 * The tools have no UI, so this spec uses Playwright `request` and no page.
 * The service-role client stays in this Node process. It seeds the owner,
 * the restaurant, the employees, the template and the punches, and it reads
 * back the shifts. The tool calls go through the signed-in owner.
 */

function env(key: string): string {
  const value = readEnv(key);
  if (!value) throw new Error(`${key} is required for this spec.`);
  return value;
}

const SUPABASE_URL = () => env('SUPABASE_URL');
const ANON_KEY = () => env('VITE_SUPABASE_ANON_KEY');
const HOUR_MS = 3_600_000;

interface Seed {
  userId: string;
  restaurantId: string;
  client: SupabaseClient;
  accessToken: string;
}

/** Create a user, a restaurant and an owner membership. Sign the user in. */
async function seedOwner(prefix: string): Promise<Seed> {
  const admin = getServiceRoleClient();
  const user = generateTestUser(prefix);
  const { data: created, error: userError } = await admin.auth.admin.createUser({
    email: user.email,
    password: user.password,
    email_confirm: true,
    user_metadata: { full_name: user.fullName },
  });
  if (userError) throw userError;
  const { data: restaurant, error: restaurantError } = await admin
    .from('restaurants')
    .insert({ name: user.restaurantName })
    .select('id')
    .single();
  if (restaurantError) throw restaurantError;
  const { error: memberError } = await admin
    .from('user_restaurants')
    .insert({ user_id: created.user.id, restaurant_id: restaurant.id, role: 'owner' });
  if (memberError) throw memberError;

  const client = createClient(SUPABASE_URL(), ANON_KEY(), { auth: { persistSession: false, autoRefreshToken: false } });
  const { data: session, error: signInError } = await client.auth.signInWithPassword({ email: user.email, password: user.password });
  if (signInError) throw signInError;
  return { userId: created.user.id, restaurantId: restaurant.id, client, accessToken: session.session.access_token };
}

async function seedEmployee(restaurantId: string, name: string): Promise<string> {
  const { data, error } = await getServiceRoleClient()
    .from('employees')
    .insert({ restaurant_id: restaurantId, name, position: 'Server', status: 'active', is_active: true, compensation_type: 'hourly', hourly_rate: 1500 })
    .select('id')
    .single();
  if (error) throw new Error(`employees insert failed: ${error.message}`);
  return data.id;
}

/** A week template with one Wednesday entry, 10:00 to 14:00 local time. */
async function seedTemplate(restaurantId: string, employeeId: string): Promise<string> {
  const entry = {
    day_offset: 2, start_time: '10:00:00', end_time: '14:00:00', break_duration: 0,
    position: 'Server', employee_id: employeeId, employee_name: 'Template Server', notes: null,
  };
  const { data, error } = await getServiceRoleClient()
    .from('schedule_plan_templates')
    .insert({ restaurant_id: restaurantId, name: 'E2E week', shifts: [entry], shift_count: 1 })
    .select('id')
    .single();
  if (error) throw new Error(`schedule_plan_templates insert failed: ${error.message}`);
  return data.id;
}

/** The Monday (UTC date) of the week after next, and an instant in that week. */
function futureWeek() {
  const now = new Date();
  const monday = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  monday.setUTCDate(monday.getUTCDate() - ((now.getUTCDay() + 6) % 7) + 14);
  const at = (offsetDays: number, hour: number) => {
    const d = new Date(monday);
    d.setUTCDate(d.getUTCDate() + offsetDays);
    d.setUTCHours(hour, 0, 0, 0);
    return d.toISOString();
  };
  return { weekStart: at(0, 0).slice(0, 10), at };
}

async function shiftCount(restaurantId: string, employeeId: string): Promise<number> {
  const { count, error } = await getServiceRoleClient()
    .from('shifts')
    .select('id', { count: 'exact', head: true })
    .eq('restaurant_id', restaurantId)
    .eq('employee_id', employeeId);
  if (error) throw error;
  return count ?? 0;
}

function toolCaller(request: APIRequestContext, seed: Seed) {
  return async (toolName: string, args: Record<string, unknown>) => {
    const res = await request.post(`${SUPABASE_URL()}/functions/v1/ai-execute-tool`, {
      headers: { Authorization: `Bearer ${seed.accessToken}`, apikey: ANON_KEY() },
      data: { tool_name: toolName, restaurant_id: seed.restaurantId, arguments: args },
    });
    expect(res.status()).toBe(200);
    return res.json();
  };
}

async function cleanup(seed: Seed | undefined) {
  if (!seed) return;
  const admin = getServiceRoleClient();
  await admin.from('restaurants').delete().eq('id', seed.restaurantId);
  await admin.auth.admin.deleteUser(seed.userId);
}

test.describe('MCP web tools through ai-execute-tool', () => {
  test('apply_week_template: a confirm adds the shift, the same token is stale, and a second apply changes nothing', async ({ request }) => {
    let seed: Seed | undefined;
    try {
      seed = await seedOwner('mcp-week-apply');
      const employeeId = await seedEmployee(seed.restaurantId, 'Template Server');
      const templateId = await seedTemplate(seed.restaurantId, employeeId);
      const { weekStart } = futureWeek();
      const call = toolCaller(request, seed);
      const args = { template_id: templateId, week_start: weekStart, mode: 'merge' };

      const preview = await call('apply_week_template', { ...args, preview: true });
      expect(preview.ok).toBe(true);
      expect(preview.data.add).toHaveLength(1);
      expect(preview.data.counts).toEqual({ add: 1, change: 0, delete: 0, skip: 0 });
      const token = preview.data.preview_token as string;

      const confirm = await call('apply_week_template', { ...args, confirmed: true, preview_token: token });
      expect(confirm.ok).toBe(true);
      expect(confirm.data).toMatchObject({ changed: true, inserted_count: 1, deleted_count: 0 });
      expect(await shiftCount(seed.restaurantId, employeeId)).toBe(1);

      // The shifts of the week changed, so the same token is stale.
      const again = await call('apply_week_template', { ...args, confirmed: true, preview_token: token });
      expect(again.ok).toBe(false);
      expect(again.error.code).toBe('STALE_PREVIEW');
      expect(await shiftCount(seed.restaurantId, employeeId)).toBe(1);

      // A new preview: the new shift equals the entry, so the plan keeps it and has no operation.
      const second = await call('apply_week_template', { ...args, preview: true });
      expect(second.ok).toBe(true);
      expect(second.data.counts).toEqual({ add: 0, change: 0, delete: 0, skip: 0 });
      const unchanged = await call('apply_week_template', { ...args, confirmed: true, preview_token: second.data.preview_token });
      expect(unchanged.ok).toBe(true);
      expect(unchanged.data).toMatchObject({ changed: false });
      expect(await shiftCount(seed.restaurantId, employeeId)).toBe(1);
    } finally {
      await cleanup(seed);
    }
  });

  test('apply_week_template: a shift of more than one day that starts before the week is in the preview', async ({ request }) => {
    let seed: Seed | undefined;
    try {
      seed = await seedOwner('mcp-week-long');
      const employeeId = await seedEmployee(seed.restaurantId, 'Template Server');
      const templateId = await seedTemplate(seed.restaurantId, employeeId);
      const { weekStart, at } = futureWeek();
      // From the Sunday before the week, 12:00Z, to Wednesday 23:00Z. It
      // starts in the read range and overlaps the Wednesday entry in every
      // US time zone.
      const { error } = await seed.client.from('shifts').insert({
        restaurant_id: seed.restaurantId, employee_id: employeeId, start_time: at(-1, 12), end_time: at(2, 23),
        position: 'Server', status: 'scheduled', break_duration: 0, is_published: false, locked: false,
      });
      expect(error).toBeNull();
      const call = toolCaller(request, seed);
      const args = { template_id: templateId, week_start: weekStart, mode: 'merge' };

      const preview = await call('apply_week_template', { ...args, preview: true });
      expect(preview.ok).toBe(true);
      expect(preview.data.add).toEqual([]);
      expect(preview.data.skip).toEqual([expect.objectContaining({ reason: 'overlaps_existing_shift' })]);

      // Nothing changed after the preview, so the confirm is not stale.
      const confirm = await call('apply_week_template', { ...args, confirmed: true, preview_token: preview.data.preview_token });
      expect(confirm.ok).toBe(true);
      expect(confirm.data).toMatchObject({ changed: false });
      expect(await shiftCount(seed.restaurantId, employeeId)).toBe(1);
    } finally {
      await cleanup(seed);
    }
  });

  test('batch_update_shifts: a shift that changes after the preview stops the whole batch, and a new preview confirms', async ({ request }) => {
    let seed: Seed | undefined;
    try {
      seed = await seedOwner('mcp-batch');
      const employeeId = await seedEmployee(seed.restaurantId, 'Batch Server');
      const { at } = futureWeek();
      const { data: shifts, error } = await seed.client
        .from('shifts')
        .insert([1, 2].map((day) => ({
          restaurant_id: seed!.restaurantId, employee_id: employeeId, start_time: at(day, 15), end_time: at(day, 19),
          position: 'Server', status: 'scheduled', break_duration: 0, is_published: false, locked: false,
        })))
        .select('id, start_time')
        .order('start_time');
      if (error) throw new Error(`shifts insert failed: ${error.message}`);
      const ids = shifts.map((shift) => shift.id as string);
      const positions = async () => {
        const res = await getServiceRoleClient().from('shifts').select('position').in('id', ids).order('start_time');
        if (res.error) throw res.error;
        return res.data.map((shift) => shift.position);
      };
      const call = toolCaller(request, seed);
      const args = { changes: ids.map((id) => ({ shift_id: id, position: 'Bartender' })) };

      const preview = await call('batch_update_shifts', { ...args, preview: true });
      expect(preview.ok).toBe(true);
      expect(preview.data.count).toBe(2);

      // Another editor changes the second shift after the preview.
      const edit = await seed.client.from('shifts').update({ notes: 'Edited in the web app' }).eq('id', ids[1]);
      expect(edit.error).toBeNull();

      const stale = await call('batch_update_shifts', { ...args, confirmed: true, preview_token: preview.data.preview_token });
      expect(stale.ok).toBe(false);
      expect(stale.error.code).toBe('STALE_PREVIEW');
      expect(await positions()).toEqual(['Server', 'Server']);

      const second = await call('batch_update_shifts', { ...args, preview: true });
      expect(second.ok).toBe(true);
      const confirm = await call('batch_update_shifts', { ...args, confirmed: true, preview_token: second.data.preview_token });
      expect(confirm.ok).toBe(true);
      expect(confirm.data.updated).toBe(2);
      expect(await positions()).toEqual(['Bartender', 'Bartender']);
    } finally {
      await cleanup(seed);
    }
  });

  test('apply_week_template: a shift that starts before the read range bound is not seen and stays as it is', async ({ request }) => {
    let seed: Seed | undefined;
    try {
      seed = await seedOwner('mcp-week-bound');
      const employeeId = await seedEmployee(seed.restaurantId, 'Template Server');
      const templateId = await seedTemplate(seed.restaurantId, employeeId);
      const { weekStart, at } = futureWeek();
      // Design revision 4, section 7: the read range starts 2 days before
      // the week. This shift starts 3 days before the week, so the apply
      // does not see it and does not touch it.
      const longShift = { start_time: at(-3, 12), end_time: at(2, 23) };
      const { data: inserted, error } = await seed.client.from('shifts').insert({
        restaurant_id: seed.restaurantId, employee_id: employeeId, ...longShift,
        position: 'Server', status: 'scheduled', break_duration: 0, is_published: false, locked: false,
      }).select('id').single();
      expect(error).toBeNull();
      const call = toolCaller(request, seed);
      const args = { template_id: templateId, week_start: weekStart, mode: 'merge' };

      const preview = await call('apply_week_template', { ...args, preview: true });
      expect(preview.ok).toBe(true);
      expect(preview.data.counts).toEqual({ add: 1, change: 0, delete: 0, skip: 0 });

      const confirm = await call('apply_week_template', { ...args, confirmed: true, preview_token: preview.data.preview_token });
      expect(confirm.ok).toBe(true);
      expect(confirm.data).toMatchObject({ changed: true, inserted_count: 1, deleted_count: 0, changed_count: 0 });
      expect(await shiftCount(seed.restaurantId, employeeId)).toBe(2);
      const { data: after, error: readError } = await getServiceRoleClient()
        .from('shifts').select('start_time, end_time').eq('id', inserted?.id ?? '').single();
      expect(readError).toBeNull();
      expect(new Date(after?.start_time ?? '').toISOString()).toBe(longShift.start_time);
      expect(new Date(after?.end_time ?? '').toISOString()).toBe(longShift.end_time);
    } finally {
      await cleanup(seed);
    }
  });

  test('get_time_punches: a clock-out saved ahead of time keeps the shift open, and a break segment is not a completed shift', async ({ request }) => {
    let seed: Seed | undefined;
    try {
      seed = await seedOwner('mcp-open-punch');
      const employeeId = await seedEmployee(seed.restaurantId, 'Open Server');
      const now = Date.now();
      const iso = (offsetHours: number) => new Date(now + offsetHours * HOUR_MS).toISOString();
      const { data: punches, error } = await getServiceRoleClient()
        .from('time_punches')
        .insert([
          { restaurant_id: seed.restaurantId, employee_id: employeeId, punch_type: 'clock_in', punch_time: iso(-3) },
          { restaurant_id: seed.restaurantId, employee_id: employeeId, punch_type: 'break_start', punch_time: iso(-2) },
          { restaurant_id: seed.restaurantId, employee_id: employeeId, punch_type: 'break_end', punch_time: iso(-1.5) },
          { restaurant_id: seed.restaurantId, employee_id: employeeId, punch_type: 'clock_out', punch_time: iso(2) },
        ])
        .select('id, punch_type');
      if (error) throw new Error(`time_punches insert failed: ${error.message}`);
      const idOf = (type: string) => punches.find((p) => p.punch_type === type)?.id;

      const day = (offsetDays: number) => new Date(now + offsetDays * 24 * HOUR_MS).toISOString().slice(0, 10);
      const result = await toolCaller(request, seed)('get_time_punches', {
        period: 'custom', start_date: day(-1), end_date: day(1),
        employee_id: employeeId, include_open: true, include_punches: true,
      });
      expect(result.ok).toBe(true);

      // The future clock-out did not occur yet: the shift is open.
      expect(result.data.open_shifts).toEqual([
        expect.objectContaining({ employee_id: employeeId, clock_in_punch_id: idOf('clock_in'), on_break: false }),
      ]);
      expect(result.data.open_shifts[0].hours_so_far).toBeCloseTo(2.5, 1);
      // The segment before the break is in hours_so_far, not in the completed list.
      expect(result.data.shifts).toEqual([]);
      expect(result.data.total_shifts).toBe(0);
      // The raw punch list keeps the future clock-out.
      expect((result.data.punches as { punch_id: string }[]).map((p) => p.punch_id)).toContain(idOf('clock_out'));
    } finally {
      await cleanup(seed);
    }
  });
});
