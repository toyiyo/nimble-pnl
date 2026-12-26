import { describe, it, expect } from 'vitest';
import { filterToolsByCapabilities, WEB_TOOLS } from '../../supabase/functions/_shared/mcpWebToolDefs';
import { SCHEDULE_WRITE_TOOL_NAMES, AVAILABILITY_WRITE_TOOL_NAMES } from '../../supabase/functions/_shared/writeToolNames';
import { AVAILABILITY_WRITE_TOOLS } from '../../supabase/functions/_shared/mcpAvailabilityTools';

const ALL_CAPABILITIES = [
  'edit:scheduling',
  'view:scheduling',
  'edit:tips',
  'view:pos_sales',
  'view:transactions',
  'edit:transactions',
];
const OTHER_TOOLS = ['get_sales_summary', 'get_availability', 'get_scheduling_context'];
const ALL_NAMES = [
  ...Object.keys(WEB_TOOLS),
  ...SCHEDULE_WRITE_TOOL_NAMES,
  ...AVAILABILITY_WRITE_TOOL_NAMES,
  'simulate_schedule_change',
  ...OTHER_TOOLS,
];
const TOOLS = ALL_NAMES.map((name) => ({ name, description: name }));

function kept(held: string[]): string[] {
  return filterToolsByCapabilities(TOOLS, new Set(held)).map((tool) => tool.name);
}

function capabilityTools(capability: string): string[] {
  return Object.entries(WEB_TOOLS)
    .filter(([, tool]) => 'capability' in tool.gate && tool.gate.capability === capability)
    .map(([name]) => name);
}

const ROLE_GATED = Object.entries(WEB_TOOLS)
  .filter(([, tool]) => 'roles' in tool.gate)
  .map(([name]) => name);

describe('filterToolsByCapabilities', () => {
  it('keeps every tool when the user holds all 6 capabilities', () => {
    expect(kept(ALL_CAPABILITIES)).toEqual(ALL_NAMES);
  });

  it('deletes every capability-gated tool when the user holds none', () => {
    expect(kept([]).sort()).toEqual([...ROLE_GATED, ...OTHER_TOOLS].sort());
  });

  it('keeps the role-gated web tools, because webToolsForRole owns role gates', () => {
    expect(ROLE_GATED).toContain('list_employees');
    for (const name of ROLE_GATED) expect(kept([])).toContain(name);
  });

  it.each(ALL_CAPABILITIES)('keeps the web tools of %s only when the user holds it', (capability) => {
    const gated = capabilityTools(capability);
    expect(gated.length).toBeGreaterThan(0);
    const withIt = kept([capability]);
    const withoutIt = kept(ALL_CAPABILITIES.filter((c) => c !== capability));
    for (const name of gated) {
      expect(withIt).toContain(name);
      expect(withoutIt).not.toContain(name);
    }
  });

  it('deletes the 3 shift writes and the 2 availability writes without edit:scheduling', () => {
    const writes = [...SCHEDULE_WRITE_TOOL_NAMES, ...AVAILABILITY_WRITE_TOOL_NAMES];
    const withoutEdit = kept(['view:scheduling', 'edit:tips', 'view:pos_sales']);
    for (const name of writes) expect(withoutEdit).not.toContain(name);
    const withEdit = kept(['edit:scheduling']);
    for (const name of writes) expect(withEdit).toContain(name);
  });

  it('keeps simulate_schedule_change only with edit:scheduling, like the dispatcher', () => {
    expect(kept(['view:scheduling', 'edit:tips', 'view:pos_sales'])).not.toContain('simulate_schedule_change');
    expect(kept(['edit:scheduling'])).toContain('simulate_schedule_change');
  });

  it('keeps get_availability, because its gate is view:scheduling or view:payroll', () => {
    expect(kept([])).toContain('get_availability');
  });

  it('uses the same availability write names as mcpAvailabilityTools', () => {
    expect([...AVAILABILITY_WRITE_TOOL_NAMES]).toEqual([...AVAILABILITY_WRITE_TOOLS]);
  });

  it('keeps the tool objects and their order', () => {
    const result = filterToolsByCapabilities(TOOLS, new Set(ALL_CAPABILITIES));
    expect(result[0]).toBe(TOOLS[0]);
  });
});
