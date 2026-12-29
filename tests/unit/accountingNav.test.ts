import { describe, expect, it } from 'vitest';

import { activeNavPath, getNavigationForRole, navigationGroups } from '@/components/AppSidebar.nav';
import { COLLABORATOR_ROUTES } from '@/App';
import { ACCOUNTING_GROUP_LABELS } from '@/components/AppSidebar.nav.data';
import { AREA_PRIORITY, PAGE_AREAS, type AreaKey, type AreaLevel } from '@/lib/permissions/areas';
import { buildRolePreview } from '@/lib/permissions/preview';
import { customCollaboratorRoutes } from '@/lib/permissions/routeAreas';

type Grants = Partial<Record<AreaKey, AreaLevel>>;
const paths = (role: string, grants?: Grants) =>
  getNavigationForRole(role, 'admin', grants).flatMap((group) => group.items.map((item) => item.path));

const ACCOUNTING_PATHS = ['/accounting', ...navigationGroups
  .filter((group) => ACCOUNTING_GROUP_LABELS.includes(group.label))
  .flatMap((group) => group.items.map((item) => item.path))];
const accountingPathsOf = (role: string, grants?: Grants) =>
  paths(role, grants).filter((path) => ACCOUNTING_PATHS.includes(path));

describe('the accounting menu of each role', () => {
  it('gives the owner each page', () => {
    expect(accountingPathsOf('owner')).toEqual(ACCOUNTING_PATHS);
  });

  it('gives the manager each page except the Stripe account, which only the owner can open', () => {
    expect(accountingPathsOf('manager')).toEqual(ACCOUNTING_PATHS.filter((path) => path !== '/stripe-account'));
  });

  it('gives the accountant no page that needs register sales, the budget or the Stripe account', () => {
    expect(accountingPathsOf('collaborator_accountant')).toEqual(
      ACCOUNTING_PATHS.filter((path) => !['/stripe-account', '/budget', '/banking/deposit-match'].includes(path)),
    );
    const { allowed } = COLLABORATOR_ROUTES.collaborator_accountant;
    for (const path of accountingPathsOf('collaborator_accountant')) expect(allowed).toContain(path);
  });

  it.each([
    ['chef', ['/budget']],
    ['operations_manager', []],
    ['collaborator_operations_manager', []],
    ['collaborator_inventory', []],
    ['collaborator_chef', []],
    ['collaborator_tax_preparer', ['/tax-package']],
    ['staff', []],
    ['kiosk', []],
  ])('gives %s only %j', (role, expected) => {
    expect(accountingPathsOf(role)).toEqual(expected);
  });

  it.each<[string, Grants, string[]]>([
    ['banks only', { banking: 'manage' }, ['/banking']],
    ['bank transactions only', { transactions: 'view' }, ['/accounting', '/transactions', '/journal-entries']],
    ['equipment only', { assets: 'manage' }, ['/assets']],
    ['equipment and transactions', { assets: 'view', transactions: 'view' },
      ['/accounting', '/transactions', '/loans', '/assets', '/journal-entries']],
    ['banks and register sales', { banking: 'view', sales: 'view' }, ['/banking', '/banking/deposit-match']],
    ['payroll and transactions', { payroll: 'view', transactions: 'view' },
      ['/accounting', '/transactions', '/payroll/books', '/journal-entries']],
    ['the Stripe account', { stripe_account: 'view' }, []],
  ])('gives a custom role with %s only the pages that it can open', (_, grants, expected) => {
    expect(accountingPathsOf('collaborator_custom', grants)).toEqual(expected);
  });

  it('shows the same accounting pages in the preview of the role editor', () => {
    const grants: Grants = { assets: 'manage', transactions: 'view', banking: 'manage' };
    const preview = buildRolePreview(grants, []).navPreview.flatMap((group) => group.items);
    expect(preview.map((item) => item.path)).toEqual(accountingPathsOf('collaborator_custom', grants));
    // The entries need the edit right of the transactions.
    expect(preview.find((item) => item.path === '/loans')?.readOnly).toBe(true);
  });
});

describe('the preview of the role editor', () => {
  it('does not show the Stripe account, because the page accepts only the owner', () => {
    expect(buildRolePreview({ stripe_account: 'view' }, []).navPreview).toEqual([]);
  });
});

describe('the landing page of a custom role', () => {
  it('does not depend on the order of the menu', () => {
    expect(AREA_PRIORITY).toEqual(PAGE_AREAS.map((area) => area.key));
    expect(customCollaboratorRoutes({ banking: 'view', invoices: 'view' }).landing).toBe('/invoices');
    expect(customCollaboratorRoutes({ transactions: 'view', chart_of_accounts: 'view' }).landing).toBe('/transactions');
  });
});

describe('activeNavPath', () => {
  const groups = getNavigationForRole('owner');
  it.each([
    ['/banking', '/banking'],
    ['/banking/sales-posting', '/banking/sales-posting'],
    ['/payroll/books', '/payroll/books'],
    ['/payroll/commissions', '/payroll'],
    ['/invoices/new', '/invoices'],
    ['/', '/'],
    ['/unknown', null],
  ])('%s marks %s', (pathname, active) => {
    expect(activeNavPath(groups, pathname)).toBe(active);
  });
});
