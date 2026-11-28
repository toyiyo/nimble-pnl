import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  getTools,
  WRITE_TOOLS,
  missingRequiredArgs,
  canUseTool,
} from '../../supabase/functions/_shared/tools-registry';
import { WRITE_TOOL_NAMES } from '../../supabase/functions/_shared/aiWriteTools';
import { buildMcpTools } from '../../supabase/functions/_shared/mcpHandler';
import {
  SHIFT_TEMPLATE_TOOLS,
  SHIFT_TEMPLATE_TOOL_DEFINITIONS,
} from '../../supabase/functions/_shared/shiftTemplateToolDefs';

const ALL = ['list_shift_templates', 'create_shift_template', 'update_shift_template', 'delete_shift_template'];
const WRITES = ['create_shift_template', 'update_shift_template', 'delete_shift_template'];

function names(role: string): string[] {
  return getTools('', role).map((tool) => tool.name);
}

describe('shift template tool definitions', () => {
  it('exports the 4 tool names in SHIFT_TEMPLATE_TOOLS', () => {
    expect([...SHIFT_TEMPLATE_TOOLS].sort()).toEqual([...ALL].sort());
    expect(SHIFT_TEMPLATE_TOOL_DEFINITIONS.map((tool) => tool.name).sort()).toEqual([...ALL].sort());
  });

  it('gives each write tool the preview, confirmed, and preview_token properties', () => {
    for (const tool of SHIFT_TEMPLATE_TOOL_DEFINITIONS.filter((t) => WRITES.includes(t.name))) {
      const props = tool.parameters.properties as Record<string, { type?: string }>;
      expect(props.preview?.type).toBe('boolean');
      expect(props.confirmed?.type).toBe('boolean');
      expect(props.preview_token?.type).toBe('string');
    }
  });

  it('requires the batch argument of each write tool and mode for delete', () => {
    const byName = new Map(SHIFT_TEMPLATE_TOOL_DEFINITIONS.map((tool) => [tool.name, tool]));
    expect(byName.get('create_shift_template')!.parameters.required).toEqual(['templates']);
    expect(byName.get('update_shift_template')!.parameters.required).toEqual(['updates']);
    expect(byName.get('delete_shift_template')!.parameters.required).toEqual(['template_ids', 'mode']);
    expect(byName.get('list_shift_templates')!.parameters.required ?? []).toEqual([]);
  });
});

describe('getTools and the shift template tools', () => {
  it.each(['owner', 'manager', 'chef', 'collaborator_operations_manager'])('offers the 4 tools to %s', (role) => {
    for (const name of ALL) expect(names(role)).toContain(name);
  });

  it.each(['staff', 'kiosk'])('does not offer the tools to %s', (role) => {
    for (const name of ALL) expect(names(role)).not.toContain(name);
  });

  it('keeps the tools when hasSchedulingOrPayroll is false (the module checks capability)', () => {
    const list = getTools('', 'manager', { hasSchedulingOrPayroll: false }).map((tool) => tool.name);
    for (const name of ALL) expect(list).toContain(name);
  });

  it('does not let canUseTool grant the tools (the module is the gate)', () => {
    for (const name of ALL) expect(canUseTool(name, 'owner')).toBe(false);
  });
});

describe('write lists', () => {
  it('lists the 3 write tools in WRITE_TOOLS and WRITE_TOOL_NAMES, not the list tool', () => {
    for (const name of WRITES) {
      expect(WRITE_TOOLS).toContain(name);
      expect(WRITE_TOOL_NAMES).toContain(name);
    }
    expect(WRITE_TOOLS).not.toContain('list_shift_templates');
    expect(WRITE_TOOL_NAMES).not.toContain('list_shift_templates');
  });

  it('marks the write tools destructive in the MCP catalog and the list tool read-only', () => {
    const catalog = new Map(buildMcpTools(['manager']).map((tool) => [tool.name, tool]));
    for (const name of WRITES) {
      expect(catalog.get(name)?.annotations).toMatchObject({ destructiveHint: true, readOnlyHint: false });
    }
    expect(catalog.get('list_shift_templates')?.annotations).toMatchObject({ readOnlyHint: true });
  });
});

describe('missingRequiredArgs for the shift template tools', () => {
  it('names the missing batch arguments', () => {
    expect(missingRequiredArgs('create_shift_template', {})).toEqual(['templates']);
    expect(missingRequiredArgs('create_shift_template', { templates: [] })).toEqual(['templates']);
    expect(missingRequiredArgs('update_shift_template', {})).toEqual(['updates']);
    expect(missingRequiredArgs('delete_shift_template', { template_ids: ['a'] })).toEqual(['mode']);
    expect(missingRequiredArgs('delete_shift_template', { template_ids: ['a'], mode: 'hide' })).toEqual([]);
    expect(missingRequiredArgs('list_shift_templates', {})).toEqual([]);
  });
});

describe('ai-execute-tool routes the shift template tools', () => {
  const source = readFileSync(
    resolve(__dirname, '../..', 'supabase/functions/ai-execute-tool/index.ts'),
    'utf8',
  );

  it('imports runShiftTemplateTool and SHIFT_TEMPLATE_TOOLS', () => {
    expect(source).toMatch(/import\s*\{[^}]*runShiftTemplateTool[^}]*\}\s*from\s*['"]\.\.\/_shared\/mcpShiftTemplateTools\.ts['"]/);
    expect(source).toMatch(/import\s*\{[^}]*SHIFT_TEMPLATE_TOOLS[^}]*\}\s*from\s*['"]\.\.\/_shared\/shiftTemplateToolDefs\.ts['"]/);
  });

  it('has a case for each tool that calls runShiftTemplateTool', () => {
    for (const name of ALL) expect(source).toContain(`case '${name}':`);
    expect(source).toMatch(/runShiftTemplateTool\(\s*tool_name,\s*args,\s*restaurant_id,\s*supabase,\s*restaurantTimeZone/);
  });

  it('skips canUseTool for the shift template tools', () => {
    expect(source).toMatch(/isShiftTemplateTool\(tool_name\)[\s\S]{0,200}else if \(!canUseTool\(tool_name/);
  });
});
