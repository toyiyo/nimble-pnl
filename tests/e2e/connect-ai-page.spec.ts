import { test, expect, type Page } from '@playwright/test';
import { generateTestUser, setUserRole, signUpAndCreateRestaurant } from '../helpers/e2e-supabase';
import { getServiceRoleClient } from '../helpers/e2e-service-role';

/**
 * The page "Use Claude or ChatGPT". An owner finds it in the menu and copies the
 * address. A chef collaborator can only read. A staff user cannot open it.
 * See docs/superpowers/specs/2026-12-31-use-claude-or-chatgpt-design.md.
 */

const heading = (page: Page) => page.getByRole('heading', { level: 1, name: 'Use Claude or ChatGPT' });
const menuLink = (page: Page) => page.getByRole('button', { name: 'Use Claude or ChatGPT' });
const hasNoSideScroll = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

test('an owner finds the page in the menu, copies the address and reads both guides', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await signUpAndCreateRestaurant(page, generateTestUser('connect-owner'));

  // The old assistant is gone.
  await expect(page.getByRole('button', { name: /chef assistant/i })).toHaveCount(0);

  await menuLink(page).click();
  await expect(page).toHaveURL(/\/connect-ai$/);
  await expect(heading(page)).toBeVisible();

  await page.getByRole('button', { name: 'Copy the connector address' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'The address is copied.' })).toBeAttached();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toMatch(/^https?:\/\/.+\/mcp$/);

  await expect(page.getByRole('link', { name: /connectors page of claude/i })).toHaveAttribute('href', 'https://claude.ai/customize/connectors');
  await page.getByRole('tab', { name: 'ChatGPT' }).click();
  await expect(page.getByText('Add custom MCP server')).toBeVisible();
  await expect(page.getByText('Employees and time punches', { exact: true })).toBeVisible();
  await expect(page.getByText('No app has access to your account.')).toBeVisible();

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(heading(page)).toBeVisible();
  expect(await hasNoSideScroll(page)).toBe(true);

  await page.getByRole('link', { name: 'Read the help article' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Use Claude or ChatGPT With Your Restaurant' }).first()).toBeVisible();
});

test('a chef collaborator reads that the connector can only read', async ({ page }) => {
  const restaurantId = await signUpAndCreateRestaurant(page, generateTestUser('connect-chef'));
  const { error } = await getServiceRoleClient()
    .from('user_restaurants').update({ role: 'collaborator_chef' }).eq('restaurant_id', restaurantId);
  if (error) throw error;

  await page.goto('/recipes');
  await page.getByRole('button', { name: 'Settings', exact: true }).click(); // This group starts closed.
  await menuLink(page).click();
  await expect(heading(page)).toBeVisible();
  await expect(page.getByText('Nothing. Your role can only read with the connector.')).toBeVisible();
  await expect(page.getByText(/profit and loss/i)).toHaveCount(0);
});

test('a staff user has no menu item, and the address of the page sends them away', async ({ page }) => {
  await signUpAndCreateRestaurant(page, generateTestUser('connect-staff'));
  await setUserRole(page, 'staff');

  await page.goto('/connect-ai');
  await expect(page).toHaveURL(/\/employee\/schedule/);
  await expect(menuLink(page)).toHaveCount(0);
  await expect(heading(page)).toHaveCount(0);
});
