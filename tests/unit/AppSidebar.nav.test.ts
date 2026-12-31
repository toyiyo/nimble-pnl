/**
 * Tests for AppSidebar navigation filtering logic for operations_manager.
 *
 * The operations_manager role must see all navigation groups EXCEPT:
 * - The accounting groups and the accounting home page
 * - The "/integrations" item (filtered out from whichever group it appears in)
 */
import { describe, it, expect } from 'vitest';
import {
  collaboratorAccountantNav,
  collaboratorChefNav,
  collaboratorInventoryNav,
  collaboratorOperationsManagerNav,
  getNavigationForAreas,
  getNavigationForRole,
  navigationGroups,
  operationsManagerNav,
  staffNav,
} from '@/components/AppSidebar.nav';
import { ACCOUNTING_GROUP_LABELS } from '@/components/AppSidebar.nav.data';
import { allowedPathsForAreas, UNIVERSAL_PATHS } from '@/lib/permissions/routeAreas';
import type { AreaKey, AreaLevel } from '@/lib/permissions/areas';
import { COLLABORATOR_ROUTES } from '@/App';

describe('AppSidebar.nav – operations_manager', () => {
  const nav = getNavigationForRole('operations_manager');

  it('returns a non-empty nav for operations_manager', () => {
    expect(nav.length).toBeGreaterThan(0);
  });

  it('excludes each accounting page', () => {
    const accountingPaths = navigationGroups
      .filter((g) => ACCOUNTING_GROUP_LABELS.includes(g.label))
      .flatMap((g) => g.items.map((i) => i.path));
    expect(accountingPaths.length).toBeGreaterThan(15);
    const paths = nav.flatMap((g) => g.items.map((i) => i.path));
    for (const path of ['/accounting', ...accountingPaths]) expect(paths).not.toContain(path);
  });

  it('excludes the /integrations item from every group', () => {
    const allPaths = nav.flatMap((g) => g.items.map((i) => i.path));
    expect(allPaths).not.toContain('/integrations');
  });

  it('includes all other groups that are in the full nav', () => {
    const fullGroupLabels = navigationGroups
      .filter((g) => !ACCOUNTING_GROUP_LABELS.includes(g.label))
      .map((g) => g.label);
    const opsGroupLabels = nav.map((g) => g.label);
    expect(opsGroupLabels).toEqual(fullGroupLabels);
  });

  it('preserves all non-integrations items within each retained group', () => {
    for (const opsGroup of nav) {
      const fullGroup = navigationGroups.find((g) => g.label === opsGroup.label);
      if (!fullGroup) continue; // only check groups carried over from full nav
      const expectedItems = fullGroup.items.filter((i) => !['/integrations', '/returning-guests', '/accounting'].includes(i.path));
      expect(opsGroup.items).toEqual(expectedItems);
    }
  });

  it('returns full nav for owner role', () => {
    const ownerNav = getNavigationForRole('owner');
    expect(ownerNav).toEqual(navigationGroups);
  });

  it('returns the full nav for the manager role, less the page that only the owner can open', () => {
    const managerNav = getNavigationForRole('manager');
    expect(managerNav).toEqual(navigationGroups.map((group) => ({
      ...group, items: group.items.filter((item) => item.path !== '/stripe-account'),
    })));
  });

  it('returns empty array for kiosk role', () => {
    const kioskNav = getNavigationForRole('kiosk');
    expect(kioskNav).toEqual([]);
  });

  it('does not offer the accountant a page it will bounce them off', () => {
    const paths = collaboratorAccountantNav.flatMap((g) => g.items.map((i) => i.path));
    const allowed = new Set(COLLABORATOR_ROUTES.collaborator_accountant.allowed);
    const universal = new Set(UNIVERSAL_PATHS);

    for (const path of paths) {
      expect(allowed.has(path) || universal.has(path)).toBe(true);
    }
  });
});

describe('AppSidebar.nav – Labor entry', () => {
  it('adds a "Labor" item pointing at /labor in the Operations group, right after Payroll', () => {
    const operations = navigationGroups.find((g) => g.label === 'Operations');
    expect(operations).toBeDefined();
    const paths = operations!.items.map((i) => i.path);
    const payrollIndex = paths.indexOf('/payroll');
    expect(payrollIndex).toBeGreaterThanOrEqual(0);
    expect(paths[payrollIndex + 1]).toBe('/labor');

    const laborItem = operations!.items.find((i) => i.path === '/labor');
    expect(laborItem?.label).toBe('Labor');
    expect(laborItem?.icon).toBeDefined();
  });

  it('surfaces the Labor item for operations_manager (Operations group is retained)', () => {
    const nav = getNavigationForRole('operations_manager');
    const operations = nav.find((g) => g.label === 'Operations');
    const paths = operations?.items.map((i) => i.path) ?? [];
    expect(paths).toContain('/labor');
  });

  it('surfaces the Labor item for owner and manager (full nav)', () => {
    for (const role of ['owner', 'manager']) {
      const nav = getNavigationForRole(role);
      const operations = nav.find((g) => g.label === 'Operations');
      const paths = operations?.items.map((i) => i.path) ?? [];
      expect(paths).toContain('/labor');
    }
  });
});

describe('AppSidebar.nav – Goals entry', () => {
  const mainPaths = (nav: ReturnType<typeof getNavigationForRole>) =>
    nav.find((g) => g.label === 'Main')?.items.map((i) => i.path) ?? [];

  it('adds a "Goals" item pointing at /goals in the Main group, right after POS Sales', () => {
    const main = navigationGroups.find((g) => g.label === 'Main');
    expect(main).toBeDefined();
    const paths = main!.items.map((i) => i.path);
    const posSalesIndex = paths.indexOf('/pos-sales');
    expect(posSalesIndex).toBeGreaterThanOrEqual(0);
    expect(paths[posSalesIndex + 1]).toBe('/goals');

    const goalsItem = main!.items.find((i) => i.path === '/goals');
    expect(goalsItem?.label).toBe('Goals');
    expect(goalsItem?.icon).toBeDefined();
  });

  it('shows /goals right after /pos-sales in Main for owner, manager, chef, and operations_manager', () => {
    for (const role of ['owner', 'manager', 'chef', 'operations_manager']) {
      const paths = mainPaths(getNavigationForRole(role));
      const posSalesIndex = paths.indexOf('/pos-sales');
      expect(posSalesIndex, role).toBeGreaterThanOrEqual(0);
      expect(paths[posSalesIndex + 1], role).toBe('/goals');
    }
  });

  it('does not show /goals in any collaborator nav or in staffNav', () => {
    const navs = {
      collaboratorAccountantNav,
      collaboratorChefNav,
      collaboratorInventoryNav,
      collaboratorOperationsManagerNav,
      staffNav,
    };
    for (const [name, nav] of Object.entries(navs)) {
      const paths = nav.flatMap((g) => g.items.map((i) => i.path));
      expect(paths, name).not.toContain('/goals');
    }
  });

  it('shows /goals for a custom role only when it has a goals grant', () => {
    const pathsFor = (grants: Partial<Record<AreaKey, AreaLevel>>) =>
      getNavigationForAreas(grants).flatMap((g) => g.items.map((i) => i.path));

    expect(pathsFor({ goals: 'view' })).toContain('/goals');
    expect(pathsFor({ goals: 'manage' })).toContain('/goals');
    expect(pathsFor({ sales: 'manage', reports: 'manage' })).not.toContain('/goals');
    expect(pathsFor({})).not.toContain('/goals');
  });
});

describe('AppSidebar.nav – viewMode param', () => {
  it('returns staffNav when viewMode is "work", regardless of role', () => {
    for (const role of ['owner', 'manager', 'chef', 'operations_manager']) {
      expect(getNavigationForRole(role, 'work')).toEqual(staffNav);
    }
  });

  it('returns unchanged behavior when viewMode is omitted', () => {
    expect(getNavigationForRole('owner')).toEqual(navigationGroups);
    expect(getNavigationForRole('manager', undefined)).toEqual(getNavigationForRole('manager'));
    expect(getNavigationForRole('operations_manager')).toEqual(
      getNavigationForRole('operations_manager', undefined)
    );
  });

  it('returns unchanged behavior when viewMode is "admin"', () => {
    expect(getNavigationForRole('owner', 'admin')).toEqual(navigationGroups);
    expect(getNavigationForRole('manager', 'admin')).toEqual(getNavigationForRole('manager'));
    expect(getNavigationForRole('operations_manager', 'admin')).toEqual(
      getNavigationForRole('operations_manager')
    );
  });

  it('still returns staffNav for the staff role itself when viewMode is "work"', () => {
    expect(getNavigationForRole('staff', 'work')).toEqual(staffNav);
  });

  it('returns staffNav when viewMode is "work" even while role is undefined (remount-timing window)', () => {
    // During the remount right after enterWorkMode()'s navigate(),
    // selectedRestaurant/role can be briefly undefined before re-hydrating.
    // Work mode must still win so the sidebar doesn't flash empty.
    expect(getNavigationForRole(undefined, 'work')).toEqual(staffNav);
  });
});

describe('AppSidebar.nav – custom roles derive their nav from granted areas', () => {
  type Grants = Partial<Record<AreaKey, AreaLevel>>;
  // Post menu-mirror re-cut, `inventory_audit` is its own AreaKey/row — no
  // longer implied by granting `inventory` — so it needs its own grant here.
  const INVENTORY_ROLE: Grants = {
    inventory: 'manage',
    inventory_audit: 'manage',
    purchasing: 'manage',
    settings: 'view',
  };

  it('keeps every builtin role\'s nav byte-identical, even when grants are passed', () => {
    // The whole point of the branch: builtin arrays are retained, not
    // regenerated. Passing a role's grants must not re-derive its sidebar.
    const grants: Grants = { books: 'manage' };
    expect(getNavigationForRole('owner', undefined, grants)).toEqual(navigationGroups);
    expect(getNavigationForRole('manager', undefined, grants)).toEqual(getNavigationForRole('manager'));
    expect(getNavigationForRole('chef', undefined, grants)).toEqual(getNavigationForRole('chef'));
    expect(getNavigationForRole('operations_manager', undefined, grants)).toEqual(operationsManagerNav);
    expect(getNavigationForRole('staff', undefined, grants)).toEqual(staffNav);
    expect(getNavigationForRole('kiosk', undefined, grants)).toEqual([]);
    expect(getNavigationForRole('collaborator_accountant', undefined, grants)).toEqual(collaboratorAccountantNav);
    expect(getNavigationForRole('collaborator_inventory', undefined, grants)).toEqual(collaboratorInventoryNav);
    expect(getNavigationForRole('collaborator_chef', undefined, grants)).toEqual(collaboratorChefNav);
    expect(getNavigationForRole('collaborator_operations_manager', undefined, grants)).toEqual(
      collaboratorOperationsManagerNav
    );
  });

  it('renders an empty sidebar for a custom role whose grants have not arrived', () => {
    // Fails closed. `roleRecord` is null for a membership mid-hydration, and
    // an unknown collaborator role must not fall through to the full nav.
    expect(getNavigationForRole('collaborator_custom')).toEqual([]);
    expect(getNavigationForRole('collaborator_custom', 'admin', undefined)).toEqual([]);
  });

  it('still collapses to staffNav in work mode', () => {
    expect(getNavigationForRole('collaborator_custom', 'work', INVENTORY_ROLE)).toEqual(staffNav);
  });

  it('surfaces only the granted areas\' pages', () => {
    const nav = getNavigationForRole('collaborator_custom', undefined, INVENTORY_ROLE);
    const paths = nav.flatMap((group) => group.items.map((item) => item.path));
    expect(paths).toContain('/inventory');
    expect(paths).toContain('/inventory-audit');
    expect(paths).toContain('/purchase-orders');
    expect(paths).toContain('/settings');
    expect(paths).toContain('/help');
    expect(paths).not.toContain('/recipes');
    expect(paths).not.toContain('/payroll');
    expect(paths).not.toContain('/transactions');
  });

  it('drops groups left with no items', () => {
    const nav = getNavigationForAreas(INVENTORY_ROLE);
    expect(nav.every((group) => group.items.length > 0)).toBe(true);
    for (const label of ACCOUNTING_GROUP_LABELS) expect(nav.map((group) => group.label)).not.toContain(label);
    expect(nav.map((group) => group.label)).not.toContain('Operations');
  });

  it('relabels the Admin group "Settings", as every collaborator nav does', () => {
    const nav = getNavigationForAreas(INVENTORY_ROLE);
    expect(nav.map((group) => group.label)).toContain('Settings');
    expect(nav.map((group) => group.label)).not.toContain('Admin');
  });

  it('hides /employees from the sidebar while leaving it route-reachable', () => {
    // The split AppSidebar.nav.ts documents at :223-225 — /employees is
    // scheduling context, reachable by URL but never a sidebar entry for an
    // external role. An areas->nav filter alone cannot express this.
    const grants: Grants = { employees: 'manage', scheduling: 'manage' };
    const paths = getNavigationForAreas(grants).flatMap((g) => g.items.map((i) => i.path));
    expect(paths).not.toContain('/employees');
    expect(allowedPathsForAreas(grants)).toContain('/employees');
  });

  it('hides the P&L surfaces even when the reports area is granted at manage', () => {
    const paths = getNavigationForAreas({ reports: 'manage' }).flatMap((g) =>
      g.items.map((i) => i.path)
    );
    expect(paths).not.toContain('/');
    expect(paths).not.toContain('/reports');
  });

  it('never surfaces a path the route derivation would bounce', () => {
    const grants: Grants = {
      reports: 'manage',
      sales: 'view',
      inventory: 'manage',
      scheduling: 'manage',
      books: 'manage',
      employees: 'manage',
      settings: 'view',
    };
    const allowed = new Set(allowedPathsForAreas(grants));
    for (const group of getNavigationForAreas(grants)) {
      for (const item of group.items) {
        expect(allowed.has(item.path)).toBe(true);
      }
    }
  });

  it('surfaces Receipt Import for an inventory role, as collaboratorInventoryNav does', () => {
    // /receipt-import is route-allowed for the inventory builtin but has no
    // entry in navigationGroups (owners reach it from inside Inventory), so
    // the derived nav has to supplement it or a custom inventory role would
    // be routed to a page its own sidebar never offers.
    const paths = getNavigationForAreas(INVENTORY_ROLE).flatMap((g) => g.items.map((i) => i.path));
    expect(paths).toContain('/receipt-import');
  });

  it('shows only the universal pages for a role granted no areas', () => {
    const nav = getNavigationForAreas({});
    expect(nav.flatMap((group) => group.items.map((item) => item.path))).toEqual(['/connect-ai', '/help']);
  });
});

describe('AppSidebar.nav.data — the leaf module', () => {
  it('re-exports the same navigationGroups reference AppSidebar.nav uses', async () => {
    // Guards against a copy that silently forks from the moved original:
    // AppSidebar.nav.ts must re-export this exact array, not a duplicate.
    const dataModule = await import('@/components/AppSidebar.nav.data');
    expect(dataModule.navigationGroups).toBe(navigationGroups);
  });

  it('re-exports the same SUPPLEMENTAL_NAV_ITEMS reference AppSidebar.nav uses', async () => {
    // Same guard as navigationGroups above, for the other data export the
    // plan calls out by name (Task 1 Step 2).
    const navModule = await import('@/components/AppSidebar.nav');
    const dataModule = await import('@/components/AppSidebar.nav.data');
    expect(navModule.SUPPLEMENTAL_NAV_ITEMS).toBe(dataModule.SUPPLEMENTAL_NAV_ITEMS);
  });

  it('imports nothing from @/lib/permissions, keeping it a leaf', async () => {
    // areas.ts derives AREA_DEFINITIONS from navigationGroups while
    // AppSidebar.nav.ts imports from routeAreas.ts (which imports areas.ts).
    // If this data file ever imported from @/lib/permissions, that would be
    // an import cycle with module-level const initialization on both ends —
    // a temporal-dead-zone crash at import time, not a lint warning.
    const fs = await import('node:fs');
    const path = await import('node:path');
    const source = fs.readFileSync(
      path.resolve(__dirname, '../../src/components/AppSidebar.nav.data.ts'),
      'utf-8'
    );
    expect(source).not.toMatch(/from ['"]@\/lib\/permissions/);
  });
});

describe('AppSidebar.nav – staffNav shift marketplace', () => {
  it('lists "Shift Marketplace" right after "My Schedule"', () => {
    const employee = staffNav.find((g) => g.label === 'Employee');
    const paths = employee?.items.map((i) => i.path) ?? [];
    const scheduleIndex = paths.indexOf('/employee/schedule');
    expect(scheduleIndex).toBeGreaterThanOrEqual(0);
    expect(paths[scheduleIndex + 1]).toBe('/employee/shifts');
    expect(employee?.items[scheduleIndex + 1].label).toBe('Shift Marketplace');
  });
});

describe('AppSidebar.nav – Returning Guests entry', () => {
  const paths = (groups: ReturnType<typeof getNavigationForRole>) =>
    groups.flatMap((g) => g.items.map((i) => i.path));

  it('shows the item after Reviews for owner and manager', () => {
    for (const role of ['owner', 'manager']) {
      const all = paths(getNavigationForRole(role));
      expect(all).toContain('/returning-guests');
      expect(all.indexOf('/returning-guests')).toBe(all.indexOf('/reviews') + 1);
    }
  });

  it('hides the item for every other role', () => {
    for (const role of [
      'chef',
      'operations_manager',
      'staff',
      'kiosk',
      'collaborator_accountant',
      'collaborator_inventory',
      'collaborator_chef',
      'collaborator_operations_manager',
    ]) {
      expect(paths(getNavigationForRole(role))).not.toContain('/returning-guests');
    }
  });

  it('hides the item in work mode', () => {
    expect(paths(getNavigationForRole('owner', 'work'))).not.toContain('/returning-guests');
  });
});
