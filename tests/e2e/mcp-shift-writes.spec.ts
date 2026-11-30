import { test, expect } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { generateTestUser } from '../helpers/e2e-supabase';
import { getServiceRoleClient, readEnv } from '../helpers/e2e-service-role';

/**
 * The MCP shift write tools through `ai-execute-tool` over HTTP on local
 * Supabase. See docs/superpowers/specs/2026-11-28-mcp-shift-writes-design.md,
 * section 10.
 *
 * The tools have no UI, so this spec uses Playwright `request` and no page.
 * The service-role client stays in this Node process. It seeds the owner,
 * the restaurant, and the employees, and it reads back `schedule_change_logs`.
 * The shift writes and the publish go through the signed-in owner, as in the UI.
 */

function env(key: string): string {
  const value = readEnv(key);
  if (!value) throw new Error(`${key} is required for this spec.`);
  return value;
}

const SUPABASE_URL = () => env('SUPABASE_URL');
const ANON_KEY = () => env('VITE_SUPABASE_ANON_KEY');

function userClient(): SupabaseClient {
  return createClient(SUPABASE_URL(), ANON_KEY(), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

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

  const client = userClient();
  const { data: session, error: signInError } = await client.auth.signInWithPassword({
    email: user.email,
    password: user.password,
  });
  if (signInError) throw signInError;

  return {
    userId: created.user.id,
    restaurantId: restaurant.id,
    client,
    accessToken: session.session.access_token,
  };
}

async function seedEmployee(restaurantId: string, name: string): Promise<string> {
  const { data, error } = await getServiceRoleClient()
    .from('employees')
    .insert({
      restaurant_id: restaurantId,
      name,
      position: 'Server',
      status: 'active',
      is_active: true,
      compensation_type: 'hourly',
      hourly_rate: 1500,
    })
    .select('id')
    .single();
  if (error) throw new Error(`employees insert failed: ${error.message}`);
  return data.id;
}

/** The Monday (UTC date) of the week after next, and the dates of that week. */
function futureWeek() {
  const now = new Date();
  const day = now.getUTCDay(); // 0 = Sunday
  const monday = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  monday.setUTCDate(monday.getUTCDate() - ((day + 6) % 7) + 14);
  const at = (offsetDays: number, hour: number) => {
    const d = new Date(monday);
    d.setUTCDate(d.getUTCDate() + offsetDays);
    d.setUTCHours(hour, 0, 0, 0);
    return d.toISOString();
  };
  const date = (offsetDays: number) => at(offsetDays, 0).slice(0, 10);
  // Wednesday 17:00Z to 23:00Z is a Wednesday in every US time zone.
  return { weekStart: date(0), weekEnd: date(6), start: at(2, 17), end: at(2, 23) };
}

async function seedShift(seed: Seed, employeeId: string, start: string, end: string): Promise<string> {
  const { data, error } = await seed.client
    .from('shifts')
    .insert({
      restaurant_id: seed.restaurantId,
      employee_id: employeeId,
      start_time: start,
      end_time: end,
      position: 'Server',
      status: 'scheduled',
      break_duration: 0,
      is_published: false,
      locked: false,
    })
    .select('id')
    .single();
  if (error) throw new Error(`shifts insert failed: ${error.message}`);
  return data.id;
}

async function changeLogs(restaurantId: string, shiftId: string) {
  const { data, error } = await getServiceRoleClient()
    .from('schedule_change_logs')
    .select('id, change_type, before_data, after_data, notified_at')
    .eq('restaurant_id', restaurantId)
    .eq('shift_id', shiftId);
  if (error) throw error;
  return data ?? [];
}

async function cleanup(seed: Seed | undefined) {
  if (!seed) return;
  const admin = getServiceRoleClient();
  await admin.from('restaurants').delete().eq('id', seed.restaurantId);
  await admin.auth.admin.deleteUser(seed.userId);
}

test.describe('MCP shift write tools through ai-execute-tool', () => {
  test('a confirm after a UI edit of the shift gives STALE_PREVIEW and writes nothing', async ({ request }) => {
    let seed: Seed | undefined;
    try {
      seed = await seedOwner('mcp-stale');
      const employeeId = await seedEmployee(seed.restaurantId, 'Stale Server');
      const { start, end } = futureWeek();
      const shiftId = await seedShift(seed, employeeId, start, end);

      const callTool = (args: Record<string, unknown>) =>
        request.post(`${SUPABASE_URL()}/functions/v1/ai-execute-tool`, {
          headers: { Authorization: `Bearer ${seed!.accessToken}`, apikey: ANON_KEY() },
          data: { tool_name: 'update_shift', restaurant_id: seed!.restaurantId, arguments: args },
        });

      const change = { shift_id: shiftId, notes: 'MCP note', notify: false };
      const previewRes = await callTool({ ...change, preview: true });
      expect(previewRes.status()).toBe(200);
      const preview = await previewRes.json();
      expect(preview.ok).toBe(true);
      const token = preview.data.preview_token as string;
      expect(token).toBeTruthy();

      // A UI-style direct UPDATE as the owner. The trigger changes updated_at.
      const { error: uiError } = await seed.client
        .from('shifts')
        .update({ notes: 'UI note' })
        .eq('id', shiftId);
      expect(uiError).toBeNull();
      const logsBefore = await changeLogs(seed.restaurantId, shiftId);

      const confirmRes = await callTool({ ...change, confirmed: true, preview_token: token });
      expect(confirmRes.status()).toBe(200);
      const confirm = await confirmRes.json();
      expect(confirm.ok).toBe(false);
      expect(confirm.error.code).toBe('STALE_PREVIEW');

      const { data: shift } = await getServiceRoleClient()
        .from('shifts')
        .select('notes')
        .eq('id', shiftId)
        .single();
      expect(shift?.notes).toBe('UI note');
      expect(await changeLogs(seed.restaurantId, shiftId)).toHaveLength(logsBefore.length);
    } finally {
      await cleanup(seed);
    }
  });

  test('a confirmed reassign of a published shift writes one updated change log row', async ({ request }) => {
    let seed: Seed | undefined;
    try {
      seed = await seedOwner('mcp-reassign');
      const fromId = await seedEmployee(seed.restaurantId, 'From Server');
      const toId = await seedEmployee(seed.restaurantId, 'To Server');
      const { weekStart, weekEnd, start, end } = futureWeek();
      const shiftId = await seedShift(seed, fromId, start, end);

      const { error: publishError } = await seed.client.rpc('publish_schedule', {
        p_restaurant_id: seed.restaurantId,
        p_week_start: weekStart,
        p_week_end: weekEnd,
        p_notes: null,
      });
      expect(publishError).toBeNull();
      // The publish flip logs one `published` row (the notification ledger,
      // PR 888), and no `updated` row.
      const published = await changeLogs(seed.restaurantId, shiftId);
      expect(published.map((l) => l.change_type)).toEqual(['published']);

      const callTool = (args: Record<string, unknown>) =>
        request.post(`${SUPABASE_URL()}/functions/v1/ai-execute-tool`, {
          headers: { Authorization: `Bearer ${seed!.accessToken}`, apikey: ANON_KEY() },
          data: { tool_name: 'update_shift', restaurant_id: seed!.restaurantId, arguments: args },
        });

      const change = { shift_id: shiftId, employee_id: toId, notify: true };
      const previewRes = await callTool({ ...change, preview: true });
      expect(previewRes.status()).toBe(200);
      const preview = await previewRes.json();
      expect(preview.ok).toBe(true);
      expect(preview.data.published).toBe(true);
      const willNotify = (preview.data.notifications.will_notify as { id: string }[]).map((r) => r.id).sort();
      expect(willNotify).toEqual([fromId, toId].sort());

      const confirmRes = await callTool({ ...change, confirmed: true, preview_token: preview.data.preview_token });
      expect(confirmRes.status()).toBe(200);
      const confirm = await confirmRes.json();
      expect(confirm.ok).toBe(true);
      expect(confirm.data).toMatchObject({ action: 'update_shift', changed: true, shift_id: shiftId });
      const notified = (confirm.data.notification.notified as { id: string }[]).map((r) => r.id).sort();
      expect(notified).toEqual([fromId, toId].sort());

      const logs = await changeLogs(seed.restaurantId, shiftId);
      const updated = logs.filter((l) => l.change_type === 'updated');
      expect(updated).toHaveLength(1);
      expect((updated[0].before_data as { employee_id: string }).employee_id).toBe(fromId);
      expect((updated[0].after_data as { employee_id: string }).employee_id).toBe(toId);

      // notify-shift-changed keeps notified_at only when a send reaches somebody.
      // Local Supabase has no email key and no push subscription. The ledger
      // notifier then records both employees as `skipped` (no channel), which
      // answers 200 with nothing sent: `none_needed`.
      const status = confirm.data.notification.status as string;
      expect(['sent', 'partial', 'failed', 'none_needed']).toContain(status);
      if (status === 'sent' || status === 'partial') {
        expect(updated[0].notified_at).not.toBeNull();
      } else {
        expect(updated[0].notified_at).toBeNull();
      }
    } finally {
      await cleanup(seed);
    }
  });
});
