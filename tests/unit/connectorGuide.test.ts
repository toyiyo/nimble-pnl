import { describe, expect, it } from 'vitest';

import { CONNECTOR_READS, CONNECTOR_WRITES, forRole, type ConnectorGate } from '@/lib/connectorGuide';
import { ROLE_CAPABILITIES } from '@/lib/permissions/definitions';
import type { Capability, Role } from '@/lib/permissions/types';
import { buildMcpTools } from '../../supabase/functions/_shared/mcpHandler';
import { WEB_TOOL_GATES } from '../../supabase/functions/_shared/mcpWebToolDefs';
import { canUseTool, WRITE_TOOLS } from '../../supabase/functions/_shared/tools-registry';

const textsFor = (groups: typeof CONNECTOR_WRITES, role: Role) =>
  forRole(groups, role, (c: Capability) => ROLE_CAPABILITIES[role].includes(c)).map((g) => g.text);

describe('the lists on the page and the connector', () => {
  it('names each write tool one time', () => {
    expect(CONNECTOR_WRITES.flatMap((g) => g.tools).sort()).toEqual([...WRITE_TOOLS].sort());
  });

  it('names only read tools that the connector has', () => {
    const catalog = new Map(buildMcpTools(['owner']).map((t) => [t.name, t]));
    for (const tool of CONNECTOR_READS.flatMap((g) => g.tools)) {
      expect(catalog.get(tool)?.annotations.readOnlyHint, tool).toBe(true);
    }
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

describe('forRole', () => {
  it('gives an owner each line', () => {
    expect(textsFor(CONNECTOR_READS, 'owner')).toHaveLength(CONNECTOR_READS.length);
    expect(textsFor(CONNECTOR_WRITES, 'owner')).toHaveLength(CONNECTOR_WRITES.length);
  });

  it('gives a chef collaborator no change and no money line', () => {
    expect(textsFor(CONNECTOR_WRITES, 'collaborator_chef')).toEqual([]);
    expect(textsFor(CONNECTOR_READS, 'collaborator_chef').join()).not.toMatch(/Profit and loss|Schedules/);
  });

  it('gives an accountant the journal entries only', () => {
    expect(textsFor(CONNECTOR_WRITES, 'collaborator_accountant')).toEqual(['Journal entries']);
  });

  it('gives nothing before the role is known', () => {
    expect(forRole(CONNECTOR_READS, null, () => true)).toEqual([]);
  });
});
