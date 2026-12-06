# MCP tools for web-only features: plan

Design: `docs/superpowers/specs/2026-12-06-mcp-web-only-tools-design.md`.
STE-aligned. Each step is test first, then code. Each group is one commit.

## Step 0. Shared parts

1. Add `supabase/functions/_shared/mcpWebToolDefs.ts`. It holds the tool
   definitions, the names, the write names, and the gate of each tool (D3). It
   has no runtime imports, as `mcpScheduleWriteToolDefs.ts:1-10` explains.
2. Add `supabase/functions/_shared/mcpWriteFlow.ts`. It holds the preview and
   confirm flow (D2), the `updated_at` check, and the SQLSTATE map.
3. Register the definitions in `getTools`, the write names in `WRITE_TOOLS`
   (`tools-registry.ts:1016`), and one gate branch in the dispatcher
   (`ai-execute-tool/index.ts:3849`). Drop the tools from the in-app chat
   (`ai-chat-stream/index.ts:536`).
4. Tests: `tests/unit/mcpWriteFlow.test.ts`, `tests/unit/mcpWebToolRegistry.test.ts`.

## Step 1. Week templates (commit a)

1. Test `tests/unit/mcpWeekTemplateTools.test.ts`: list, get (entries with
   local times and the inactive flag), update (add, change with a new
   employee, remove, in one RPC call; bad index; stale token), apply (shifts
   to create, replace deletes, skipped inactive, merge skips, conflicts, past
   week, stale week hash, the RPC args).
2. Code `supabase/functions/_shared/mcpWeekTemplateTools.ts`.

## Step 2. Employees (commit b)

1. Migration `supabase/migrations/20261207120000_mcp_update_employee.sql`:
   `mcp_update_employee`. pgTAP `supabase/tests/mcp_update_employee.test.sql`.
2. Test `tests/unit/mcpEmployeeTools.test.ts`: status filter, rate hidden
   without `view:pay_rates`, update preview, history only on a pay change,
   default `effective_date` in the restaurant zone, stale token, status RPC
   args.
3. Code `supabase/functions/_shared/mcpEmployeeTools.ts`.

## Step 3. Time punches (commit c)

1. Migration `supabase/migrations/20261207120100_time_punch_audit_log.sql`:
   the table, RLS, and the 3 functions. pgTAP
   `supabase/tests/time_punch_audit_log.test.sql`.
2. Test `tests/unit/mcpTimePunchTools.test.ts` and
   `tests/unit/openPunchRows.test.ts`.
3. Code `supabase/functions/_shared/mcpTimePunchTools.ts`, plus
   `openPunchRows` in `supabase/functions/_shared/timePunchShifts.ts`. Wire
   `include_open` in `executeGetTimePunches`.

## Step 4. Shifts and trades (commit d)

1. Migration `supabase/migrations/20261207120200_mcp_shift_batch_rpcs.sql`:
   `mcp_swap_shifts` and `mcp_batch_update_shifts`. pgTAP
   `supabase/tests/mcp_shift_batch_rpcs.test.sql`.
2. Test `tests/unit/mcpShiftBatchTools.test.ts`: swap with no false overlap,
   batch of 50 with one token, 51 refused, duplicate id refused, trade list,
   approve and decline, `POLICY_WARNING`, stale trade.
3. Code `supabase/functions/_shared/mcpShiftBatchTools.ts`. Export the
   conflict helpers of `mcpScheduleWriteTools.ts` and give
   `simulateScheduleChange` a limit argument.

## Step 5. Reports (commit e)

1. Test `tests/unit/mcpAttendanceReports.test.ts`: each flag, a day key in the
   restaurant zone near UTC midnight, a gap per area, an open shift.
2. Code `supabase/functions/_shared/mcpAttendanceReports.ts`.

## Step 6. Housekeeping (commit f)

1. Test `tests/unit/laborBreakdownFilter.test.ts`.
2. Code `supabase/functions/_shared/laborBreakdownFilter.ts`. Wire it into
   `executeGetLaborCosts` with the `include_inactive` argument.

## Step 7. Docs and checks

1. Add each tool to `docs/CLAUDE_INTEGRATION.md`.
2. Run `npx vitest run` on the new and changed tests, `npm run typecheck`,
   and `npx eslint` on the changed files. Run the full `npx vitest run` once.

## Not in this plan

- Tip pool tools: they wait for PR 1 (`claude/easyshiftq-labor-tip-fixes-vawokz`).
- Max weekly hours on `update_employee` (design D6).
- The pgTAP files are written but not run here. Another session owns the
  local database.
