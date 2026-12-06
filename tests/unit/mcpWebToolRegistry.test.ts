import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { getTools, WRITE_TOOLS, missingRequiredArgs, canUseTool } from '../../supabase/functions/_shared/tools-registry';
import { buildMcpTools } from '../../supabase/functions/_shared/mcpHandler';
import {
  WEB_TOOL_GATES,
  WEB_WRITE_TOOL_NAMES,
  gateDenial,
  isWebTool,
  webToolsForRole,
} from '../../supabase/functions/_shared/mcpWebToolDefs';
import { canUseWebTool, runWebTool } from '../../supabase/functions/_shared/mcpWebTools';
import { makeFakeSupabase } from './helpers/fakeMcpSupabase';

const RID = '11111111-1111-4111-8111-111111111111';
const ALL = Object.keys(WEB_TOOL_GATES);
const ROLE_GATED = ALL.filter((name) => 'roles' in WEB_TOOL_GATES[name]);
const CAP_GATED = ALL.filter((name) => 'capability' in WEB_TOOL_GATES[name]);

function names(role: string): string[] {
  return getTools('', role).map((tool) => tool.name);
}

const DIRECTIVE = /\b(use this|call (it|with|them)|must call|always|never|tell the user|do not)\b/i;

describe('web tool definitions', () => {
  it('gives each tool a gate and a definition', () => {
    const defined = webToolsForRole('owner').map((tool) => tool.name).sort();
    expect(defined).toEqual([...ALL].sort());
  });

  it('gives each write tool the preview, confirmed, and preview_token properties', () => {
    for (const tool of webToolsForRole('owner').filter((t) => WEB_WRITE_TOOL_NAMES.includes(t.name))) {
      const props = tool.parameters.properties as Record<string, { type?: string }>;
      expect(props.preview?.type).toBe('boolean');
      expect(props.confirmed?.type).toBe('boolean');
      expect(props.preview_token?.type).toBe('string');
    }
  });

  it('keeps the descriptions free of directive words', () => {
    for (const tool of webToolsForRole('owner')) expect(tool.description).not.toMatch(DIRECTIVE);
  });

  it('names only web tools as web write tools', () => {
    for (const name of WEB_WRITE_TOOL_NAMES) expect(isWebTool(name)).toBe(true);
    expect(isWebTool('get_kpis')).toBe(false);
    expect(isWebTool('toString')).toBe(false);
  });
});

describe('getTools and the web tools', () => {
  it.each(['owner', 'manager'])('offers every web tool to %s', (role) => {
    for (const name of ALL) expect(names(role)).toContain(name);
  });

  it.each(['staff', 'kiosk'])('offers no capability-gated web tool to %s', (role) => {
    for (const name of CAP_GATED) expect(names(role)).not.toContain(name);
  });

  it('offers a role-gated tool only to its roles', () => {
    for (const name of ROLE_GATED) {
      const gate = WEB_TOOL_GATES[name] as { roles: readonly string[] };
      for (const role of ['owner', 'manager', 'chef', 'staff', 'collaborator_accountant']) {
        expect(names(role).includes(name)).toBe(gate.roles.includes(role));
      }
    }
  });

  it('does not let canUseTool grant the tools (the router is the gate)', () => {
    for (const name of ALL) expect(canUseTool(name, 'owner')).toBe(false);
  });

  it('lists the write tools in WRITE_TOOLS and marks them destructive in the catalog', () => {
    const catalog = new Map(buildMcpTools(['owner']).map((tool) => [tool.name, tool]));
    for (const name of ALL) {
      const write = WEB_WRITE_TOOL_NAMES.includes(name);
      expect(WRITE_TOOLS.includes(name)).toBe(write);
      expect(catalog.get(name)?.annotations).toMatchObject(write ? { destructiveHint: true } : { readOnlyHint: true });
    }
  });

  it('gives each tool a unique title in the catalog', () => {
    const titles = buildMcpTools(['owner']).map((tool) => tool.annotations.title);
    expect(new Set(titles).size).toBe(titles.length);
  });

  it('names the missing required args', () => {
    expect(missingRequiredArgs('apply_week_template', {})).toEqual(['template_id', 'week_start']);
    expect(missingRequiredArgs('list_week_templates', {})).toEqual([]);
  });
});

describe('canUseWebTool', () => {
  it('checks the capability of a capability gate', async () => {
    const { supabase } = makeFakeSupabase({ caps: { 'view:scheduling': true } });
    expect(await canUseWebTool('list_week_templates', { supabase, restaurantId: RID, userRole: 'staff' })).toBe(true);
    expect(await canUseWebTool('apply_week_template', { supabase, restaurantId: RID, userRole: 'owner' })).toBe(false);
  });

  it('fails closed when the capability RPC fails', async () => {
    const { supabase } = makeFakeSupabase({
      rpc: { user_has_capability: () => ({ data: true, error: { message: 'boom' } }) },
    });
    expect(await canUseWebTool('list_week_templates', { supabase, restaurantId: RID, userRole: 'owner' })).toBe(false);
  });

  it('refuses an unknown tool', async () => {
    const { supabase } = makeFakeSupabase();
    expect(await canUseWebTool('get_kpis', { supabase, restaurantId: RID, userRole: 'owner' })).toBe(false);
  });

  it('gives the gate text of a denial', () => {
    expect(gateDenial('apply_week_template')).toEqual({ required_capability: 'edit:scheduling' });
  });
});

describe('runWebTool', () => {
  it('gives UNKNOWN_TOOL for a name outside the groups', async () => {
    const { supabase } = makeFakeSupabase();
    const ctx = { supabase, restaurantId: RID, tz: 'America/Chicago', now: new Date(), userRole: 'owner' };
    const res = await runWebTool('get_kpis', {}, ctx);
    expect(res).toMatchObject({ ok: false, error: { code: 'UNKNOWN_TOOL' } });
  });
});

describe('wiring', () => {
  const read = (path: string) => readFileSync(resolve(__dirname, '../..', path), 'utf8');

  it('gates and dispatches the web tools in ai-execute-tool', () => {
    const source = read('supabase/functions/ai-execute-tool/index.ts');
    expect(source).toMatch(/else if \(isWebTool\(tool_name\)\)\s*\{\s*\/\/[^\n]*\n\s*if \(!\(await canUseWebTool\(/);
    expect(source).toMatch(/else if \(isWebTool\(tool_name\)\)\s*\{\s*result = await runWebTool\(/);
  });

  it('keeps the web tools out of the in-app chat', () => {
    expect(read('supabase/functions/ai-chat-stream/index.ts')).toMatch(/!isWebTool\(tool\.name\)/);
  });
});
