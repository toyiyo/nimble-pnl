/**
 * Request test of the `factory-gate-report` edge function.
 *
 * The test seeds rows through REST as the service role, makes two restaurants the
 * trial restaurants of punch_reminders, then reads the gates through the function.
 *
 * The function and this test read the same FACTORY_REPORT_SECRET. The CI job
 * makes a random value. Without it, the test is skipped on a local machine.
 */
import { test, expect, type APIRequestContext } from '@playwright/test';
import { generateTestUser } from '../helpers/e2e-supabase';
import { getServiceRoleClient, readEnv } from '../helpers/e2e-service-role';

const SECRET = process.env.FACTORY_REPORT_SECRET;

const HOUR = 3_600_000;
/** All seeded times are relative to now, because the gate reads up to now. */
const NOW = Math.floor(Date.now() / 1000) * 1000;
const hoursAgo = (hours: number, seconds = 0) => new Date(NOW - hours * HOUR + seconds * 1000).toISOString();

/** All the fields that a reply can hold. None of them holds person data or a restaurant id. */
const REPLY_KEYS = [
  'step',
  'ok',
  'problems',
  'mode_since',
  'window_start',
  'window_end',
  'records',
  'wrong',
  'not_known',
  'no_channel',
  'sent',
  'max_rows_in_run',
  'health_percent',
  'secrets_ok',
].sort();

/** Stop the test when a seed or a cleanup request fails. */
function must<T>(result: { data: T; error: { message: string } | null }, what: string): NonNullable<T> {
  if (result.error) throw new Error(`${what}: ${result.error.message}`);
  return result.data as NonNullable<T>;
}

const reportUrl = (params: Record<string, string>) =>
  `${readEnv('SUPABASE_URL')}/functions/v1/factory-gate-report?${new URLSearchParams(params)}`;

const bearer = (value: string) => ({ Authorization: `Bearer ${value}` });

test.describe('factory-gate-report endpoint', () => {
  test.describe.configure({ mode: 'serial' });
  test.skip(!SECRET && !process.env.CI, 'FACTORY_REPORT_SECRET is not set');

  const restaurantIds: string[] = [];
  const employeeNames: string[] = [];
  const personIds: string[] = [];
  /** `demo` has the mode on. `first` has the mode record. */
  let demo = '';
  let first = '';

  async function seedRestaurant(label: string): Promise<string> {
    const row = must(
      await getServiceRoleClient()
        .from('restaurants')
        .insert({ name: generateTestUser(`gate-report-${label}`).restaurantName })
        .select('id')
        .single(),
      'insert restaurant'
    );
    restaurantIds.push(row.id);
    return row.id;
  }

  /** One employee with one shift of eight hours that started 20 hours ago. */
  async function seedShift(restaurantId: string): Promise<{ shiftId: string; employeeId: string }> {
    const db = getServiceRoleClient();
    const name = generateTestUser(`gate-person-${employeeNames.length}`).fullName;
    employeeNames.push(name);
    const employee = must(
      await db
        .from('employees')
        .insert({ restaurant_id: restaurantId, name, position: 'Server' })
        .select('id')
        .single(),
      'insert employee'
    );
    const shift = must(
      await db
        .from('shifts')
        .insert({
          restaurant_id: restaurantId,
          employee_id: employee.id,
          start_time: hoursAgo(20),
          end_time: hoursAgo(12),
          position: 'Server',
        })
        .select('id')
        .single(),
      'insert shift'
    );
    personIds.push(employee.id, shift.id);
    return { shiftId: shift.id, employeeId: employee.id };
  }

  test.beforeAll(async () => {
    if (!SECRET) throw new Error('FACTORY_REPORT_SECRET is required in CI');
    const db = getServiceRoleClient();
    demo = await seedRestaurant('demo');
    first = await seedRestaurant('first');
    const [one, two, three] = [await seedShift(demo), await seedShift(demo), await seedShift(demo)];
    const recorded = await seedShift(first);

    const reminder = (
      restaurantId: string,
      who: { shiftId: string; employeeId: string },
      kind: 'clock_in_employee' | 'clock_in_manager' | 'clock_out_employee',
      outcome: 'sent' | 'no_channel' | 'recorded',
      claimedAt: string,
      mode: 'record' | 'on' = 'on'
    ) => ({
      restaurant_id: restaurantId,
      shift_id: who.shiftId,
      employee_id: who.employeeId,
      kind,
      mode,
      outcome,
      due_at: claimedAt,
      claimed_at: claimedAt,
    });

    must(
      await db.from('punch_reminders').insert([
        // Counted in the demo.
        reminder(demo, one, 'clock_in_employee', 'sent', hoursAgo(20, 10)),
        reminder(demo, one, 'clock_in_manager', 'sent', hoursAgo(20, 20)),
        reminder(demo, two, 'clock_in_employee', 'no_channel', hoursAgo(20, 30)),
        // Not counted: before the start of the step.
        reminder(demo, three, 'clock_in_employee', 'sent', hoursAgo(40)),
        // Counted in the record of the first restaurant only.
        reminder(first, recorded, 'clock_in_employee', 'recorded', hoursAgo(20, 10), 'record'),
      ]),
      'insert punch_reminders'
    );

    must(
      await db.from('feature_releases').insert([
        { feature_key: 'punch_reminders', restaurant_id: demo, mode: 'on', updated_at: hoursAgo(30, 0.25) },
        { feature_key: 'punch_reminders', restaurant_id: first, mode: 'record', updated_at: hoursAgo(31) },
      ]),
      'insert feature_releases'
    );
    for (const [role, id] of [['demo', demo], ['first', first]]) {
      const { error } = await db.rpc('set_feature_trial', { p_key: 'punch_reminders', p_role: role, p_restaurant_id: id });
      if (error) throw new Error(`set_feature_trial: ${error.message}`);
    }
  });

  test.afterAll(async () => {
    if (restaurantIds.length === 0) return;
    const db = getServiceRoleClient();
    // The delete of a restaurant also deletes its trial and its mode.
    // Delete the shifts first: their delete trigger must still find the restaurant.
    must(await db.from('shifts').delete().in('restaurant_id', restaurantIds), 'delete shifts');
    must(await db.from('restaurants').delete().in('id', restaurantIds), 'delete restaurants');
  });

  const demoParams = () => ({ feature: 'punch_reminders', step: 'demo' });

  test('gives 401 without the secret and with a wrong secret', async ({ request }) => {
    const none = await request.get(reportUrl(demoParams()));
    expect(none.status()).toBe(401);
    expect(await none.text()).toBe('');

    // Same length as the secret, so that only the value is wrong.
    const wrong = await request.get(reportUrl(demoParams()), {
      headers: bearer('x'.repeat(SECRET!.length)),
    });
    expect(wrong.status()).toBe(401);
    expect(await wrong.text()).toBe('');
  });

  test('gives 405 for POST', async ({ request }) => {
    const reply = await request.post(reportUrl(demoParams()), { headers: bearer(SECRET!) });
    expect(reply.status()).toBe(405);
    expect(reply.headers()['allow']).toBe('GET');
  });

  test('gives 400 for a bad parameter', async ({ request }) => {
    const cases: Array<[Record<string, string>, string]> = [
      [{ ...demoParams(), step: 'replay' }, 'invalid_step'],
      [{ ...demoParams(), health_percent: '101' }, 'invalid_health_percent'],
      [{ ...demoParams(), feature: 'x' }, 'invalid_feature'],
      [{ step: 'demo' }, 'invalid_feature'],
    ];
    for (const [params, error] of cases) {
      const reply = await request.get(reportUrl(params), { headers: bearer(SECRET!) });
      expect(reply.status(), error).toBe(400);
      expect(await reply.json()).toEqual({ error });
    }
  });

  /** A 200 reply holds these keys only, and no id or name of a person, shift or restaurant. */
  async function readReport(request: APIRequestContext, params: Record<string, string>) {
    const reply = await request.get(reportUrl(params), { headers: bearer(SECRET!) });
    expect(reply.status()).toBe(200);
    expect(reply.headers()['cache-control']).toBe('no-store');
    const text = await reply.text();
    for (const value of [...employeeNames, ...personIds, ...restaurantIds]) expect(text).not.toContain(value);
    const body = JSON.parse(text) as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(REPLY_KEYS);
    return body;
  }

  test('gives the gate of the demo, from the start of its mode', async ({ request }) => {
    const body = await readReport(request, demoParams());
    expect(body).toMatchObject({ step: 'demo', ok: false, records: 3, sent: 2, no_channel: 1 });
    expect(body.problems).toEqual(expect.arrayContaining(['sent is not 3', 'no_channel is not 0']));
    // Set with a fraction of a second, then up to the next whole second.
    expect(Date.parse(body.mode_since as string)).toBe(NOW - 30 * HOUR + 1000);
  });

  test('gives the record of the first restaurant only', async ({ request }) => {
    const body = await readReport(request, { feature: 'punch_reminders', step: 'record', health_percent: '99.5' });
    expect(body).toMatchObject({ step: 'record', ok: false, records: 1, sent: 0, health_percent: 99.5 });
    expect(body.problems).toEqual(expect.arrayContaining(['records is less than 5']));
    expect(body.problems).not.toContain('the step has less than 24 hours');
  });

  test('gives no start for a step whose mode is not on', async ({ request }) => {
    const body = await readReport(request, { feature: 'punch_reminders', step: 'first' });
    expect(body).toMatchObject({ ok: false, mode_since: null, records: null });
    expect(body.problems).toContain('the mode is not on');
  });

  // This feature is not on for all. Thus the first restaurant needs its proof.
  test('refuses a mode change whose gate does not pass, and writes nothing', async () => {
    const db = getServiceRoleClient();
    const feature = { p_key: 'auto_bank_transfers', p_restaurant_id: first };
    must(await db.rpc('set_feature_trial', { ...feature, p_role: 'first' }), 'set_feature_trial');
    must(await db.rpc('set_feature_mode', { ...feature, p_mode: 'record', p_reason: 'test' }), 'set record');
    const { error } = await db.rpc('set_feature_mode', {
      ...feature,
      p_mode: 'on',
      p_reason: 'test',
      p_evidence: { health_percent: 100, secrets_ok: true },
    });
    expect(error?.message).toContain('The gate does not pass. record: the step has less than 24 hours');
    const row = must(
      await db.from('feature_releases').select('mode').eq('feature_key', feature.p_key).eq('restaurant_id', first).single(),
      'read the mode'
    );
    expect(row.mode).toBe('record');
  });
});
