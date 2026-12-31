import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

import { helpArticles } from '@/lib/helpContent';
import { buildMcpTools } from '../../supabase/functions/_shared/mcpHandler';
import { isMcpOnlyTool } from '../../supabase/functions/_shared/mcpScheduleWriteToolDefs';
import { isWebTool } from '../../supabase/functions/_shared/mcpWebToolDefs';

/**
 * The Chef Assistant is deleted. The connector for Claude and ChatGPT stays.
 * The tables ai_chat_sessions and ai_chat_messages stay too, so the generated
 * database types still name them.
 */
const root = resolve(__dirname, '../..');
const read = (path: string) => readFileSync(resolve(root, path), 'utf8');

const GENERATED_TYPES = ['src/integrations/supabase/types.ts', 'src/types/supabase.ts'];

describe('the Chef Assistant is deleted', () => {
  it.each([
    'src/components/ai-chat',
    'supabase/functions/ai-chat-stream',
    'src/content/help/settings-and-integrations/ai-chef-assistant.md',
  ])('%s does not exist', (path) => {
    expect(existsSync(resolve(root, path))).toBe(false);
  });

  it('no file of the app or of the edge functions names it', () => {
    const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', 'src', 'supabase/functions', 'supabase/config.toml'], { cwd: root, encoding: 'utf8' })
      .split('\n')
      .filter((path) => path && !GENERATED_TYPES.includes(path) && existsSync(resolve(root, path)));
    expect(files.length).toBeGreaterThan(500);
    const name = /chef[ -]?assistant|ai[-_ ]?assistant|ai-chat|AiChat|ai_chat|in-app assistant/i;
    // "AI assistants" is the group name of Claude and ChatGPT.
    const hits = files.filter((path) => name.test(read(path).replace(/AI assistants/g, '')));
    expect(hits).toEqual([]);
  }, 20_000);

  it('the deploy config has no entry for it', () => {
    expect(read('supabase/config.toml')).not.toContain('ai-chat-stream');
    expect(read('supabase/config.toml')).toContain('[functions.ai-execute-tool]');
    expect(read('supabase/config.toml')).toContain('[functions.mcp]');
  });

  it('no help article links to it', () => {
    const hits = helpArticles.filter((a) => a.related.includes('ai-chef-assistant') || a.body.includes('ai-chef-assistant'));
    expect(hits.map((a) => a.slug)).toEqual([]);
  });
});

describe('the connector keeps each tool', () => {
  // The names on main before the delete of the assistant. Add a new tool here.
  const OWNER_TOOLS = [
    'add_availability_exception', 'allocate_tips', 'apply_week_template', 'approve_shift_trade',
    'batch_categorize_pos_sales', 'batch_categorize_transactions', 'batch_update_shifts', 'cancel_shift_trade',
    'create_categorization_rule', 'create_journal_entry', 'create_shift', 'create_shift_template',
    'create_time_punch', 'decline_shift_trade', 'delete_shift', 'delete_shift_template', 'delete_time_punch',
    'find_coverage', 'generate_report', 'get_attendance_exceptions', 'get_availability', 'get_bank_transactions',
    'get_break_even_progress', 'get_coverage_gaps', 'get_daily_sales_totals', 'get_expense_health',
    'get_financial_intelligence', 'get_financial_statement', 'get_hourly_sales', 'get_inventory_status',
    'get_inventory_transactions', 'get_item_sales', 'get_kpis', 'get_labor_costs', 'get_monthly_trends',
    'get_operating_costs', 'get_payroll_summary', 'get_pending_notifications', 'get_pending_outflows',
    'get_recipe_analytics', 'get_sales_summary', 'get_schedule_overview', 'get_scheduling_context',
    'get_time_punches', 'get_tip_summary', 'get_week_change_log', 'get_week_template', 'list_categories',
    'list_employees', 'list_journal_entries', 'list_restaurants', 'list_shift_templates', 'list_shift_trades',
    'list_week_templates', 'publish_week', 'reopen_tip_split', 'set_employee_status', 'set_tip_pool_participants',
    'simulate_schedule_change', 'swap_shifts', 'update_availability', 'update_employee', 'update_shift',
    'update_shift_template', 'update_time_punch', 'update_week_template',
  ];

  it('offers the same tools to an owner', () => {
    expect(buildMcpTools(['owner']).map((t) => t.name).sort()).toEqual(OWNER_TOOLS);
  });

  it('dispatches each data tool in ai-execute-tool', () => {
    const source = read('supabase/functions/ai-execute-tool/index.ts');
    const missing = OWNER_TOOLS.filter((name) =>
      name !== 'list_restaurants' && // The mcp function answers this one.
      !isWebTool(name) && !isMcpOnlyTool(name) && !source.includes(`case '${name}':`));
    expect(missing).toEqual([]);
  });

  it('marks each tool that takes a confirm as a write tool, and no other tool', () => {
    for (const tool of buildMcpTools(['owner'])) {
      const takesConfirm = 'confirmed' in tool.inputSchema.properties;
      expect(tool.annotations.readOnlyHint, tool.name).toBe(!takesConfirm);
    }
  });
});
