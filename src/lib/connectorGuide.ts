import type { Capability } from '@/lib/permissions/types';

/**
 * Who gets data from a group of tools. ai-execute-tool and the table rules make
 * the real decision. A role that can call a tool but gets no rows does not see the line.
 */
export type ConnectorGate =
  | { kind: 'roles'; roles: readonly string[] }
  | { kind: 'capability'; anyOf: readonly Capability[]; except?: readonly string[] };

export interface ConnectorToolGroup {
  text: string;
  gate: ConnectorGate;
  /** The connector tools behind the text. connectorGuide.test.ts compares them with the registry. */
  tools: readonly string[];
}

const OWNER_MANAGER: ConnectorGate = { kind: 'roles', roles: ['owner', 'manager'] };
// The rule of hasSalesViewCapability (tools-registry.ts).
const SEES_SALES: ConnectorGate = { kind: 'capability', anyOf: ['view:pos_sales', 'view:financial_statements'] };
const EDIT_SCHEDULING: ConnectorGate = { kind: 'capability', anyOf: ['edit:scheduling'] };

export const CONNECTOR_READS: readonly (ConnectorToolGroup & { question?: string })[] = [
  {
    text: 'Sales and the number of orders',
    question: 'How many orders did we have last week, and what was the average order?',
    gate: SEES_SALES,
    tools: ['get_sales_summary', 'get_daily_sales_totals', 'get_hourly_sales'],
  },
  { text: 'The sales of each menu item', gate: { kind: 'capability', anyOf: ['view:pos_sales'] }, tools: ['get_item_sales'] },
  {
    text: 'Stock',
    question: 'Which items are low on stock?',
    gate: { kind: 'capability', anyOf: ['view:inventory'] },
    tools: ['get_inventory_status', 'get_inventory_transactions'],
  },
  {
    text: 'Recipes and their cost',
    question: 'Which recipes cost the most to make?',
    gate: { kind: 'capability', anyOf: ['view:recipes'] },
    tools: ['get_recipe_analytics'],
  },
  {
    text: 'Food cost. Labor cost shows only if you can see pay, and profit only if you can also see sales',
    question: 'What was our food cost last month?',
    // canUseTool refuses get_kpis for this role.
    gate: { kind: 'capability', anyOf: ['view:inventory'], except: ['collaborator_operations_manager'] },
    tools: ['get_kpis'],
  },
  {
    text: 'Schedules, availability and labor. The cost shows only if you can see pay',
    question: 'Who works on Saturday?',
    gate: { kind: 'capability', anyOf: ['view:scheduling', 'view:payroll'] },
    tools: [
      'get_schedule_overview', 'get_scheduling_context', 'get_availability', 'find_coverage', 'get_labor_costs',
      'simulate_schedule_change', 'list_shift_templates', 'list_week_templates', 'get_week_template',
      'list_shift_trades',
    ],
  },
  {
    text: 'Profit and loss, bank transactions, bills and the categories',
    question: 'Show me the profit and loss of last month.',
    gate: OWNER_MANAGER,
    tools: [
      'get_financial_statement', 'get_financial_intelligence', 'generate_report', 'get_bank_transactions',
      'get_pending_outflows', 'get_operating_costs', 'get_monthly_trends', 'get_expense_health',
      'get_break_even_progress', 'list_categories',
    ],
  },
  {
    text: 'Employees, time punches, payroll and tips',
    question: 'Who was late this week?',
    gate: OWNER_MANAGER,
    tools: [
      'list_employees', 'get_time_punches', 'get_attendance_exceptions', 'get_coverage_gaps', 'get_payroll_summary',
      'get_tip_summary', 'get_week_change_log', 'get_pending_notifications',
    ],
  },
  { text: 'Journal entries', gate: { kind: 'capability', anyOf: ['view:transactions'] }, tools: ['list_journal_entries'] },
];

export const CONNECTOR_WRITES: readonly ConnectorToolGroup[] = [
  {
    text: 'Shifts, shift templates and week templates',
    gate: EDIT_SCHEDULING,
    tools: [
      'create_shift', 'update_shift', 'delete_shift', 'swap_shifts', 'batch_update_shifts',
      'create_shift_template', 'update_shift_template', 'delete_shift_template',
      'update_week_template', 'apply_week_template',
    ],
  },
  {
    text: 'Availability and shift trades',
    gate: EDIT_SCHEDULING,
    tools: ['update_availability', 'add_availability_exception', 'approve_shift_trade', 'decline_shift_trade', 'cancel_shift_trade'],
  },
  { text: 'The schedule of a week, when you publish it', gate: OWNER_MANAGER, tools: ['publish_week'] },
  {
    text: 'Employees and time punches',
    gate: OWNER_MANAGER,
    tools: ['update_employee', 'set_employee_status', 'create_time_punch', 'update_time_punch', 'delete_time_punch'],
  },
  {
    text: 'Tips',
    gate: { kind: 'capability', anyOf: ['edit:tips'] },
    tools: ['set_tip_pool_participants', 'allocate_tips', 'reopen_tip_split'],
  },
  {
    text: 'The categories of bank transactions and sales, and their rules',
    gate: OWNER_MANAGER,
    tools: ['batch_categorize_transactions', 'batch_categorize_pos_sales', 'create_categorization_rule'],
  },
  {
    text: 'Journal entries',
    gate: { kind: 'capability', anyOf: ['edit:transactions'] },
    tools: ['create_journal_entry'],
  },
];

export function forRole<T extends ConnectorToolGroup>(
  groups: readonly T[],
  role: string | null,
  hasCapability: (capability: Capability) => boolean,
): T[] {
  if (!role) return [];
  return groups.filter(({ gate }) => {
    if (gate.kind === 'roles') return gate.roles.includes(role);
    return !gate.except?.includes(role) && gate.anyOf.some(hasCapability);
  });
}

export interface AssistantGuide {
  id: 'claude' | 'chatgpt';
  name: string;
  /** What to know before the first step. */
  before: readonly string[];
  /** **Bold** marks a name on the screen. */
  steps: readonly string[];
  link: { label: string; href: string };
  disconnect: string;
}

/** The day of the last check of the steps. The page shows it. */
export const GUIDES_CHECKED_ON = 'December 31, 2026';

/**
 * The steps come from the official help of each product. The sources are in
 * docs/CLAUDE_INTEGRATION.md. Read them again before a change, then change
 * GUIDES_CHECKED_ON and the help article use-claude-or-chatgpt.md too.
 */
export const ASSISTANT_GUIDES: readonly AssistantGuide[] = [
  {
    id: 'claude',
    name: 'Claude',
    before: [
      'The Free plan of Claude permits one custom connector.',
      'On a Team or Enterprise plan, an owner of the Claude account adds the connector first, in **Organization settings**, then **Connectors**. Each person then opens the page of step 1 and selects **Connect**.',
    ],
    link: { label: 'Open the connectors page of Claude', href: 'https://claude.ai/customize/connectors' },
    steps: [
      'Open the connectors page of Claude and sign in.',
      'Select **Add**. Then select **Custom**, then **Web**. If you see **Add custom connector**, select it.',
      'Enter the name EasyShiftHQ and paste the address. Select **Continue**.',
      'If Claude shows a choice of sign-in, select **OAuth**. If it asks for an OAuth client, select the automatic registration.',
      'Select **Add**. If you then see **Connect**, select it.',
      'Sign in to EasyShiftHQ on the page that opens. Then select **Allow**.',
      'Start a chat. Select **+**, then **Connectors**, and turn on EasyShiftHQ.',
    ],
    disconnect: 'In Claude, open the connectors page. Open the three-dot menu of EasyShiftHQ and select **Remove**.',
  },
  {
    id: 'chatgpt',
    name: 'ChatGPT',
    before: [
      'Use a web browser. The ChatGPT app on a phone cannot add a connector.',
      'OpenAI offers this for ChatGPT Business, Enterprise and Edu. Its help pages do not say if Free, Go, Plus and Pro have it.',
      'On a Business plan, only an admin or an owner of the ChatGPT workspace can do these steps.',
    ],
    link: { label: 'Open the plugins page of ChatGPT', href: 'https://chatgpt.com/plugins' },
    steps: [
      'Open the plugins page of ChatGPT and sign in.',
      'Select the plus button, then **Add custom MCP server**. If you do not see it, your plan or your workspace does not permit it.',
      'Enter the name EasyShiftHQ. Below **Connection**, paste the address into **Server URL**.',
      'For the authentication, select **OAuth**.',
      'Read the warning and select **I understand and want to continue**. Then select **Create as a plugin**.',
      'When the EasyShiftHQ page opens, sign in and select **Allow**.',
      'Install the plugin. Start a new chat, type @ and select EasyShiftHQ.',
    ],
    disconnect: 'In ChatGPT, open **Settings**, then **Plugins**, and disconnect EasyShiftHQ.',
  },
];
