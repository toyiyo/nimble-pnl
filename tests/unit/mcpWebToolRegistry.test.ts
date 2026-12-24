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
import { canUseWebTool, runWebTool, webToolGateDenial } from '../../supabase/functions/_shared/mcpWebTools';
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

  it.each([
    ['owner', true],
    ['manager', true],
    ['operations_manager', false],
    ['chef', false],
    ['staff', false],
  ])('applies the role gate of list_employees to the %s role', async (role, allowed) => {
    // The role gate reads only the role: every capability is true here.
    const { supabase } = makeFakeSupabase({ caps: { 'view:employees': true, 'manage:employees': true } });
    expect(await canUseWebTool('list_employees', { supabase, restaurantId: RID, userRole: role })).toBe(allowed);
  });

  it('gives the gate text of a denial', () => {
    expect(gateDenial('apply_week_template')).toEqual({ required_capability: 'edit:scheduling' });
  });
});

describe('webToolGateDenial', () => {
  it('gives no denial to an allowed role', async () => {
    const { supabase } = makeFakeSupabase();
    expect(await webToolGateDenial('update_employee', { supabase, restaurantId: RID, userRole: 'manager' })).toBeNull();
  });

  it('gives the 403 body to a refused role', async () => {
    const { supabase } = makeFakeSupabase();
    expect(await webToolGateDenial('delete_time_punch', { supabase, restaurantId: RID, userRole: 'chef' })).toEqual({
      code: 'TOOL_PERMISSION_DENIED',
      message: "You don't have permission to use delete_time_punch.",
      tool: 'delete_time_punch',
      required_role: 'owner or manager',
    });
  });

  it('gives the 403 body to a caller with no capability', async () => {
    const { supabase } = makeFakeSupabase({ caps: { 'view:scheduling': true } });
    expect(await webToolGateDenial('swap_shifts', { supabase, restaurantId: RID, userRole: 'owner' })).toEqual({
      code: 'TOOL_PERMISSION_DENIED',
      message: "You don't have permission to use swap_shifts.",
      tool: 'swap_shifts',
      required_capability: 'edit:scheduling',
    });
  });

  it('gives no denial to a caller with the capability', async () => {
    const { supabase } = makeFakeSupabase({ caps: { 'edit:tips': true } });
    expect(await webToolGateDenial('allocate_tips', { supabase, restaurantId: RID, userRole: 'chef' })).toBeNull();
  });
});

describe('runWebTool', () => {
  it.each(ALL)('gives %s to a runner', async (name) => {
    const { supabase } = makeFakeSupabase();
    const ctx = { supabase, restaurantId: RID, tz: 'America/Chicago', now: new Date('2026-12-06T18:00:00Z'), userRole: 'owner', userId: 'user-1' };
    const res = await runWebTool(name, {}, ctx);
    expect(res.ok === false ? res.error.code : 'ok').not.toBe('UNKNOWN_TOOL');
  });

  it('gives UNKNOWN_TOOL for a name outside the groups', async () => {
    const { supabase } = makeFakeSupabase();
    const ctx = { supabase, restaurantId: RID, tz: 'America/Chicago', now: new Date(), userRole: 'owner', userId: 'user-1' };
    const res = await runWebTool('get_kpis', {}, ctx);
    expect(res).toMatchObject({ ok: false, error: { code: 'UNKNOWN_TOOL' } });
  });
});

describe('wiring', () => {
  const read = (path: string) => readFileSync(resolve(__dirname, '../..', path), 'utf8');

  it('gates and dispatches the web tools in ai-execute-tool', () => {
    const source = read('supabase/functions/ai-execute-tool/index.ts');
    expect(source).toMatch(/else if \(isWebTool\(tool_name\)\)\s*\{\s*\/\/[^\n]*\n\s*const denial = await webToolGateDenial\(tool_name,[^;]*;\s*if \(denial\) return toolErrorResponse\(403, denial\);/);
    expect(source).toMatch(/else if \(isWebTool\(tool_name\)\)\s*\{\s*result = await runWebTool\(/);
  });

  it('gives the web tools to the in-app chat through the capability filter', () => {
    const src = read('supabase/functions/ai-chat-stream/index.ts');
    expect(src).not.toMatch(/isWebTool/);
    expect(src).toMatch(/filterToolsByCapabilities\(/);
  });
});

describe('get_item_sales (design D4)', () => {
  const ctx = (supabase: ReturnType<typeof makeFakeSupabase>['supabase'], userRole: string) => ({
    supabase,
    restaurantId: RID,
    userRole,
  });

  it('is a read-only web tool with the view:pos_sales gate', () => {
    expect(isWebTool('get_item_sales')).toBe(true);
    expect(WEB_TOOL_GATES.get_item_sales).toEqual({ capability: 'view:pos_sales' });
    expect(WEB_WRITE_TOOL_NAMES).not.toContain('get_item_sales');
    expect(gateDenial('get_item_sales')).toEqual({ required_capability: 'view:pos_sales' });
  });

  it.each(['owner', 'manager', 'chef'])('offers the tool to %s', (role) => {
    expect(names(role)).toContain('get_item_sales');
  });

  it.each(['staff', 'kiosk'])('does not offer the tool to %s', (role) => {
    expect(names(role)).not.toContain('get_item_sales');
  });

  it('gives the tool the title "Get item sales" and a read-only hint', () => {
    const tool = buildMcpTools(['owner']).find((t) => t.name === 'get_item_sales');
    expect(tool?.annotations).toMatchObject({ title: 'Get item sales', readOnlyHint: true });
  });

  it('requires start_date and end_date', () => {
    expect(missingRequiredArgs('get_item_sales', {})).toEqual(['start_date', 'end_date']);
  });

  it('denies a caller without view:pos_sales', async () => {
    const { supabase } = makeFakeSupabase({ caps: { 'view:scheduling': true } });
    expect(await canUseWebTool('get_item_sales', ctx(supabase, 'owner'))).toBe(false);
    expect(await webToolGateDenial('get_item_sales', ctx(supabase, 'owner'))).toEqual({
      code: 'TOOL_PERMISSION_DENIED',
      message: "You don't have permission to use get_item_sales.",
      tool: 'get_item_sales',
      required_capability: 'view:pos_sales',
    });
  });

  it('allows a caller with view:pos_sales', async () => {
    const { supabase } = makeFakeSupabase({ caps: { 'view:pos_sales': true } });
    expect(await canUseWebTool('get_item_sales', ctx(supabase, 'chef'))).toBe(true);
  });

  it('sends the call to the item_sales runner', async () => {
    const { supabase, recorded } = makeFakeSupabase({
      rpc: { get_item_sales: () => ({ data: { rows: [], total_rows: 0, totals: {}, sources: [] }, error: null }) },
    });
    const res = await runWebTool(
      'get_item_sales',
      { start_date: '2026-12-01', end_date: '2026-12-07' },
      { ...ctx(supabase, 'owner'), tz: 'America/Chicago', now: new Date('2026-12-08T18:00:00Z'), userId: 'user-1' },
    );
    expect(res.ok).toBe(true);
    expect(recorded.rpcs.map((r) => r.name)).toContain('get_item_sales');
  });
});

describe('cancel_shift_trade registry (shift trade gaps D9)', () => {
  it('is a write tool with the edit:scheduling gate in the shift_batch group', () => {
    expect(WEB_WRITE_TOOL_NAMES).toContain('cancel_shift_trade');
    expect(WEB_TOOL_GATES.cancel_shift_trade).toBe(WEB_TOOL_GATES.decline_shift_trade);
    expect(WRITE_TOOLS).toContain('cancel_shift_trade');
  });
});
