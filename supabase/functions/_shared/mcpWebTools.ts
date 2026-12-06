/**
 * The router of the web-only MCP tools: the gate check and the dispatch.
 * Design: docs/superpowers/specs/2026-12-06-mcp-web-only-tools-design.md D3.
 *
 * The dispatcher in ai-execute-tool calls `canUseWebTool` before it reads
 * data, then `runWebTool`. Each tool group is a pure module.
 */

import { hasCapability } from './tools-registry.ts';
import { WEB_TOOL_GATES } from './mcpWebToolDefs.ts';
import { runHandler, type Client, type ToolResult, type WebToolContext } from './mcpWriteFlow.ts';
import { runWeekTemplateTool } from './mcpWeekTemplateTools.ts';
import { runEmployeeTool } from './mcpEmployeeTools.ts';
import { runTimePunchTool } from './mcpTimePunchTools.ts';
import { runShiftBatchTool } from './mcpShiftBatchTools.ts';
import { runTipTool } from './mcpTipTools.ts';
import { runAttendanceReport } from './mcpAttendanceReports.ts';

export { isWebTool, gateDenial } from './mcpWebToolDefs.ts';

type GroupRunner = (name: string, args: Record<string, unknown>, ctx: WebToolContext) => Promise<ToolResult>;

const GROUPS: { names: readonly string[]; run: GroupRunner }[] = [
  {
    names: ['list_week_templates', 'get_week_template', 'update_week_template', 'apply_week_template'],
    run: runWeekTemplateTool,
  },
  { names: ['list_employees', 'update_employee', 'set_employee_status'], run: runEmployeeTool },
  { names: ['create_time_punch', 'update_time_punch', 'delete_time_punch'], run: runTimePunchTool },
  {
    names: ['swap_shifts', 'batch_update_shifts', 'list_shift_trades', 'approve_shift_trade', 'decline_shift_trade'],
    run: runShiftBatchTool,
  },
  { names: ['set_tip_pool_participants', 'allocate_tips', 'reopen_tip_split'], run: runTipTool },
  { names: ['get_attendance_exceptions', 'get_coverage_gaps'], run: runAttendanceReport },
];

/**
 * True when the caller passes the gate of the tool. A role gate reads
 * `user_restaurants.role`. A capability gate calls `user_has_capability` and
 * fails closed.
 */
export async function canUseWebTool(
  name: string,
  ctx: { supabase: Client; restaurantId: string; userRole: string },
): Promise<boolean> {
  const gate = WEB_TOOL_GATES[name];
  if (!gate) return false;
  if ('roles' in gate) return gate.roles.includes(ctx.userRole);
  return hasCapability(ctx.restaurantId, ctx.supabase, gate.capability);
}

/** Runs a web tool. A `ToolFail` of the handler becomes `{ ok: false, error }`. */
export function runWebTool(name: string, args: Record<string, unknown>, ctx: WebToolContext): Promise<ToolResult> {
  const group = GROUPS.find((g) => g.names.includes(name));
  if (!group) {
    return Promise.resolve({ ok: false, error: { code: 'UNKNOWN_TOOL', message: `Unknown tool: ${name}` } });
  }
  return runHandler(() => group.run(name, args, ctx));
}
