import { describe, it, expect } from 'vitest';
import { getTools, WRITE_TOOLS } from '../../supabase/functions/_shared/tools-registry';
import { WRITE_TOOL_NAMES, isWriteTool } from '../../supabase/functions/_shared/aiWriteTools';
import {
  SCHEDULE_WRITE_TOOL_NAMES as DEF_SCHEDULE_WRITE_TOOL_NAMES,
} from '../../supabase/functions/_shared/mcpScheduleWriteToolDefs';
import { WEB_WRITE_TOOL_NAMES as DEF_WEB_WRITE_TOOL_NAMES } from '../../supabase/functions/_shared/mcpWebToolDefs';
import {
  SCHEDULE_WRITE_TOOL_NAMES,
  WEB_WRITE_TOOL_NAMES,
} from '../../supabase/functions/_shared/writeToolNames';

/**
 * The owner registry tools that take a `confirmed` argument. These tools
 * change data. The in-app chat gets all of them, so no tool is left out.
 */
function toolsWithConfirmed(): string[] {
  return getTools('', 'owner')
    .filter((tool) => {
      const properties = (tool.parameters as { properties?: Record<string, unknown> })?.properties ?? {};
      return Object.prototype.hasOwnProperty.call(properties, 'confirmed');
    })
    .map((tool) => tool.name)
    .sort();
}

describe('aiWriteTools', () => {
  it('lists each registry tool that has a confirmed property', () => {
    for (const name of toolsWithConfirmed()) {
      expect(WRITE_TOOL_NAMES).toContain(name);
    }
  });

  it('lists only registry tools that have a confirmed property', () => {
    const confirmable = toolsWithConfirmed();
    for (const name of WRITE_TOOL_NAMES) {
      expect(confirmable).toContain(name);
    }
  });

  it('equals the owner registry tools that have a confirmed property', () => {
    expect([...WRITE_TOOL_NAMES].sort()).toEqual(toolsWithConfirmed());
  });

  it('holds the 9 chat writes, the 3 shift writes and the 15 web writes', () => {
    expect(WRITE_TOOL_NAMES).toHaveLength(27);
    for (const name of [...SCHEDULE_WRITE_TOOL_NAMES, ...WEB_WRITE_TOOL_NAMES]) {
      expect(WRITE_TOOL_NAMES).toContain(name);
    }
  });

  it('is the same list as the registry WRITE_TOOLS, so the 2 lists cannot drift', () => {
    expect(WRITE_TOOLS).toBe(WRITE_TOOL_NAMES);
  });

  it('has no duplicate names', () => {
    expect(new Set(WRITE_TOOL_NAMES).size).toBe(WRITE_TOOL_NAMES.length);
  });

  it('the def modules re-export the lists of writeToolNames', () => {
    expect(DEF_SCHEDULE_WRITE_TOOL_NAMES).toBe(SCHEDULE_WRITE_TOOL_NAMES);
    expect(DEF_WEB_WRITE_TOOL_NAMES).toBe(WEB_WRITE_TOOL_NAMES);
    expect([...SCHEDULE_WRITE_TOOL_NAMES].sort()).toEqual(['create_shift', 'delete_shift', 'update_shift']);
    expect(WEB_WRITE_TOOL_NAMES).toHaveLength(15);
  });

  it('isWriteTool is true only for a write tool', () => {
    expect(isWriteTool('batch_categorize_transactions')).toBe(true);
    expect(isWriteTool('create_categorization_rule')).toBe(true);
    expect(isWriteTool('update_shift')).toBe(true);
    expect(isWriteTool('allocate_tips')).toBe(true);
    expect(isWriteTool('simulate_schedule_change')).toBe(false);
    expect(isWriteTool('get_item_sales')).toBe(false);
    expect(isWriteTool('get_kpis')).toBe(false);
    expect(isWriteTool('toString')).toBe(false);
    expect(isWriteTool('')).toBe(false);
  });
});
