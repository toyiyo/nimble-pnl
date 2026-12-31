/**
 * Sidebar navigation data — the app's menu, as data.
 *
 * Deliberately a leaf: imports nothing from `@/lib/permissions`. `areas.ts`
 * derives AREA_DEFINITIONS from `navigationGroups` while `AppSidebar.nav.ts`
 * imports `allowedPathsForAreas` from `routeAreas.ts` (which imports
 * `areas.ts`). Keeping the data here is what stops that from being an import
 * cycle — and a cycle with module-level const initialization on both ends is
 * a temporal-dead-zone crash at import time, not a lint warning.
 *
 * Adding a page here without a matching entry in PAGE_AREAS
 * (src/lib/permissions/areas.ts) fails tests/unit/areas.test.ts. A page that
 * shares an area, for example /loans, has a row in routeAreas.ts.
 */
import {
  ArrowLeftRight,
  BookOpen,
  BookOpenCheck,
  Calculator,
  HandCoins,
  Landmark,
  Lock,
  Scale,
  Tags,
  Repeat,
  Home,
  Plug,
  ShoppingCart,
  Goal,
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
  TrendingUp,
  ClipboardList,
  DollarSign,
  ShoppingBag,
  Coins,
  CreditCard,
  Utensils,
  Building2,
  Target,
  Printer,
  LifeBuoy,
  Banknote,
  Star,
  Sparkles,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';

export interface NavItem {
  path: string;
  label: string;
  icon: LucideIcon;
}

export interface NavGroup {
  label: string;
  items: NavItem[];
}

/** The setup checklist and the list of all accounting pages. */
export const ACCOUNTING_HOME_PATH = '/accounting';

/** The steps to connect Claude or ChatGPT. Open to each role that can use the connector. */
export const CONNECT_AI_PATH = '/connect-ai';

/** The page sends each role except the owner away. */
export const STRIPE_ACCOUNT_PATH = '/stripe-account';

/** A role with no accounting right gets none of these groups. */
export const ACCOUNTING_GROUP_LABELS: readonly string[] = ['Money In & Out', 'Books', 'Reports & Taxes'];

/** The menus of the collaborators use this item too. */
export const CONNECT_AI_ITEM: NavItem = { path: CONNECT_AI_PATH, label: 'Use Claude or ChatGPT', icon: Sparkles };

// Full navigation structure (owner default)
export const navigationGroups: NavGroup[] = [
  {
    label: 'Main',
    items: [
      { path: '/', label: 'Dashboard', icon: Home },
      { path: ACCOUNTING_HOME_PATH, label: 'Accounting', icon: Calculator },
      { path: '/integrations', label: 'Integrations', icon: Plug },
      CONNECT_AI_ITEM,
      { path: '/pos-sales', label: 'POS Sales', icon: ShoppingCart },
      { path: '/goals', label: 'Goals', icon: Goal },
      { path: '/reviews', label: 'Reviews', icon: Star },
      { path: '/returning-guests', label: 'Returning Guests', icon: Repeat },
    ],
  },
  {
    label: 'Operations',
    items: [
      { path: '/scheduling', label: 'Scheduling', icon: CalendarCheck },
      { path: '/time-punches', label: 'Time Clock', icon: ClipboardList },
      { path: '/tips', label: 'Tip Pooling', icon: Coins },
      { path: '/payroll', label: 'Payroll', icon: Wallet },
      { path: '/labor', label: 'Labor', icon: Banknote },
    ],
  },
  {
    label: 'Inventory',
    items: [
      { path: '/recipes', label: 'Recipes', icon: ChefHat },
      { path: '/prep-recipes', label: 'Prep Recipes', icon: Utensils },
      { path: '/inventory', label: 'Inventory', icon: Package },
      { path: '/inventory-audit', label: 'Audit', icon: ClipboardCheck },
      { path: '/purchase-orders', label: 'Purchase Orders', icon: ShoppingBag },
      { path: '/reports', label: 'Reports', icon: FileText },
    ],
  },
  // The accounting pages, by job. ACCOUNTING_GROUP_LABELS names the three groups.
  {
    label: 'Money In & Out',
    items: [
      { path: '/banking', label: 'Banks', icon: Wallet },
      { path: '/transactions', label: 'Bank Transactions', icon: Receipt },
      { path: '/banking/deposit-match', label: 'Card Deposit Match', icon: ArrowLeftRight },
      { path: '/expenses', label: 'Expenses', icon: DollarSign },
      { path: '/print-checks', label: 'Print Checks', icon: Printer },
      { path: '/customers', label: 'Customers', icon: Users },
      { path: '/invoices', label: 'Invoices', icon: FileText },
      { path: STRIPE_ACCOUNT_PATH, label: 'Stripe Account', icon: CreditCard },
    ],
  },
  {
    label: 'Books',
    items: [
      { path: '/chart-of-accounts', label: 'Categories & Accounts', icon: Tags },
      { path: '/banking/sales-posting', label: 'Sales Posting', icon: BookOpenCheck },
      { path: '/payroll/books', label: 'Payroll in the Books', icon: HandCoins },
      { path: '/loans', label: 'Loans', icon: Landmark },
      { path: '/assets', label: 'Assets & Equipment', icon: Building2 },
      { path: '/journal-entries', label: 'Journal Entries', icon: BookOpen },
      { path: '/banking/reconcile', label: 'Reconcile', icon: Scale },
      { path: '/banking/month-close', label: 'Month Close', icon: Lock },
    ],
  },
  {
    label: 'Reports & Taxes',
    items: [
      { path: '/financial-statements', label: 'Profit & Loss', icon: FileText },
      { path: '/budget', label: 'Budget & Run Rate', icon: Target },
      { path: '/financial-intelligence', label: 'Cash & Spending', icon: TrendingUp },
      { path: '/tax-package', label: 'Tax Package', icon: FileArchive },
    ],
  },
  {
    label: 'Admin',
    items: [
      { path: '/employees', label: 'Employees', icon: Users },
      { path: '/team', label: 'Team', icon: Users },
      { path: '/settings', label: 'Settings', icon: Settings },
      { path: '/help', label: 'Help Center', icon: LifeBuoy },
    ],
  },
];

// Nav items that exist for a collaborator but have no row in
// navigationGroups: an owner reaches Receipt Import from inside Inventory, so
// it was never a top-level entry for them. collaboratorInventoryNav declares
// it, and a custom inventory role is routed to it — without this the derived
// sidebar would omit a page the role can open.
export const SUPPLEMENTAL_NAV_ITEMS: Record<string, NavItem[]> = {
  Inventory: [{ path: '/receipt-import', label: 'Receipt Import', icon: Receipt }],
};
