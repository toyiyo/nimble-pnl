/**
 * Request test of the `factory-gate-report` edge function.
 *
 * The test seeds rows through REST as the service role, then reads the counts
 * through the function. It uses the `demo` and `first` steps with a seeded
 * restaurant id, so that other rows do not change the counts.
 *
 * The function and this test read the same FACTORY_REPORT_SECRET. The CI job
 * makes a random value. Without it, the test is skipped on a local machine.
 */
import { test, expect, type APIRequestContext } from '@playwright/test';
import { generateTestUser } from '../helpers/e2e-supabase';
import { getServiceRoleClient, readEnv } from '../helpers/e2e-service-role';

const SECRET = process.env.FACTORY_REPORT_SECRET;

const WINDOW = { window_start: '2026-01-10T00:00:00Z', window_end: '2026-01-11T00:00:00Z' };

/** All the fields that a reply can hold. None of them holds person data. */
const REPLY_KEYS = [
  'mode',
  'restaurant_id',
  'window_start',
  'window_end',
  'records',
  'wrong',
  'not_known',
  'no_channel',
  'sent',
  'max_rows_in_run',
  'mode_since',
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
  /** `target` holds the counted rows. `other` has a release row with another mode. */
  let target = '';
  let other = '';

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

  /** One employee with one shift of eight hours from 12:00 UTC. */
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
          start_time: '2026-01-10T12:00:00Z',
          end_time: '2026-01-10T20:00:00Z',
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
    target = await seedRestaurant('target');
    other = await seedRestaurant('other');
    const first = await seedShift(target);
    const second = await seedShift(target);
    const third = await seedShift(target);
    const foreign = await seedShift(other);

    const reminder = (
      restaurantId: string,
      who: { shiftId: string; employeeId: string },
      kind: 'clock_in_employee' | 'clock_in_manager' | 'clock_out_employee',
      outcome: 'sent' | 'no_channel',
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
        // Counted. The first three are in the same run of five minutes.
        reminder(target, first, 'clock_in_employee', 'sent', '2026-01-10T12:00:10Z'),
        reminder(target, first, 'clock_in_manager', 'sent', '2026-01-10T12:01:00Z'),
        reminder(target, second, 'clock_in_employee', 'no_channel', '2026-01-10T12:02:00Z'),
        // No punch shows that a clock-out reminder is correct: not known.
        reminder(target, third, 'clock_out_employee', 'sent', '2026-01-10T20:00:00Z'),
        // Not counted: other mode, outside the window, other restaurant.
        reminder(target, second, 'clock_in_manager', 'sent', '2026-01-10T12:02:30Z', 'record'),
        reminder(target, third, 'clock_in_employee', 'sent', '2026-01-12T12:00:00Z'),
        reminder(other, foreign, 'clock_in_employee', 'sent', '2026-01-10T12:00:00Z'),
      ]),
      'insert punch_reminders'
    );

    // An offline clock-in that arrived after the second employee got the
    // reminder. It makes that reminder wrong.
    must(
      await db.from('time_punches').insert({
        restaurant_id: target,
        employee_id: second.employeeId,
        punch_type: 'clock_in',
        punch_time: '2026-01-10T11:58:00Z',
        created_at: '2026-01-10T12:30:00Z',
        notes: 'Queued offline (kiosk)',
      }),
      'insert time_punches'
    );

    must(
      await db.from('feature_releases').insert([
        {
          feature_key: 'punch_reminders',
          restaurant_id: target,
          mode: 'on',
          updated_at: '2026-01-05T10:00:00.250Z',
        },
        {
          feature_key: 'punch_reminders',
          restaurant_id: other,
          mode: 'record',
          updated_at: '2026-01-05T10:00:00Z',
        },
      ]),
      'insert feature_releases'
    );
  });

  test.afterAll(async () => {
    if (restaurantIds.length === 0) return;
    const db = getServiceRoleClient();
    // Delete the shifts first: their delete trigger must still find the restaurant.
    must(await db.from('shifts').delete().in('restaurant_id', restaurantIds), 'delete shifts');
    must(await db.from('restaurants').delete().in('id', restaurantIds), 'delete restaurants');
  });

  const demoParams = () => ({ step: 'demo', restaurant_id: target, ...WINDOW });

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
      [{ ...demoParams(), step: 'all' }, 'invalid_restaurant_id'],
      [{ ...demoParams(), window_end: WINDOW.window_start }, 'invalid_window_end'],
      [{ step: 'demo', ...WINDOW }, 'invalid_restaurant_id'],
    ];
    for (const [params, error] of cases) {
      const reply = await request.get(reportUrl(params), { headers: bearer(SECRET!) });
      expect(reply.status(), error).toBe(400);
      expect(await reply.json()).toEqual({ error });
    }
  });

  /** A 200 reply holds these keys only, and no id or name of a person or shift. */
  async function readReport(request: APIRequestContext, params: Record<string, string>) {
    const reply = await request.get(reportUrl(params), { headers: bearer(SECRET!) });
    expect(reply.status()).toBe(200);
    expect(reply.headers()['cache-control']).toBe('no-store');
    const text = await reply.text();
    for (const value of [...employeeNames, ...personIds]) expect(text).not.toContain(value);
    const body = JSON.parse(text) as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(REPLY_KEYS);
    return body;
  }

  for (const step of ['demo', 'first']) {
    test(`gives the counts and mode_since for step ${step}`, async ({ request }) => {
      const body = await readReport(request, { ...demoParams(), step });
      expect(body).toEqual({
        mode: 'on',
        restaurant_id: target,
        ...WINDOW,
        records: 4,
        wrong: 1,
        not_known: 1,
        no_channel: 1,
        sent: 3,
        max_rows_in_run: 3,
        // Set from 10:00:00.250, then up to the next whole second.
        mode_since: '2026-01-05T10:00:01Z',
        // The value depends on the environment of the function.
        secrets_ok: expect.any(Boolean),
      });
    });
  }

  test('gives a record of one restaurant, and does not mix the restaurants', async ({ request }) => {
    const record = { step: 'record', ...WINDOW };
    // `other` is in the mode record, and its only row is of the mode on.
    expect(await readReport(request, { ...record, restaurant_id: other })).toMatchObject({
      mode: 'record', restaurant_id: other, records: 0, mode_since: '2026-01-05T10:00:00Z',
    });
    // `target` is in the mode on, and one of its rows is of the mode record.
    expect(await readReport(request, { ...record, restaurant_id: target })).toMatchObject({
      mode: 'record', restaurant_id: target, records: 1, mode_since: null,
    });
  });

  test('reads the feature of the request', async ({ request }) => {
    const body = await readReport(request, { ...demoParams(), feature: 'auto_bank_transfers' });
    expect(body).toMatchObject({ mode: 'on', restaurant_id: target, records: 0, sent: 0, mode_since: null, secrets_ok: true });
    const bad = await request.get(reportUrl({ ...demoParams(), feature: 'x' }), { headers: bearer(SECRET!) });
    expect(await bad.json()).toEqual({ error: 'invalid_feature' });
  });

  test('gives mode_since null when the release row has another mode', async ({ request }) => {
    const body = await readReport(request, { ...demoParams(), restaurant_id: other });
    expect(body).toMatchObject({ restaurant_id: other, records: 1, sent: 1, mode_since: null });
  });
});
