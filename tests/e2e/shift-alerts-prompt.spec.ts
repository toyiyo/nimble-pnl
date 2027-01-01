import { test, expect, type Page } from '@playwright/test';
import {
  exposeSupabaseHelpers,
  generateTestUser,
  signUpAndCreateRestaurant,
  type E2EHelperWindow,
} from '../helpers/e2e-supabase';

/**
 * Design: docs/superpowers/specs/2027-01-01-trade-notice-ledger-and-shift-alerts-design.md
 *
 * The push service is not available in a test browser, so the spec replaces
 * the browser push API and the save function. The subscription row and its RLS
 * read are real.
 */
const ENDPOINT = 'https://push.example.com/e2e-shift-alerts';
const IPHONE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';

/** A push API that keeps its subscription across page loads. */
async function stubPush(page: Page): Promise<void> {
  await page.addInitScript((endpoint) => {
    const KEY = 'e2e-push-subscribed';
    const subscription = {
      endpoint,
      toJSON: () => ({ endpoint, keys: { p256dh: 'p', auth: 'a' } }),
      unsubscribe: async () => {
        localStorage.removeItem(KEY);
        return true;
      },
    };
    const registration = {
      pushManager: {
        getSubscription: async () => (localStorage.getItem(KEY) ? subscription : null),
        subscribe: async () => {
          localStorage.setItem(KEY, '1');
          return subscription;
        },
      },
    };
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: { ready: Promise.resolve(registration), register: async () => registration },
    });
    Object.defineProperty(window, 'PushManager', { configurable: true, value: class {} });
    Object.defineProperty(window, 'Notification', {
      configurable: true,
      value: {
        get permission() {
          return localStorage.getItem(KEY) ? 'granted' : 'default';
        },
        requestPermission: async () => 'granted',
      },
    });
  }, ENDPOINT);
  await page.route('**/functions/v1/manage-web-push-subscription', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{"success":true}' }),
  );
}

/** The owner is also a crew member, so one session can open the crew pages. */
async function signUpAsCrew(page: Page, prefix: string): Promise<void> {
  await signUpAndCreateRestaurant(page, generateTestUser(prefix));
  await exposeSupabaseHelpers(page);
  await page.evaluate(async () => {
    const supabase = (window as unknown as E2EHelperWindow).__supabase;
    const { data: { user } } = await supabase.auth.getUser();
    const { data: link } = await supabase.from('user_restaurants').select('restaurant_id').eq('user_id', user.id).single();
    const { error } = await supabase.from('employees').insert({
      restaurant_id: link.restaurant_id, user_id: user.id, name: 'Casey Crew', position: 'Server',
      status: 'active', is_active: true, compensation_type: 'hourly', hourly_rate: 1500,
    });
    if (error) throw new Error(`employees insert failed: ${error.message}`);
  });
  await page.setViewportSize({ width: 390, height: 844 });
}

/** The row that the save function writes, written with the user's own session. */
async function saveSubscriptionRow(page: Page): Promise<void> {
  await exposeSupabaseHelpers(page);
  await page.evaluate(async (endpoint) => {
    const supabase = (window as unknown as E2EHelperWindow).__supabase;
    const { data: { user } } = await supabase.auth.getUser();
    const { data: link } = await supabase.from('user_restaurants').select('restaurant_id').eq('user_id', user.id).single();
    const { error } = await supabase.from('web_push_subscriptions').insert({
      user_id: user.id, restaurant_id: link.restaurant_id, endpoint, p256dh: 'p', auth: 'a',
    });
    if (error) throw new Error(`web_push_subscriptions insert failed: ${error.message}`);
  }, ENDPOINT);
}

const banner = (page: Page) => page.getByText('Get instant shift updates');

test.describe('Shift alerts request', () => {
  test('Schedule and Marketplace ask, and the More page turns alerts on and off', async ({ page }) => {
    await stubPush(page);
    await signUpAsCrew(page, 'alerts-on');

    await page.goto('/employee/shifts');
    await expect(banner(page)).toBeVisible({ timeout: 15000 });
    await page.goto('/employee/schedule');
    await expect(banner(page)).toBeVisible({ timeout: 15000 });

    await page.getByRole('button', { name: 'Enable', exact: true }).click();
    await expect(banner(page)).toBeHidden();
    await saveSubscriptionRow(page);

    await page.goto('/employee/more');
    const control = page.getByRole('switch', { name: 'Shift alerts' });
    await expect(control).toBeChecked({ timeout: 15000 });

    await control.press('Space');
    await expect(control).not.toBeChecked();
    await page.goto('/employee/schedule');
    await expect(banner(page)).toBeVisible({ timeout: 15000 });
  });

  test('"Not now" hides the request at once and after a reload', async ({ page }) => {
    await stubPush(page);
    await signUpAsCrew(page, 'alerts-later');
    await page.goto('/employee/schedule');
    await expect(banner(page)).toBeVisible({ timeout: 15000 });

    await page.getByRole('button', { name: 'Not now' }).first().click();
    await expect(banner(page)).toBeHidden();

    await page.reload();
    await expect(page.getByRole('heading', { name: 'My Schedule' })).toBeVisible({ timeout: 15000 });
    await expect(banner(page)).toBeHidden();
  });
});

test.describe('Shift alerts on an iPhone tab', () => {
  test.use({ userAgent: IPHONE_UA });

  test('the crew pages show the Home Screen steps', async ({ page }) => {
    // iOS gives no push API to a browser tab.
    await page.addInitScript(() => {
      Reflect.deleteProperty(window, 'PushManager');
    });
    await signUpAsCrew(page, 'alerts-ios');

    await page.goto('/employee/schedule');
    await expect(page.getByText('Turn on shift alerts', { exact: true })).toBeVisible({ timeout: 15000 });
    await expect(page.getByText(/Add to Home Screen/)).toBeVisible();
    await page.getByRole('button', { name: 'Not now' }).click();
    await expect(page.getByText('Turn on shift alerts', { exact: true })).toBeHidden();

    // The More page keeps the steps after the banner is gone.
    await page.goto('/employee/more');
    await expect(page.getByText(/Open EasyShiftHQ from your Home Screen/)).toBeVisible({ timeout: 15000 });
    await expect(page.getByRole('switch', { name: 'Shift alerts' })).toHaveCount(0);
  });
});
