import { describe, expect, it } from 'vitest';

import { ASSISTANT_GUIDES, CONNECTOR_READS, CONNECTOR_WRITES, forRole, type ConnectorGate } from '@/lib/connectorGuide';
import { getArticleBySlug } from '@/lib/helpContent';
import { ROLE_CAPABILITIES } from '@/lib/permissions/definitions';
import type { Capability, Role } from '@/lib/permissions/types';
import { buildMcpTools } from '../../supabase/functions/_shared/mcpHandler';
import { WEB_TOOL_GATES } from '../../supabase/functions/_shared/mcpWebToolDefs';
import { canUseTool, isCapabilityGatedTool, WRITE_TOOLS } from '../../supabase/functions/_shared/tools-registry';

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

  it('has the gate of the connector for each web tool', () => {
    for (const { gate, tools } of CONNECTOR_WRITES) {
      for (const tool of tools.filter((name) => name in WEB_TOOL_GATES)) {
        const real = WEB_TOOL_GATES[tool];
        const expected: ConnectorGate = 'roles' in real
          ? { kind: 'roles', roles: real.roles }
          : { kind: 'capability', anyOf: [real.capability as Capability] };
        expect(gate.kind, tool).toBe(expected.kind);
        if (gate.kind === 'roles' && expected.kind === 'roles') expect([...gate.roles].sort()).toEqual([...expected.roles].sort());
        if (gate.kind === 'capability' && expected.kind === 'capability') expect(gate.anyOf).toEqual(expected.anyOf);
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

  it('gives an accountant the journal entries only', () => {
    expect(textsFor(CONNECTOR_WRITES, 'collaborator_accountant')).toEqual(['Journal entries']);
  });

  it('gives nothing before the role is known', () => {
    expect(forRole(CONNECTOR_READS, null, () => true)).toEqual([]);
  });
});
