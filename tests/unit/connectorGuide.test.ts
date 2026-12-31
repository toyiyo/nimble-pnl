import { describe, expect, it } from 'vitest';

import { ASSISTANT_GUIDES, CONNECTOR_READS, CONNECTOR_WRITES, forRole } from '@/lib/connectorGuide';
import { getArticleBySlug } from '@/lib/helpContent';
import { ROLE_CAPABILITIES } from '@/lib/permissions/definitions';
import type { Capability, Role } from '@/lib/permissions/types';
import { buildMcpTools } from '../../supabase/functions/_shared/mcpHandler';
import { WEB_TOOL_GATES } from '../../supabase/functions/_shared/mcpWebToolDefs';
import { canUseTool, isCapabilityGatedTool, SALES_ONLY_TOOLS, SALES_VIEW_CAPABILITIES, WRITE_TOOLS } from '../../supabase/functions/_shared/tools-registry';

const textsFor = (groups: typeof CONNECTOR_WRITES, role: Role) =>
  forRole(groups, role, (c: Capability) => ROLE_CAPABILITIES[role].includes(c)).map((g) => g.text);

describe('the lists on the page and the connector', () => {
  it('names each write tool one time', () => {
    expect(CONNECTOR_WRITES.flatMap((g) => g.tools).sort()).toEqual([...WRITE_TOOLS].sort());
  });

  it('names each read tool one time', () => {
    const reads = buildMcpTools(['owner']).filter((t) => t.annotations.readOnlyHint && t.name !== 'list_restaurants');
    expect(CONNECTOR_READS.flatMap((g) => g.tools).sort()).toEqual(reads.map((t) => t.name).sort());
  });

  // The gates of the dispatcher that are not in a table: ai-execute-tool/index.ts.
  it('has edit:scheduling for the shift, template and availability writes', () => {
    const names = ['create_shift', 'update_shift', 'delete_shift', 'create_shift_template', 'update_shift_template',
      'delete_shift_template', 'update_availability', 'add_availability_exception'];
    for (const name of names) {
      expect(CONNECTOR_WRITES.find((g) => g.tools.includes(name))?.gate, name).toEqual({ kind: 'capability', anyOf: ['edit:scheduling'] });
    }
  });

  it('has view:scheduling or view:payroll for the schedule reads', () => {
    expect(CONNECTOR_READS.find((g) => g.tools.includes('get_labor_costs'))?.gate).toEqual({ kind: 'capability', anyOf: ['view:scheduling', 'view:payroll'] });
    expect(isCapabilityGatedTool('get_labor_costs') && isCapabilityGatedTool('get_schedule_overview')).toBe(true);
  });

  it('has the sales gate of the server for the tools that give only sales', () => {
    for (const name of SALES_ONLY_TOOLS) {
      expect(CONNECTOR_READS.find((g) => g.tools.includes(name))?.gate, name).toEqual({ kind: 'capability', anyOf: [...SALES_VIEW_CAPABILITIES] });
    }
  });

  it('has the gate of the connector for each web tool', () => {
    // The schedule line is one line for view:scheduling and view:payroll. These tools need the first one.
    const scheduleReads = ['list_week_templates', 'get_week_template', 'list_shift_trades'];
    for (const { gate, tools } of [...CONNECTOR_READS, ...CONNECTOR_WRITES]) {
      for (const tool of tools.filter((name) => name in WEB_TOOL_GATES)) {
        const real = WEB_TOOL_GATES[tool];
        if (scheduleReads.includes(tool)) {
          expect(gate, tool).toMatchObject({ anyOf: expect.arrayContaining(['view:scheduling']) });
        } else if ('roles' in real) {
          expect(gate.kind === 'roles' && [...gate.roles].sort(), tool).toEqual([...real.roles].sort());
        } else {
          expect(gate, tool).toEqual({ kind: 'capability', anyOf: [real.capability] });
        }
      }
    }
  });

  it.each(['owner', 'manager', 'chef', 'collaborator_accountant', 'collaborator_operations_manager'] as const)(
    'agrees with canUseTool for the role %s',
    (role) => {
      for (const group of [...CONNECTOR_READS, ...CONNECTOR_WRITES].filter((g) => g.gate.kind !== 'capability')) {
        for (const tool of group.tools.filter((name) => !(name in WEB_TOOL_GATES))) {
          expect(forRole([group], role, () => false).length === 1, `${tool} for ${role}`).toBe(canUseTool(tool, role));
        }
      }
    },
  );
});

describe('the help article', () => {
  it.each(ASSISTANT_GUIDES.map((guide) => [guide.name, guide] as const))('has each screen name and link of the %s steps', (_name, guide) => {
    const body = getArticleBySlug('use-claude-or-chatgpt')?.body ?? '';
    const names = [...guide.before, ...guide.steps, guide.disconnect].flatMap((text) => text.match(/\*\*[^*]+\*\*/g) ?? []);
    expect(names.length).toBeGreaterThan(5);
    expect(names.filter((name) => !body.includes(name))).toEqual([]);
    expect(body).toContain(guide.link.href);
  });
});

describe('forRole', () => {
  it('gives an owner each line', () => {
    expect(textsFor(CONNECTOR_READS, 'owner')).toHaveLength(CONNECTOR_READS.length);
    expect(textsFor(CONNECTOR_WRITES, 'owner')).toHaveLength(CONNECTOR_WRITES.length);
  });

  it('gives a chef collaborator no change and no money line', () => {
    expect(textsFor(CONNECTOR_WRITES, 'collaborator_chef')).toEqual([]);
    expect(textsFor(CONNECTOR_READS, 'collaborator_chef').join()).not.toMatch(/Profit and loss|Schedules|Employees/);
  });

  it.each([['chef', true], ['collaborator_accountant', true], ['collaborator_inventory', false], ['collaborator_chef', false]] as const)(
    'shows the sales line to %s: %s', (role, shows) => {
      expect(textsFor(CONNECTOR_READS, role).includes('Sales and the number of orders')).toBe(shows);
    });

  it('shows no stock, recipe or food cost line to an accountant, because the table rules give no rows', () => {
    expect(textsFor(CONNECTOR_READS, 'collaborator_accountant').join()).not.toMatch(/Stock|Recipes|Food cost|menu item/);
  });

  it('shows no food cost line to a role that get_kpis refuses', () => {
    expect(textsFor(CONNECTOR_READS, 'collaborator_operations_manager').join()).not.toMatch(/Food cost/);
    expect(canUseTool('get_kpis', 'collaborator_operations_manager')).toBe(false);
  });

  it('gives an accountant the journal entries only', () => {
    expect(textsFor(CONNECTOR_WRITES, 'collaborator_accountant')).toEqual(['Journal entries']);
  });

  it('gives nothing before the role is known', () => {
    expect(forRole(CONNECTOR_READS, null, () => true)).toEqual([]);
  });
});
