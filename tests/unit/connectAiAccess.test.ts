import { describe, expect, it } from 'vitest';

import { COLLABORATOR_ROUTES } from '@/App';
import { getNavigationForRole, staffNav, type NavGroup } from '@/components/AppSidebar.nav';
import { CONNECT_AI_PATH } from '@/components/AppSidebar.nav.data';
import { allowedPathsForAreas, customCollaboratorRoutes } from '@/lib/permissions/routeAreas';

const paths = (nav: NavGroup[]) => nav.flatMap((group) => group.items.map((item) => item.path));

const WITH_PAGE = [
  'owner', 'manager', 'operations_manager', 'chef',
  'collaborator_accountant', 'collaborator_inventory', 'collaborator_chef', 'collaborator_operations_manager',
];

describe('who finds the page /connect-ai', () => {
  it.each(WITH_PAGE)('the menu of %s has it one time', (role) => {
    expect(paths(getNavigationForRole(role)).filter((path) => path === CONNECT_AI_PATH)).toHaveLength(1);
  });

  it.each(WITH_PAGE.filter((role) => role.startsWith('collaborator_')))('the allow-list of %s has it', (role) => {
    expect(COLLABORATOR_ROUTES[role].allowed).toContain(CONNECT_AI_PATH);
  });

  it('a custom collaborator role has it, and still lands on the help center with no areas', () => {
    expect(paths(getNavigationForRole('collaborator_custom', undefined, { inventory: 'view' }))).toContain(CONNECT_AI_PATH);
    expect(allowedPathsForAreas({})).toContain(CONNECT_AI_PATH);
    expect(customCollaboratorRoutes({}).landing).toBe('/help');
  });

  it.each(['staff', 'kiosk', 'collaborator_tax_preparer'])('%s does not have it', (role) => {
    expect(paths(getNavigationForRole(role))).not.toContain(CONNECT_AI_PATH);
  });

  it('the tax preparer cannot open it by URL', () => {
    expect(COLLABORATOR_ROUTES.collaborator_tax_preparer.allowed).not.toContain(CONNECT_AI_PATH);
  });

  it('the My Work view does not have it', () => {
    expect(paths(staffNav)).not.toContain(CONNECT_AI_PATH);
  });
});
