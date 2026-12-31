/**
 * Navigation data and role-based filtering for AppSidebar.
 *
 * Extracted into a separate module so it can be unit-tested without
 * rendering the full sidebar (which depends on React context).
 */
import {
  ChefHat,
  Package,
  ClipboardCheck,
  FileText,
  FileArchive,
  Users,
  Settings,
  Wallet,
  Receipt,
  CalendarCheck,
  Clock,
  ShoppingBag,
  CalendarDays,
  Utensils,
  LifeBuoy,
  Sparkles,
} from 'lucide-react';
import { allowedPathsForAreas } from '@/lib/permissions/routeAreas';
import type { AreaKey, AreaLevel } from '@/lib/permissions/areas';
import type { SUBSCRIPTION_FEATURES } from '@/lib/subscriptionPlans';
import type { NavItem, NavGroup } from '@/components/AppSidebar.nav.data';
import {
  ACCOUNTING_GROUP_LABELS,
  ACCOUNTING_HOME_PATH,
  CONNECT_AI_PATH,
  navigationGroups,
  STRIPE_ACCOUNT_PATH,
  SUPPLEMENTAL_NAV_ITEMS,
} from '@/components/AppSidebar.nav.data';

// Re-exported so existing importers (AppSidebar.tsx, permissions/preview.ts,
// tests) don't need to change when this data moved to AppSidebar.nav.data.ts.
export type { NavItem, NavGroup } from '@/components/AppSidebar.nav.data';
export { navigationGroups, SUPPLEMENTAL_NAV_ITEMS };

const CONNECT_AI_ITEM: NavItem = { path: CONNECT_AI_PATH, label: 'Use Claude or ChatGPT', icon: Sparkles };

const ACCOUNTING_GROUPS = new Set(ACCOUNTING_GROUP_LABELS);

const isAccountingItem = (group: NavGroup, item: NavItem) =>
  ACCOUNTING_GROUPS.has(group.label) || item.path === ACCOUNTING_HOME_PATH;

/** The menu for a role that has no accounting right. */
function withoutAccounting(groups: NavGroup[]): NavGroup[] {
  return groups
    .map((group) => ({ ...group, items: group.items.filter((item) => !isAccountingItem(group, item)) }))
    .filter((group) => group.items.length > 0);
}

// No budget, no Stripe account and no register sales: the accountant cannot open these pages.
const ACCOUNTANT_HIDDEN_PATHS: ReadonlySet<string> = new Set(['/budget', STRIPE_ACCOUNT_PATH, '/banking/deposit-match']);

// Navigation groups for collaborator roles
export const collaboratorAccountantNav: NavGroup[] = [
  {
    label: 'Main',
    items: navigationGroups.flatMap((group) => group.items).filter((item) => item.path === ACCOUNTING_HOME_PATH),
  },
  ...navigationGroups
    .filter((group) => ACCOUNTING_GROUPS.has(group.label))
    .map((group) => ({ ...group, items: group.items.filter((item) => !ACCOUNTANT_HIDDEN_PATHS.has(item.path)) })),
  {
    label: 'Payroll',
    items: [
      { path: '/payroll', label: 'Payroll', icon: Wallet },
      { path: '/employees', label: 'Employees', icon: Users },
    ],
  },
  {
    label: 'Settings',
    items: [
      { path: '/settings', label: 'Settings', icon: Settings },
      CONNECT_AI_ITEM,
      { path: '/help', label: 'Help Center', icon: LifeBuoy },
    ],
  },
];

// The tax preparer reads the books on one page. Refer to COLLABORATOR_ROUTES in App.tsx.
export const collaboratorTaxPreparerNav: NavGroup[] = [
  {
    label: 'Financial',
    items: [{ path: '/tax-package', label: 'Tax Package', icon: FileArchive }],
  },
  {
    label: 'Settings',
    items: [
      { path: '/settings', label: 'Settings', icon: Settings },
      { path: '/help', label: 'Help Center', icon: LifeBuoy },
    ],
  },
];

export const collaboratorInventoryNav: NavGroup[] = [
  {
    label: 'Inventory',
    items: [
      { path: '/inventory', label: 'Inventory', icon: Package },
      { path: '/inventory-audit', label: 'Audit', icon: ClipboardCheck },
      { path: '/purchase-orders', label: 'Purchase Orders', icon: ShoppingBag },
      { path: '/receipt-import', label: 'Receipt Import', icon: Receipt },
    ],
  },
  {
    label: 'Settings',
    items: [
      { path: '/settings', label: 'Settings', icon: Settings },
      CONNECT_AI_ITEM,
      { path: '/help', label: 'Help Center', icon: LifeBuoy },
    ],
  },
];

export const collaboratorChefNav: NavGroup[] = [
  {
    label: 'Recipes',
    items: [
      { path: '/recipes', label: 'Recipes', icon: ChefHat },
      { path: '/prep-recipes', label: 'Prep Recipes', icon: Utensils },
    ],
  },
  {
    label: 'Inventory',
    items: [
      { path: '/inventory', label: 'Inventory', icon: Package },
    ],
  },
  {
    label: 'Settings',
    items: [
      { path: '/settings', label: 'Settings', icon: Settings },
      CONNECT_AI_ITEM,
      { path: '/help', label: 'Help Center', icon: LifeBuoy },
    ],
  },
];

export const staffNav: NavGroup[] = [
  {
    label: 'Employee',
    items: [
      { path: '/employee/clock', label: 'Time Clock', icon: Clock },
      { path: '/employee/timecard', label: 'My Timecard', icon: FileText },
      { path: '/employee/schedule', label: 'My Schedule', icon: CalendarDays },
      { path: '/employee/shifts', label: 'Shift Marketplace', icon: ShoppingBag },
      { path: '/employee/pay', label: 'My Pay', icon: Wallet },
      { path: '/employee/portal', label: 'My Requests', icon: CalendarCheck },
    ],
  },
  {
    label: 'Settings',
    items: [
      { path: '/settings', label: 'Settings', icon: Settings },
      { path: '/help', label: 'Help Center', icon: LifeBuoy },
    ],
  },
];

// Returning Guests is for owner and manager only. Every other nav that
// derives from navigationGroups must drop it.
const RETURNING_GUESTS_PATH = '/returning-guests';

function withoutReturningGuests(groups: NavGroup[]): NavGroup[] {
  return groups.map((group) => ({
    ...group,
    items: group.items.filter((item) => item.path !== RETURNING_GUESTS_PATH),
  }));
}

// Operations Manager: full internal nav minus the accounting groups, Integrations
// and Returning Guests.
export const operationsManagerNav: NavGroup[] = withoutReturningGuests(
  withoutAccounting(navigationGroups)
    .map((group) => ({
      ...group,
      items: group.items.filter((item) => item.path !== '/integrations'),
    }))
);

// Collaborator Operations Manager: bespoke, scoped nav for the external ops
// collaborator role. DERIVED from navigationGroups (same pattern as
// operationsManagerNav) rather than re-declaring item objects — keeps a single
// source of truth for paths/labels/icons. Do NOT reuse operationsManagerNav:
// that still includes the Admin group's /team, which this role must never see
// (fail-open risk flagged in Phase 2.5 design review).
//   - Accounting groups: dropped entirely.
//   - Main: trimmed to POS Sales only (no Dashboard, Integrations).
//   - Admin: relabelled "Settings", trimmed to Settings + Help, plus
//     the Claude and ChatGPT page — /team and
//     /employees are intentionally excluded (/employees stays in the route
//     allow-list for scheduling context, but is not surfaced in the sidebar).
//   - Operations: kept as-is.
//   - Inventory: kept, minus /reports — the Reports page is P&L (defaults to
//     P&L Trends), which this accounting-excluded role must not reach
//     (Codex P1, PR #596).
export const collaboratorOperationsManagerNav: NavGroup[] = withoutReturningGuests(withoutAccounting(navigationGroups))
  .map((group) => {
    if (group.label === 'Main') {
      return { ...group, items: group.items.filter((item) => item.path === '/pos-sales') };
    }
    if (group.label === 'Inventory') {
      return { ...group, items: group.items.filter((item) => item.path !== '/reports') };
    }
    if (group.label === 'Admin') {
      return {
        label: 'Settings',
        items: group.items
          .filter((item) => item.path === '/settings' || item.path === '/help')
          .flatMap((item) => (item.path === '/help' ? [CONNECT_AI_ITEM, item] : [item])),
      };
    }
    return group;
  });

// Every collaborator nav renames the Admin group, since a collaborator sees
// only its Settings/Help tail.
const DERIVED_GROUP_LABELS: Record<string, string> = {
  Admin: 'Settings',
};

// Route-reachable but never a sidebar entry for an external role. /employees
// is scheduling and payroll *context* — collaboratorOperationsManagerNav and
// collaboratorAccountantNav differ on it precisely because the allow-list and
// the sidebar are two separate artifacts, which an areas -> nav filter alone
// cannot express.
// The Stripe account page accepts only the owner.
const NAV_HIDDEN_PATHS: readonly string[] = ['/employees', STRIPE_ACCOUNT_PATH];

// The chef holds no accounting right. Each member can read the operating costs
// (20260126013845), so the budget page stays.
const chefNav: NavGroup[] = withoutReturningGuests(navigationGroups)
  .map((group) => ({
    ...group,
    items: group.items.filter((item) => item.path === '/budget' || !isAccountingItem(group, item)),
  }))
  .filter((group) => group.items.length > 0);

/** The manager, and each internal role with no menu of its own. */
const managerNav: NavGroup[] = navigationGroups.map((group) => ({
  ...group,
  items: group.items.filter((item) => item.path !== STRIPE_ACCOUNT_PATH),
}));

/**
 * Derives a sidebar from a role's area grants, for roles that have no
 * hand-written nav array — i.e. custom collaborator roles.
 *
 * Filtered against `allowedPathsForAreas`, so the sidebar can never offer a
 * page StaffRoleChecker would bounce the user off.
 */
export function getNavigationForAreas(
  grants: Partial<Record<AreaKey, AreaLevel>>
): NavGroup[] {
  const allowed = new Set(allowedPathsForAreas(grants));
  const hidden = new Set(NAV_HIDDEN_PATHS);

  return withoutReturningGuests(navigationGroups)
    .map((group) => {
      const items = [...group.items, ...(SUPPLEMENTAL_NAV_ITEMS[group.label] ?? [])].filter(
        (item) => allowed.has(item.path) && !hidden.has(item.path)
      );
      return { label: DERIVED_GROUP_LABELS[group.label] ?? group.label, items };
    })
    .filter((group) => group.items.length > 0);
}

/**
 * The plan feature of a page, for the plan badge.
 * Growth = AI-powered features, Pro = Stripe-powered features
 */
export const FEATURE_GATED_PATHS: Record<string, keyof typeof SUBSCRIPTION_FEATURES> = {
  // Growth tier (AI features)
  '/financial-intelligence': 'financial_intelligence',
  '/scheduling': 'scheduling',
  '/receipt-import': 'inventory_automation',
  // Pro tier (Stripe features)
  '/banking': 'banking',
  '/banking/reconcile': 'banking',
  '/banking/month-close': 'banking',
  '/invoices': 'invoicing',
  '/expenses': 'expenses',
  '/print-checks': 'expenses',
  '/loans': 'assets',
  '/assets': 'assets',
  '/payroll': 'payroll',
  '/payroll/books': 'payroll',
};

/**
 * The menu path that shows the open page. `/banking/sales-posting` starts with
 * `/banking`, and both are in the menu, so the longest path wins.
 */
export function activeNavPath(groups: readonly NavGroup[], pathname: string): string | null {
  let active: string | null = null;
  for (const { path } of groups.flatMap((group) => group.items)) {
    const matches = pathname === path || (path !== '/' && pathname.startsWith(`${path}/`));
    if (matches && path.length > (active?.length ?? 0)) active = path;
  }
  return active;
}

// Get navigation groups based on role. Optional `viewMode`: when 'work',
// the nav collapses to staffNav regardless of role (personal "My Work" lens).
// Omitted/'admin' preserves existing role-based behavior. Optional `grants`:
// the role's area levels, used only by roles with no hand-written nav array.
export function getNavigationForRole(
  role: string | undefined,
  viewMode?: 'admin' | 'work',
  grants?: Partial<Record<AreaKey, AreaLevel>>
): NavGroup[] {
  // Work mode wins over an undefined role: during the remount-timing window
  // right after enterWorkMode()'s navigate(), role can be briefly undefined
  // before RestaurantProvider re-hydrates. Checking this before the `!role`
  // early-return prevents the sidebar from flashing empty in that window.
  if (viewMode === 'work') {
    return staffNav;
  }

  if (!role) return [];

  switch (role) {
    case 'kiosk':
      return []; // Kiosk users see no sidebar
    case 'staff':
      return staffNav;
    case 'collaborator_accountant':
      return collaboratorAccountantNav;
    case 'collaborator_inventory':
      return collaboratorInventoryNav;
    case 'collaborator_chef':
      return collaboratorChefNav;
    case 'collaborator_operations_manager':
      return collaboratorOperationsManagerNav;
    case 'collaborator_tax_preparer':
      return collaboratorTaxPreparerNav;
    case 'operations_manager':
      return operationsManagerNav;
    case 'chef':
      return chefNav;
    default:
      // A `collaborator_*` string that matched no case above is a custom
      // role ('collaborator_custom'): derive its sidebar from its areas, and
      // fail closed to an empty sidebar if those grants haven't arrived —
      // never fall through to the full internal nav below.
      if (role.startsWith('collaborator_')) {
        return grants ? getNavigationForAreas(grants) : [];
      }
      return role === 'owner' ? navigationGroups : managerNav;
  }
}
