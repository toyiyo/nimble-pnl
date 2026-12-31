import { PRODUCTION_SUPABASE_URL, SUPABASE_URL } from '@/integrations/supabase/client';
import type { Capability } from '@/lib/permissions/types';

/**
 * Production uses the EasyShiftHQ domain: Vercel proxies /mcp to the mcp edge
 * function (vercel.json). Other environments use the function URL directly.
 */
export const CONNECTOR_PUBLIC_URL = 'https://app.easyshifthq.com/mcp';
export const CONNECTOR_URL =
  SUPABASE_URL === PRODUCTION_SUPABASE_URL ? CONNECTOR_PUBLIC_URL : `${SUPABASE_URL}/functions/v1/mcp`;

/** Who can use a group of tools. ai-execute-tool makes the real decision. */
export type ConnectorGate =
  | { kind: 'all'; except?: readonly string[] }
  | { kind: 'roles'; roles: readonly string[] }
  | { kind: 'capability'; anyOf: readonly Capability[] };

export interface ConnectorToolGroup {
  text: string;
  gate: ConnectorGate;
  /** The connector tools behind the text. connectorGuide.test.ts compares them with the registry. */
  tools: readonly string[];
}

const OWNER_MANAGER: ConnectorGate = { kind: 'roles', roles: ['owner', 'manager'] };
const EDIT_SCHEDULING: ConnectorGate = { kind: 'capability', anyOf: ['edit:scheduling'] };

export const CONNECTOR_READS: readonly (ConnectorToolGroup & { question: string })[] = [
  {
    text: 'Sales and the number of orders',
    question: 'How many orders did we have last week, and what was the average order?',
    gate: { kind: 'all' },
    tools: ['get_sales_summary', 'get_daily_sales_totals'],
  },
  {
    text: 'Stock and recipes',
    question: 'Which items are low on stock?',
    gate: { kind: 'all' },
    tools: ['get_inventory_status', 'get_recipe_analytics'],
  },
  {
    text: 'Food cost, labor cost and prime cost',
    question: 'What was our prime cost last month?',
    // get_kpis is not for this role (canUseTool).
    gate: { kind: 'all', except: ['collaborator_operations_manager'] },
    tools: ['get_kpis'],
  },
  {
    text: 'Schedules and the cost of labor',
    question: 'Who works on Saturday?',
    gate: { kind: 'capability', anyOf: ['view:scheduling', 'view:payroll'] },
    tools: ['get_schedule_overview', 'get_labor_costs'],
  },
  {
    text: 'Profit and loss, bank transactions, payroll and tips',
    question: 'Show me the profit and loss of last month.',
    gate: OWNER_MANAGER,
    tools: ['get_financial_statement', 'get_bank_transactions', 'get_payroll_summary', 'get_tip_summary'],
  },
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
    if (gate.kind === 'all') return !gate.except?.includes(role);
    if (gate.kind === 'roles') return gate.roles.includes(role);
    return gate.anyOf.some(hasCapability);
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

/**
 * The steps come from the official help of each product, read on 2026-12-31.
 * The sources are in docs/CLAUDE_INTEGRATION.md. Read them again before a change.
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
