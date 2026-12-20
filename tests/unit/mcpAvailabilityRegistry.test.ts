import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect } from 'vitest';
import {
  getTools,
  WRITE_TOOLS,
  missingRequiredArgs,
} from '../../supabase/functions/_shared/tools-registry';
import { WRITE_TOOL_NAMES } from '../../supabase/functions/_shared/aiWriteTools';
import { AVAILABILITY_WRITE_TOOLS } from '../../supabase/functions/_shared/mcpAvailabilityTools';
import { buildMcpTools } from '../../supabase/functions/_shared/mcpHandler';
import { filterToolsByCapabilities } from '../../supabase/functions/_shared/mcpWebToolDefs';

// ai-execute-tool/index.ts has Deno URL imports, so Vitest cannot import it.
const dispatcher = readFileSync(
  resolve(__dirname, '../../supabase/functions/ai-execute-tool/index.ts'),
  'utf8',
);

const READ = 'get_availability';
const WRITES = ['update_availability', 'add_availability_exception'];
const ALL = [READ, ...WRITES];

describe('availability tools in the registry', () => {
  it('lists the 3 tools for an owner', () => {
    const names = getTools('', 'owner').map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(ALL));
  });

  it('puts the 2 writes in WRITE_TOOLS and WRITE_TOOL_NAMES, and not the read', () => {
    for (const name of WRITES) {
      expect(WRITE_TOOLS).toContain(name);
      expect(WRITE_TOOL_NAMES).toContain(name);
    }
    expect(WRITE_TOOLS).not.toContain(READ);
    expect(WRITE_TOOL_NAMES).not.toContain(READ);
  });

  it('keeps the literal names in WRITE_TOOLS equal to AVAILABILITY_WRITE_TOOLS', () => {
    expect([...AVAILABILITY_WRITE_TOOLS].sort()).toEqual([...WRITES].sort());
    expect(WRITE_TOOLS).toEqual(expect.arrayContaining([...AVAILABILITY_WRITE_TOOLS]));
  });

  it('hides get_availability when the user has no view:scheduling or view:payroll', () => {
    const names = getTools('', 'staff', { hasSchedulingOrPayroll: false }).map((t) => t.name);
    expect(names).not.toContain(READ);
  });

  it('hides the 2 writes when the user has no edit:scheduling', () => {
    const names = filterToolsByCapabilities(getTools('', 'chef'), new Set(['view:scheduling'])).map((t) => t.name);
    for (const name of WRITES) expect(names).not.toContain(name);
    expect(names).toContain(READ);
  });

  it('shows the 2 writes when the user has edit:scheduling', () => {
    const names = filterToolsByCapabilities(getTools('', 'manager'), new Set(['edit:scheduling'])).map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(WRITES));
  });

  it('requires employee_id and day for update_availability', () => {
    expect(missingRequiredArgs('update_availability', {})).toEqual(['employee_id', 'day']);
    expect(missingRequiredArgs('update_availability', { employee_id: 'e1', day: 'friday' })).toEqual([]);
  });

  it('requires employee_id and date for add_availability_exception', () => {
    expect(missingRequiredArgs('add_availability_exception', { employee_id: ' ' })).toEqual(['employee_id', 'date']);
    expect(missingRequiredArgs('add_availability_exception', { employee_id: 'e1', date: '2027-03-14' })).toEqual([]);
  });

  it('requires no argument for get_availability', () => {
    expect(missingRequiredArgs('get_availability', {})).toEqual([]);
  });

  it('gives the writes preview, confirmed, and preview_token', () => {
    for (const name of WRITES) {
      const tool = getTools('', 'owner').find((t) => t.name === name)!;
      expect(Object.keys(tool.parameters.properties)).toEqual(
        expect.arrayContaining(['preview', 'confirmed', 'preview_token', 'start', 'end', 'unavailable', 'note']),
      );
    }
  });
});

describe('availability tools in the MCP catalog', () => {
  it('marks the 2 writes as destructive and get_availability as read-only', () => {
    const tools = buildMcpTools(['owner']);
    for (const name of WRITES) {
      const tool = tools.find((t) => t.name === name)!;
      expect(tool.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true });
    }
    const read = tools.find((t) => t.name === READ)!;
    expect(read.annotations.readOnlyHint).toBe(true);
    expect(read.annotations).not.toHaveProperty('destructiveHint');
  });
});

describe('availability tools in ai-execute-tool', () => {
  it('imports the gate and the router from mcpAvailabilityTools.ts', () => {
    expect(dispatcher).toMatch(
      /import \{[^}]*\bcanUseAvailabilityTool\b[^}]*\brunAvailabilityTool\b[^}]*\} from ['"]\.\.\/_shared\/mcpAvailabilityTools\.ts['"]/,
    );
  });

  it('runs the availability gate before the capability gate and the role gate', () => {
    const gate = dispatcher.indexOf('if (isAvailabilityTool(tool_name))');
    expect(gate).toBeGreaterThan(-1);
    expect(gate).toBeLessThan(dispatcher.indexOf('isCapabilityGatedTool(tool_name)'));
    expect(dispatcher).toMatch(/canUseAvailabilityTool\(tool_name, restaurant_id, supabase\)/);
  });

  it('has a case line for each of the 3 tools', () => {
    for (const name of ALL) {
      expect(dispatcher).toContain(`case '${name}':`);
    }
    expect(dispatcher).toMatch(
      /result = await runAvailabilityTool\(tool_name, args, restaurant_id, supabase, restaurantTimeZone, new Date\(\)\);/,
    );
  });
});
