import { describe, expect, it } from 'vitest';
import { getNavigationForRole } from '@/components/AppSidebar.nav';
import { COLLABORATOR_ROUTES } from '@/App';
import { expandAreas } from '@/lib/permissions/areas';
import { COLLABORATOR_PRESETS, ROLE_CAPABILITIES, ROLE_METADATA } from '@/lib/permissions/definitions';
import { canUseTool, getTools } from '../../supabase/functions/_shared/tools-registry';
import { getInvitableRoles } from '@/lib/permissions/invitations';

const ROLE = 'collaborator_tax_preparer' as const;

describe('the tax preparer role', () => {
  it('reads the books and changes only the tax lines', () => {
    const want = ['view:transactions', 'view:chart_of_accounts', 'view:financial_statements', 'view:assets', 'view:settings', 'view:tax_package', 'edit:tax_line_map'].sort();
    expect([...ROLE_CAPABILITIES[ROLE]].sort()).toEqual(want);
    // The same areas as the role row in 20261226110000_tax_preparer_role.sql
    expect(expandAreas({ transactions: 'view', chart_of_accounts: 'view', financial_statements: 'view', assets: 'view', settings: 'view', tax_package: 'manage' }).sort()).toEqual(want);
  });

  it('leaves edit:transactions with the accountant, and adds the tax package', () => {
    expect(ROLE_CAPABILITIES.collaborator_accountant).toEqual(expect.arrayContaining(['edit:transactions', 'view:tax_package', 'edit:tax_line_map']));
  });

  it('opens only the tax package, the settings and the help', () => {
    expect(COLLABORATOR_ROUTES[ROLE]).toEqual({ landing: '/tax-package', allowed: ['/tax-package', '/settings', '/help'] });
    expect(ROLE_METADATA[ROLE].landingPath).toBe('/tax-package');
    expect(getNavigationForRole(ROLE).flatMap((g) => g.items.map((i) => i.path))).toEqual(['/tax-package', '/settings', '/help']);
  });

  it('can be invited by an owner and a manager, and by nobody else', () => {
    expect(COLLABORATOR_PRESETS.map((p) => p.role)).toContain(ROLE);
    expect(getInvitableRoles('owner')).toContain(ROLE);
    expect(getInvitableRoles('manager')).toContain(ROLE);
    expect(getInvitableRoles('collaborator_accountant')).toEqual([]);
    expect(getInvitableRoles(ROLE)).toEqual([]);
  });

  it('has no AI tool that reads the sales, the inventory or the KPIs', () => {
    // The table rules hide those rows from this role. A tool would report zero.
    const names = getTools('r1', ROLE).map((tool) => tool.name);
    expect(names).toEqual(['navigate']);
    for (const name of ['get_kpis', 'get_sales_summary', 'get_daily_sales_totals', 'get_inventory_status']) expect(canUseTool(name, ROLE)).toBe(false);
    expect(canUseTool('get_sales_summary', 'collaborator_accountant')).toBe(true);
  });
});
