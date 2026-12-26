import { test, expect, type Page } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { signUpAndCreateRestaurant, exposeSupabaseHelpers, generateTestUser } from '../helpers/e2e-supabase';

/** The helpers that `exposeSupabaseHelpers` puts on `window`. */
type E2EWindow = Window & { __supabase: SupabaseClient; __getRestaurantId: () => string };

/**
 * E2E for the manager cancel of an open trade (D8).
 * Design: docs/superpowers/specs/2026-12-20-shift-trade-gaps-design.md.
 *
 * The owner is the manager. The owner seeds two employees. The shift_trades
 * INSERT RLS check needs the offerer to be the caller's own employee, so the
 * owner-linked employee offers both open trades. The second employee holds
 * a shift on the same days and offers nothing.
 *
 * The manager cancels one trade with a note. The card goes away, the toast
 * shows, and focus moves to the Cancel trade button of the other card.
 *
 * The cancel also calls the `send-shift-trade-notification` edge function.
 * There is no edge runtime locally, so that call fails. The hook catches the
 * failure, and this test does not check the notice.
 */

interface Seed {
  tradeIds: string[];
}

async function seedOpenTrades(page: Page, restaurantId: string): Promise<Seed> {
  return page.evaluate(async (restId: string) => {
    const supabase = (window as unknown as E2EWindow).__supabase;
    const { data: { user } } = await supabase.auth.getUser();
    if (!user?.id) throw new Error('No session');

    const { data: offerer, error: offErr } = await supabase
      .from('employees')
      .insert({
        restaurant_id: restId, user_id: user.id, name: 'Ollie Offerer', position: 'Server',
        status: 'active', is_active: true, compensation_type: 'hourly', hourly_rate: 1500,
      })
      .select('id').single();
    if (offErr) throw new Error(`offerer insert: ${offErr.message}`);

    const { data: teammate, error: tmErr } = await supabase
      .from('employees')
      .insert({
        restaurant_id: restId, name: 'Tess Teammate', position: 'Server',
        status: 'active', is_active: true, compensation_type: 'hourly', hourly_rate: 1500,
      })
      .select('id').single();
    if (tmErr) throw new Error(`teammate insert: ${tmErr.message}`);

    const tradeIds: string[] = [];
    // Two future shifts on different days: 3 and 5 days out.
    for (const daysOut of [3, 5]) {
      const start = new Date();
      start.setDate(start.getDate() + daysOut);
      start.setHours(16, 0, 0, 0);
      const end = new Date(start);
      end.setHours(22, 0, 0, 0);

      const { data: shift, error: sErr } = await supabase
        .from('shifts')
        .insert({
          restaurant_id: restId, employee_id: offerer.id,
          start_time: start.toISOString(), end_time: end.toISOString(),
          position: 'Server', status: 'scheduled', break_duration: 30,
          is_published: true, locked: false,
        })
        .select('id').single();
      if (sErr) throw new Error(`shift insert: ${sErr.message}`);

      const { error: tmShiftErr } = await supabase
        .from('shifts')
        .insert({
          restaurant_id: restId, employee_id: teammate.id,
          start_time: start.toISOString(), end_time: end.toISOString(),
          position: 'Server', status: 'scheduled', break_duration: 30,
          is_published: true, locked: false,
        });
      if (tmShiftErr) throw new Error(`teammate shift insert: ${tmShiftErr.message}`);

      const { data: trade, error: tErr } = await supabase
        .from('shift_trades')
        .insert({
          restaurant_id: restId, offered_shift_id: shift.id,
          offered_by_employee_id: offerer.id, target_employee_id: null, status: 'open',
          reason: `Trade ${daysOut}`,
        })
        .select('id').single();
      if (tErr) throw new Error(`trade insert: ${tErr.message}`);
      tradeIds.push(trade.id as string);
    }

    return { tradeIds };
  }, restaurantId);
}

test.describe('Manager cancels an open trade', () => {
  test('the manager cancels a trade with a note, and focus moves to the next card', async ({ page }) => {
    const owner = generateTestUser('trade-cancel-owner');
    await signUpAndCreateRestaurant(page, owner);
    await exposeSupabaseHelpers(page);

    const restaurantId = await page.evaluate(() => (window as unknown as E2EWindow).__getRestaurantId());
    expect(restaurantId).toBeTruthy();

    const seed = await seedOpenTrades(page, restaurantId as string);

    await page.goto('/scheduling');
    await page.waitForURL(/\/scheduling/, { timeout: 15000 });

    const tradesTab = page.getByRole('tab', { name: /shift trades/i });
    await expect(tradesTab).toBeVisible({ timeout: 15000 });
    await tradesTab.click();

    // 1. Both open trades show a Cancel trade button.
    const cancelButtons = page.getByRole('button', { name: /^Cancel trade for Ollie Offerer on / });
    await expect(cancelButtons).toHaveCount(2, { timeout: 15000 });

    const firstButton = cancelButtons.first();
    const firstLabel = await firstButton.getAttribute('aria-label');
    const secondLabel = await cancelButtons.nth(1).getAttribute('aria-label');
    expect(firstLabel).toBeTruthy();
    expect(secondLabel).toBeTruthy();
    expect(firstLabel).not.toBe(secondLabel);

    // 2. The manager opens the dialog and types a note.
    await firstButton.click();
    const dialog = page.getByRole('dialog', { name: 'Cancel trade?' });
    await expect(dialog).toBeVisible({ timeout: 5000 });
    const note = 'We need you on this shift.';
    await dialog.getByLabel('Note to the employee').fill(note);
    await expect(dialog.getByText(`${note.length}/500`)).toBeVisible();

    // 3. The manager confirms. The RPC call must succeed.
    const cancelResponse = page.waitForResponse(
      (r) => r.url().includes('manager_cancel_shift_trade'),
      { timeout: 15000 },
    );
    await dialog.getByRole('button', { name: 'Cancel trade', exact: true }).click();
    expect((await cancelResponse).ok()).toBe(true);

    // 4. The dialog closes, the toast shows, and the card is gone.
    await expect(dialog).not.toBeVisible({ timeout: 10000 });
    await expect(page.getByText('Trade cancelled', { exact: true }).first()).toBeVisible({ timeout: 10000 });
    await expect(page.getByRole('button', { name: firstLabel as string, exact: true })).toHaveCount(0, {
      timeout: 10000,
    });

    // 5. Focus moves to the Cancel trade button of the other card.
    const remaining = page.getByRole('button', { name: secondLabel as string, exact: true });
    await expect(remaining).toHaveCount(1);
    await expect(remaining).toBeFocused({ timeout: 5000 });

    // 6. Authoritative: one trade is cancelled by the manager with the note.
    // The other trade stays open.
    const rows = await page.evaluate(async (ids: string[]) => {
      const supabase = (window as unknown as E2EWindow).__supabase;
      const { data, error } = await supabase
        .from('shift_trades')
        .select('id, status, cancel_reason, manager_note')
        .in('id', ids);
      if (error) throw new Error(`trade select: ${error.message}`);
      return data ?? [];
    }, seed.tradeIds);

    const cancelled = rows.filter((r) => r.status === 'cancelled');
    const open = rows.filter((r) => r.status === 'open');
    expect(cancelled).toHaveLength(1);
    expect(open).toHaveLength(1);
    expect(cancelled[0].cancel_reason).toBe('manager');
    expect(cancelled[0].manager_note).toBe(note);
  });
});
