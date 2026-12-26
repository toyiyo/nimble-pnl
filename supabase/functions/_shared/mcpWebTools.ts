/**
 * The router of the web-only MCP tools: the gate check and the dispatch.
 * Design: docs/superpowers/specs/2026-12-06-mcp-web-only-tools-design.md D3.
 *
 * The dispatcher in ai-execute-tool calls `canUseWebTool` before it reads
 * data, then `runWebTool`. Each tool group is a pure module.
 */

import { hasCapability } from './tools-registry.ts';
import { gateDenial, WEB_TOOLS, type WebToolGroup } from './mcpWebToolDefs.ts';
import type { Client, ToolResult, WebToolContext } from './mcpWriteFlow.ts';
import { runWeekTemplateTool } from './mcpWeekTemplateTools.ts';
import { runEmployeeTool } from './mcpEmployeeTools.ts';
import { runTimePunchTool } from './mcpTimePunchTools.ts';
import { runShiftBatchTool } from './mcpShiftBatchTools.ts';
import { runTipTool } from './mcpTipTools.ts';
import { runAttendanceReport } from './mcpAttendanceReports.ts';
import { runItemSalesTool } from './mcpItemSalesTool.ts';
import { runJournalEntryTool } from './accounting/journalEntries.ts';

export { isWebTool, gateDenial } from './mcpWebToolDefs.ts';

type GroupRunner = (name: string, args: Record<string, unknown>, ctx: WebToolContext) => Promise<ToolResult>;

/**
 * The runner of each tool group. Each runner wraps its tools in runHandler,
 * so a `ToolFail` becomes `{ ok: false, error }`. The type needs a runner for
 * each group of WEB_TOOLS.
 */
const RUNNERS: Readonly<Record<WebToolGroup, GroupRunner>> = {
  week_template: runWeekTemplateTool,
  employee: runEmployeeTool,
  time_punch: runTimePunchTool,
  shift_batch: runShiftBatchTool,
  tip: runTipTool,
  attendance: runAttendanceReport,
  item_sales: runItemSalesTool,
  journal_entry: runJournalEntryTool,
};

type GateContext = { supabase: Client; restaurantId: string; userRole: string };

/**
 * True when the caller passes the gate of the tool. A role gate reads
 * `user_restaurants.role`. A capability gate calls `user_has_capability` and
 * fails closed.
 */
export async function canUseWebTool(name: string, ctx: GateContext): Promise<boolean> {
  const tool = Object.prototype.hasOwnProperty.call(WEB_TOOLS, name) ? WEB_TOOLS[name] : undefined;
  if (!tool) return false;
  const gate = tool.gate;
  if ('roles' in gate) return gate.roles.includes(ctx.userRole);
  return hasCapability(ctx.restaurantId, ctx.supabase, gate.capability);
}

/** The 403 body of a call that does not pass the gate. Null when the call passes. */
export async function webToolGateDenial(name: string, ctx: GateContext): Promise<Record<string, string> | null> {
  if (await canUseWebTool(name, ctx)) return null;
  return {
    code: 'TOOL_PERMISSION_DENIED',
    message: `You don't have permission to use ${name}.`,
    tool: name,
    ...gateDenial(name),
  };
}

/** Runs a web tool. The group runner turns a `ToolFail` into `{ ok: false, error }`. */
export function runWebTool(name: string, args: Record<string, unknown>, ctx: WebToolContext): Promise<ToolResult> {
  const tool = Object.prototype.hasOwnProperty.call(WEB_TOOLS, name) ? WEB_TOOLS[name] : undefined;
  if (!tool) {
    return Promise.resolve({ ok: false, error: { code: 'UNKNOWN_TOOL', message: `Unknown tool: ${name}` } });
  }
  return RUNNERS[tool.group](name, args, ctx);
}
