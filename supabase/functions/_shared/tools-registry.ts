// Tools Registry - Defines available tools for the AI agent

import { PAY_HIDDEN_TOOL_HINT } from './payHidden.ts';
import { SALES_HIDDEN_TOOL_HINT } from './salesHidden.ts';
import { AVAILABILITY_TOOL_DEFINITIONS, AVAILABILITY_WRITE_TOOLS } from './mcpAvailabilityTools.ts';
import { MAX_CONSECUTIVE_DAYS } from './schedule-validator.ts';
import { MIN_REST_HOURS } from './shiftWarnings.ts';
import { SHIFT_TEMPLATE_TOOL_DEFINITIONS, SHIFT_TEMPLATE_WRITE_TOOLS } from './shiftTemplateToolDefs.ts';
import { PUBLISH_TOOL_DEFINITIONS, PUBLISH_TOOL_NAMES, PUBLISH_WRITE_TOOL_NAMES } from './publishToolDefinitions.ts';
import { SCHEDULE_WRITE_TOOL_DEFINITIONS, SCHEDULE_WRITE_TOOL_NAMES } from './mcpScheduleWriteToolDefs.ts';
import { WEB_WRITE_TOOL_NAMES, webToolsForRole } from './mcpWebToolDefs.ts';

export interface ToolDefinition {
  name: string;
  description: string;
  parameters: {
    type: 'object';
    properties: Record<string, unknown>;
    required?: string[];
  };
}

/**
 * Get available tools based on restaurant and user permissions
 * @param restaurantId The restaurant ID for scoping
 * @param userRole User's role (owner, manager, viewer)
 * @param options.hasSchedulingOrPayroll Result of hasSchedulingOrPayrollCapability.
 *   When it is false, getTools omits the capability-gated tools, because the
 *   dispatcher denies them. When it is undefined, the capability has no effect.
 * @param options.hasEditScheduling Result of hasEditSchedulingCapability.
 *   When it is false, getTools omits the availability write tools.
 * @returns Array of tool definitions
 */
export function getTools(
  restaurantId: string,
  userRole: string = 'viewer',
  options: { hasSchedulingOrPayroll?: boolean; hasEditScheduling?: boolean } = {}
): ToolDefinition[] {
  const tools: ToolDefinition[] = [
    // Navigation tools - available to all users
    {
      name: 'navigate',
      description: 'Navigate to a specific section of the application.',
      parameters: {
        type: 'object',
        properties: {
          section: {
            type: 'string',
            enum: [
              'dashboard',
              'inventory',
              'recipes',
              'pos-sales',
              'banking',
              'transactions',
              'accounting',
              'financial-statements',
              'financial-intelligence',
              'reports',
              'integrations',
              'team',
              'settings'
            ],
            description: 'The section to navigate to'
          },
          entity_id: {
            type: 'string',
            description: 'Optional ID of a specific entity (e.g., product ID, recipe ID)'
          }
        },
        required: ['section']
      }
    },
    
    // KPI/Metrics tools - available to all users
    {
      name: 'get_kpis',
      description: `Get key performance indicators for the restaurant. Returns comprehensive metrics including revenue, COGS (Cost of Goods Sold / Food Cost), labor cost, prime cost, margins, profitability, and inventory value. revenue.order_count is the number of orders. revenue.line_item_count is the number of lines on these orders. Covers costs, profitability, and financial performance. ${PAY_HIDDEN_TOOL_HINT} ${SALES_HIDDEN_TOOL_HINT}`,
      parameters: {
        type: 'object',
        properties: {
          period: {
            type: 'string',
            enum: ['today', 'yesterday', 'week', 'last_week', 'month', 'last_month', 'quarter', 'year', 'custom'],
            description: 'The time period for the KPIs'
          },
          start_date: {
            type: 'string',
            format: 'date',
            description: 'Start date for custom period (YYYY-MM-DD)'
          },
          end_date: {
            type: 'string',
            format: 'date',
            description: 'End date for custom period (YYYY-MM-DD)'
          }
        },
        required: ['period']
      }
    },

    // Inventory queries - available to all users
    {
      name: 'get_inventory_status',
      description: 'Get current inventory status including low stock items, total value, and recent changes',
      parameters: {
        type: 'object',
        properties: {
          include_low_stock: {
            type: 'boolean',
            description: 'Include items with low stock',
            default: true
          },
          category: {
            type: 'string',
            description: 'Optional category to filter by'
          }
        }
      }
    },

    // Recipe queries - available to all users
    {
      name: 'get_recipe_analytics',
      description: `Get analytics for recipes including actual costs, selling prices from sales data, profit margins, and food cost percentages. Prices are calculated from real POS sales data. ${SALES_HIDDEN_TOOL_HINT}`,
      parameters: {
        type: 'object',
        properties: {
          recipe_id: {
            type: 'string',
            description: 'Optional specific recipe ID to analyze'
          },
          sort_by: {
            type: 'string',
            enum: ['margin', 'cost', 'name', 'sales'],
            description: 'How to sort the results (margin = profit margin, sales = total revenue)'
          },
          days_back: {
            type: 'integer',
            description: 'Number of days to look back for sales data (default: 30)',
            default: 30
          },
          include_zero_sales: {
            type: 'boolean',
            description: 'Include recipes with no sales data (default: false)',
            default: false
          }
        }
      }
    },

    // Sales analysis - available to all users
    {
      name: 'get_sales_summary',
      description: 'Get sales summary for a time period, including trends and comparisons. total_sales is net sales (gross - discounts - refunds). order_count is the number of orders. line_item_count is the number of lines on these orders: a line with a quantity of 3 is one line. average_order_value is total_sales divided by order_count. The order count is not reliable for sales that have no order number: a typed sale or a file with no order column counts as one order for each line, and a daily total from the POS counts as one order for the day. For specific past periods, use period "custom" with start_date and end_date, or use "last_month" / "last_week".',
      parameters: {
        type: 'object',
        properties: {
          period: {
            type: 'string',
            enum: ['today', 'yesterday', 'week', 'last_week', 'month', 'last_month', 'quarter', 'year', 'custom'],
            description: 'The time period for sales summary'
          },
          start_date: {
            type: 'string',
            format: 'date',
            description: 'Start date for custom period (YYYY-MM-DD)'
          },
          end_date: {
            type: 'string',
            format: 'date',
            description: 'End date for custom period (YYYY-MM-DD)'
          },
          compare_to_previous: {
            type: 'boolean',
            description: 'Compare to previous period',
            default: true
          },
          include_items: {
            type: 'boolean',
            description: 'Include breakdown by item',
            default: false
          }
        },
        required: ['period']
      }
    },

    // Inventory transactions audit - available to all users
    {
      name: 'get_inventory_transactions',
      description: `Query and analyze inventory audit trail including purchases, usage, adjustments, waste, and transfers. Returns detailed transaction history with costs and reasons. ${SALES_HIDDEN_TOOL_HINT}`,
      parameters: {
        type: 'object',
        properties: {
          transaction_type: {
            type: 'string',
            enum: ['purchase', 'usage', 'adjustment', 'waste', 'transfer', 'all'],
            description: 'Type of inventory transaction to query (default: all)',
            default: 'all'
          },
          product_id: {
            type: 'string',
            description: 'Filter by specific product ID'
          },
          start_date: {
            type: 'string',
            format: 'date',
            description: 'Start date for transactions (YYYY-MM-DD)'
          },
          end_date: {
            type: 'string',
            format: 'date',
            description: 'End date for transactions (YYYY-MM-DD)'
          },
          days_back: {
            type: 'integer',
            description: 'Number of days to look back (default: 30, max: 90)',
            default: 30
          },
          supplier_id: {
            type: 'string',
            description: 'Filter by specific supplier'
          },
          min_cost: {
            type: 'number',
            description: 'Minimum transaction cost'
          },
          max_cost: {
            type: 'number',
            description: 'Maximum transaction cost'
          },
          include_summary: {
            type: 'boolean',
            description: 'Include summary statistics (default: true)',
            default: true
          },
          group_by: {
            type: 'string',
            enum: ['type', 'product', 'supplier', 'date', 'none'],
            description: 'How to group the results (default: none)',
            default: 'none'
          },
          limit: {
            type: 'integer',
            description: 'Maximum number of transactions to return (default: 50, max: 200)',
            default: 50
          }
        }
      }
    },

    // Labor cost analysis - available to all users
    {
      name: 'get_labor_costs',
      description: `Get labor cost breakdown by compensation type (hourly, salary, contractor, daily_rate). Shows daily costs, total hours worked, and optional employee-level breakdown. Uses time punches + employee configs for accurate calculations. Set include_employee_breakdown:true to get per-employee total_hours, total_cost_cents, days_worked, and hours_per_day (manager+owner only; null for other roles). ${PAY_HIDDEN_TOOL_HINT}`,
      parameters: {
        type: 'object',
        properties: {
          period: {
            type: 'string',
            enum: ['today', 'yesterday', 'week', 'last_week', 'month', 'last_month', 'custom'],
            description: 'The time period for labor costs'
          },
          start_date: {
            type: 'string',
            format: 'date',
            description: 'Start date for custom period (YYYY-MM-DD)'
          },
          end_date: {
            type: 'string',
            format: 'date',
            description: 'End date for custom period (YYYY-MM-DD)'
          },
          include_daily_breakdown: {
            type: 'boolean',
            description: 'Include day-by-day cost breakdown (default: true)',
            default: true
          },
          include_employee_breakdown: {
            type: 'boolean',
            description: 'Include per-employee cost breakdown (default: false)',
            default: false
          },
          include_inactive: {
            type: 'boolean',
            description: 'In the employee breakdown, also list inactive employees with 0 hours and 0 cost (default: false)',
            default: false
          }
        },
        required: ['period']
      }
    },

    // Schedule overview - available to all users
    {
      name: 'get_schedule_overview',
      description: `Get overview of scheduled shifts and projected labor costs. Shows upcoming shifts and estimated labor cost based on scheduled hours. Each shift lists its conflicts: time off and availability (shown on the schedule grid), and overlap and short rest (checked in the shift editor). A long period can return truncated: true; follow truncation_hint. To see later days, call again with period 'custom', start_date = next_start_date and the same end_date. next_start_date gives later days only: the shifts of partial_day that are not shown cannot be paged. ${PAY_HIDDEN_TOOL_HINT}`,
      parameters: {
        type: 'object',
        properties: {
          period: {
            type: 'string',
            enum: ['today', 'tomorrow', 'week', 'last_week', 'month', 'last_month', 'custom'],
            description: 'The time period for schedule overview'
          },
          start_date: {
            type: 'string',
            format: 'date',
            description: 'Start date for custom period (YYYY-MM-DD)'
          },
          end_date: {
            type: 'string',
            format: 'date',
            description: 'End date for custom period (YYYY-MM-DD)'
          },
          include_projected_costs: {
            type: 'boolean',
            description: 'Include projected labor costs based on scheduled shifts (default: true)',
            default: true
          }
        },
        required: ['period']
      }
    },

    {
      name: 'get_scheduling_context',
      description: 'Everything the Scheduling page shows for a period: roster, availability, time off, conflicts, coverage, pending requests, publish state, and labor targets. It helps plan or change a schedule.',
      parameters: {
        type: 'object',
        properties: {
          start_date: {
            type: 'string',
            format: 'date',
            description: 'First day of the period (YYYY-MM-DD). Default: Monday of the current restaurant week.'
          },
          end_date: {
            type: 'string',
            format: 'date',
            description: 'Last day of the period (YYYY-MM-DD). The period is 31 days at most.'
          }
        }
      }
    },

    {
      name: 'find_coverage',
      description:
        'Find the employees who can work one shift slot, ranked. Use it for "who can cover this shift" and "who could use extra hours". ' +
        'It uses the same rules as the shift editor and the schedule grid. ' +
        'An employee with an overlapping shift, approved time off, or an availability conflict goes to "excluded" with the reason. ' +
        `Other employees go to "candidates" with flags: short rest (less than ${MIN_REST_HOURS} h), pending time off, over the weekly hour cap, or more than ${MAX_CONSECUTIVE_DAYS} days in a row in the restaurant week. ` +
        'Rank order: 1) position and area match (both, then position only, then area only); 2) fewer flags; 3) more hours left before max_weekly_hours; 4) fewer days in a row; 5) name. ' +
        'Each candidate shows hours this week, hours left before and after the slot, days in a row (this count crosses the week edge), availability and time off. ' +
        'The slot hours include any break. ' +
        'All dates and times are restaurant local time, and the tz field names the zone. ' +
        'If the text is too long, messages_omitted, excluded_cut or candidates_cut is true and the totals stay.',
      parameters: {
        type: 'object',
        properties: {
          date: {
            type: 'string',
            format: 'date',
            description: 'Day the slot starts (YYYY-MM-DD, restaurant local).'
          },
          start: {
            type: 'string',
            description: 'Start time, HH:MM, 24-hour clock, restaurant local.'
          },
          end: {
            type: 'string',
            description: 'End time, HH:MM, restaurant local. An end before the start means the slot ends the next day. End must not equal start.'
          },
          position: {
            type: 'string',
            description: 'Position to match, for example "Server". It ranks; it does not filter.'
          },
          area: {
            type: 'string',
            description: 'Area to match, for example "FOH". It ranks; it does not filter.'
          },
          limit: {
            type: 'integer',
            minimum: 1,
            maximum: 100,
            description: 'Maximum number of candidates to return. Default 25.'
          }
        },
        required: ['date', 'start', 'end']
      }
    },

    // Daily sales totals - available to all users
    {
      name: 'get_daily_sales_totals',
      description: 'Get the sales revenue, the number of orders, and the number of order lines (line_items) of each day in a date range. The revenue is after discounts. The order count is not reliable for sales that have no order number: a typed sale or a file with no order column counts as one order for each line, and a daily total from the POS counts as one order for the day. Covers daily, weekly, or monthly sales performance, revenue trends, and order volume.',
      parameters: {
        type: 'object',
        properties: {
          period: {
            type: 'string',
            enum: ['today', 'yesterday', 'week', 'last_week', 'month', 'last_month', 'custom'],
            description: 'The time period for daily sales totals'
          },
          start_date: {
            type: 'string',
            format: 'date',
            description: 'Start date for custom period (YYYY-MM-DD)'
          },
          end_date: {
            type: 'string',
            format: 'date',
            description: 'End date for custom period (YYYY-MM-DD)'
          }
        },
        required: ['period']
      }
    },

    // Hourly sales pattern - capability-gated (see CAPABILITY_GATED_TOOLS)
    {
      name: 'get_hourly_sales',
      description: `Get sales split by time of day, as a weekday pattern averaged over past weeks or as day-by-day totals for a date range. Use it to answer questions about sales before/after a given time, or by hour. ${PAY_HIDDEN_TOOL_HINT}`,
      parameters: {
        type: 'object',
        properties: {
          view: {
            type: 'string',
            enum: ['weekday', 'by_date'],
            description: 'weekday: average pattern by day of week over lookback_weeks. by_date: day-by-day totals for a date range.',
            default: 'weekday'
          },
          interval_minutes: {
            type: 'integer',
            enum: [15, 30, 60],
            description: 'Slot size in minutes (default: 60)',
            default: 60
          },
          lookback_weeks: {
            type: 'integer',
            minimum: 1,
            maximum: 12,
            description: 'weekday view only. Number of past weeks to average (default: the restaurant\'s staffing_settings.lookback_weeks, else 4)'
          },
          start_date: {
            type: 'string',
            format: 'date',
            description: 'by_date view only. Start date (YYYY-MM-DD). Default: today minus 6 days.'
          },
          end_date: {
            type: 'string',
            format: 'date',
            description: 'by_date view only. End date (YYYY-MM-DD). Default: today (restaurant-local).'
          },
          day_of_week: {
            type: 'integer',
            minimum: 0,
            maximum: 6,
            description: 'Optional filter for one day of week (0 = Sunday .. 6 = Saturday). Default: all days.'
          }
        }
      }
    },
  ];

  // Add financial intelligence for managers and owners
  if (userRole === 'manager' || userRole === 'owner') {
    tools.push(
      {
        name: 'get_financial_intelligence',
        description: 'Get comprehensive financial intelligence including cash flow metrics, revenue health, spending analysis, liquidity metrics, and predictions',
        parameters: {
          type: 'object',
          properties: {
            analysis_type: {
              type: 'string',
              enum: ['cash_flow', 'revenue_health', 'spending', 'liquidity', 'predictions', 'all'],
              description: 'Type of financial analysis to perform'
            },
            start_date: {
              type: 'string',
              format: 'date',
              description: 'Start date for analysis (YYYY-MM-DD)'
            },
            end_date: {
              type: 'string',
              format: 'date',
              description: 'End date for analysis (YYYY-MM-DD)'
            },
            bank_account_id: {
              type: 'string',
              description: 'Optional bank account ID. It filters only the bank figures, not the sales and costs.'
            }
          },
          required: ['analysis_type', 'start_date', 'end_date']
        }
      },
      {
        name: 'get_time_punches',
        description: `List individual work periods (clock-in/clock-out pairs with computed hours and breaks deducted) for a date range. Shows who worked when, shift by shift. Returns parsed work periods (one row per shift), joined to employee name/position, with the clock-in and clock-out punch ids. Manager+owner only. ${PAY_HIDDEN_TOOL_HINT}`,
        parameters: {
          type: 'object',
          properties: {
            period: {
              type: 'string',
              enum: ['today', 'yesterday', 'week', 'last_week', 'month', 'last_month', 'custom'],
              description: 'The time period for work periods'
            },
            start_date: {
              type: 'string',
              format: 'date',
              description: 'Start date for custom period (YYYY-MM-DD)'
            },
            end_date: {
              type: 'string',
              format: 'date',
              description: 'End date for custom period (YYYY-MM-DD)'
            },
            employee_id: {
              type: 'string',
              description: 'Filter to one employee by UUID'
            },
            position: {
              type: 'string',
              description: "Filter to one position (e.g., 'Server')"
            },
            min_hours: {
              type: 'number',
              description: 'Drop periods shorter than this (default 0)',
              default: 0
            },
            limit: {
              type: 'integer',
              description: 'Max rows returned (default 50, max 200)',
              default: 50
            },
            include_open: {
              type: 'boolean',
              description: 'true: also list in open_shifts each employee who is clocked in now (no clock-out yet), with the hours so far. Only a clock-in inside the period and at most 16 h old counts. For a night shift that started yesterday, use a period that holds yesterday. Default false.',
              default: false
            },
            include_punches: {
              type: 'boolean',
              description: 'true: also list in punches each raw punch of the period (newest first, up to limit) with its punch_id, also break punches and a double clock-in. Use these ids for update_time_punch and delete_time_punch. Default false.',
              default: false
            }
          },
          required: ['period']
        }
      },
      {
        name: 'get_payroll_summary',
        description: `Get payroll summary for a pay period including employee earnings, hours worked, tips, and manual payments. Calculates regular and overtime pay for hourly employees, prorated salary for salaried employees, and contractor payments. ${PAY_HIDDEN_TOOL_HINT}`,
        parameters: {
          type: 'object',
          properties: {
            period: {
              type: 'string',
              enum: ['current_week', 'last_week', 'current_month', 'last_month', 'custom'],
              description: 'The pay period to summarize'
            },
            start_date: {
              type: 'string',
              format: 'date',
              description: 'Start date for custom period (YYYY-MM-DD)'
            },
            end_date: {
              type: 'string',
              format: 'date',
              description: 'End date for custom period (YYYY-MM-DD)'
            },
            include_employee_details: {
              type: 'boolean',
              description: 'Include per-employee earnings breakdown (default: true)',
              default: true
            }
          },
          required: ['period']
        }
      },
      {
        name: 'get_tip_summary',
        description: 'Get tip pooling summary including daily splits, employee tip earnings, and dispute tracking. Shows approved, draft, and archived tip splits. eligible_with_hours_not_in_pool lists each tip-eligible employee with hours on a split day (restaurant time zone, field tz) who got no share and has no exclusion reason. It is null, with eligible_with_hours_not_in_pool_note, when the splits cover more than 62 days.',
        parameters: {
          type: 'object',
          properties: {
            period: {
              type: 'string',
              enum: ['today', 'week', 'month', 'last_month', 'custom'],
              description: 'The time period for tip summary'
            },
            start_date: {
              type: 'string',
              format: 'date',
              description: 'Start date for custom period (YYYY-MM-DD)'
            },
            end_date: {
              type: 'string',
              format: 'date',
              description: 'End date for custom period (YYYY-MM-DD)'
            },
            status_filter: {
              type: 'string',
              enum: ['all', 'draft', 'approved', 'archived'],
              description: 'Filter by tip split status (default: all)',
              default: 'all'
            }
          },
          required: ['period']
        }
      },
      {
        name: 'get_pending_outflows',
        description: 'Get uncommitted expenses (checks, ACH pending clearance) that haven\'t been matched to bank transactions. Helps track outstanding payments and cash flow commitments.',
        parameters: {
          type: 'object',
          properties: {
            status_filter: {
              type: 'string',
              enum: ['all', 'pending', 'stale_30', 'stale_60', 'stale_90', 'cleared', 'voided'],
              description: 'Filter by outflow status (default: all pending)',
              default: 'all'
            },
            include_category_breakdown: {
              type: 'boolean',
              description: 'Include breakdown by expense category (default: true)',
              default: true
            }
          }
        }
      },
      {
        name: 'get_operating_costs',
        description: 'Get the CONFIGURED cost budget (not actual period spend). Fixed, semi-variable, and variable items with a break-even analysis against actual net sales for the period. All *_percent fields are percentages.',
        parameters: {
          type: 'object',
          properties: {
            period: {
              type: 'string',
              enum: ['month', 'last_month', 'quarter', 'year', 'custom'],
              description: 'The time period for operating costs analysis'
            },
            start_date: {
              type: 'string',
              format: 'date',
              description: 'Start date for custom period (YYYY-MM-DD)'
            },
            end_date: {
              type: 'string',
              format: 'date',
              description: 'End date for custom period (YYYY-MM-DD)'
            },
            include_break_even: {
              type: 'boolean',
              description: 'Include break-even analysis (default: true)',
              default: true
            }
          },
          required: ['period']
        }
      },
      {
        name: 'get_monthly_trends',
        description: 'Get 12-month P&L trends with full cost breakdown including revenue, food cost, labor cost (pending vs actual), and prime cost percentages per month.',
        parameters: {
          type: 'object',
          properties: {
            months_back: {
              type: 'integer',
              description: 'Number of months to look back (default: 12, max: 24)',
              default: 12
            },
            include_percentages: {
              type: 'boolean',
              description: 'Include food/labor/prime cost percentages (default: true)',
              default: true
            }
          }
        }
      },
      {
        name: 'get_expense_health',
        description: 'Get expense health metrics including prime cost %, food cost %, labor cost % with industry benchmarks. Sales and costs come from the general ledger and equal the income statement. Processing fees, uncategorized spend and cash come from the bank.',
        parameters: {
          type: 'object',
          properties: {
            period: {
              type: 'string',
              enum: ['week', 'month', 'last_month', 'quarter', 'custom'],
              description: 'The time period for expense health analysis'
            },
            start_date: {
              type: 'string',
              format: 'date',
              description: 'Start date for custom period (YYYY-MM-DD)'
            },
            end_date: {
              type: 'string',
              format: 'date',
              description: 'End date for custom period (YYYY-MM-DD)'
            },
            bank_account_id: {
              type: 'string',
              description: 'Optional bank account ID to filter by'
            }
          },
          required: ['period']
        }
      },
      {
        name: 'get_break_even_progress',
        description: 'Get detailed break-even analysis with daily history showing sales vs break-even threshold for each day. Includes month-to-date progress toward break-even goal, days above/below, trend direction, and projected month-end status. Covers break-even progress, daily performance, and budget coverage. The month parameter selects a specific month (e.g., "2026-02" for February 2026).',
        parameters: {
          type: 'object',
          properties: {
            history_days: {
              type: 'integer',
              description: 'Number of days of daily history to include (default: 14, max: 60)',
              default: 14
            },
            include_monthly_progress: {
              type: 'boolean',
              description: 'Include month-to-date break-even progress and projection (default: true)',
              default: true
            },
            month: {
              type: 'string',
              description: 'Specific month to analyze in YYYY-MM format (e.g., "2026-02"). Defaults to current month. Controls both the history window and monthly progress calculation.'
            }
          }
        }
      },
      {
        name: 'get_bank_transactions',
        description: 'Query and analyze bank transactions with filters. Each transaction has a brands list: the brand (or Shared) of each category in the ledger.',
        parameters: {
          type: 'object',
          properties: {
            start_date: {
              type: 'string',
              format: 'date',
              description: 'Start date for transactions (YYYY-MM-DD)'
            },
            end_date: {
              type: 'string',
              format: 'date',
              description: 'End date for transactions (YYYY-MM-DD)'
            },
            bank_account_id: {
              type: 'string',
              description: 'Filter by specific bank account'
            },
            category_id: {
              type: 'string',
              description: 'Filter by chart of accounts category'
            },
            min_amount: {
              type: 'number',
              description: 'Minimum transaction amount'
            },
            max_amount: {
              type: 'number',
              description: 'Maximum transaction amount'
            },
            is_categorized: {
              type: 'boolean',
              description: 'Filter by categorization status'
            },
            limit: {
              type: 'integer',
              description: 'Maximum number of transactions to return',
              default: 50
            }
          },
          required: ['start_date', 'end_date']
        }
      },
      {
        name: 'get_financial_statement',
        description: 'Get detailed financial statements including income statement, balance sheet, cash flow statement, or trial balance. All figures come from the general ledger and equal the Financial Statements page. Read the basis object and the uncategorized object: uncategorized bank transactions are not in the figures.',
        parameters: {
          type: 'object',
          properties: {
            statement_type: {
              type: 'string',
              enum: ['income_statement', 'balance_sheet', 'cash_flow', 'trial_balance'],
              description: 'Type of financial statement to retrieve'
            },
            start_date: {
              type: 'string',
              format: 'date',
              description: 'Start date for the statement (YYYY-MM-DD)'
            },
            end_date: {
              type: 'string',
              format: 'date',
              description: 'End date for the statement (YYYY-MM-DD)'
            },
            by_brand: {
              type: 'boolean',
              description: 'Only for income_statement. true returns the ledger income statement with one amount for each brand, location or department, plus Shared and Total.'
            }
          },
          required: ['statement_type', 'start_date', 'end_date']
        }
      },
      {
        name: 'generate_report',
        description: 'Generate a financial or operational report in various formats. monthly_pnl, cash_flow and balance_sheet come from the general ledger and equal get_financial_statement. Read their basis object. cash_flow has no daily list: use get_bank_transactions for the bank lines of each day.',
        parameters: {
          type: 'object',
          properties: {
            type: {
              type: 'string',
              enum: [
                'monthly_pnl',
                'inventory_variance',
                'recipe_profitability',
                'sales_by_category',
                'cash_flow',
                'balance_sheet'
              ],
              description: 'Type of report to generate'
            },
            start_date: {
              type: 'string',
              format: 'date',
              description: 'Start date for the report (YYYY-MM-DD)'
            },
            end_date: {
              type: 'string',
              format: 'date',
              description: 'End date for the report (YYYY-MM-DD)'
            },
            format: {
              type: 'string',
              enum: ['json', 'csv', 'pdf'],
              description: 'Output format',
              default: 'json'
            }
          },
          required: ['type', 'start_date', 'end_date']
        }
      }
    );
  }

  // Add action execution tools for managers and owners
  if (userRole === 'manager' || userRole === 'owner') {
    tools.push(
      {
        name: 'list_categories',
        description: 'List the chart of accounts categories of the restaurant: id, account code, name, type, subtype, parent, and active flag, sorted by account code. The categorization tools take the id, the account code, or the exact name in category_id. Inactive categories are left out unless include_inactive is true.',
        parameters: {
          type: 'object',
          properties: {
            search: {
              type: 'string',
              description: 'Text to find in the account code or the account name (not case-sensitive)'
            },
            account_type: {
              type: 'string',
              enum: ['asset', 'liability', 'equity', 'revenue', 'expense', 'cogs'],
              description: 'Only categories of this account type'
            },
            include_inactive: {
              type: 'boolean',
              description: 'If true, the result also has inactive categories',
              default: false
            }
          },
          required: []
        }
      },
      {
        name: 'batch_categorize_transactions',
        description: 'Categorize a batch of uncategorized bank transactions. With preview:true, it returns the changes and saves nothing. With confirmed:true and the preview_token of that preview, it saves the changes. A changed set or category needs a new preview.',
        parameters: {
          type: 'object',
          properties: {
            transaction_ids: {
              type: 'array',
              items: { type: 'string' },
              description: 'Array of bank transaction IDs to categorize'
            },
            category_id: {
              type: 'string',
              description: 'Category to assign: its id, its account code (for example 4000), or its exact name, from list_categories'
            },
            preview: {
              type: 'boolean',
              description: 'If true, returns preview of changes without executing',
              default: false
            },
            confirmed: {
              type: 'boolean',
              description: 'If true, saves the categorization.',
              default: false
            },
            preview_token: {
              type: 'string',
              description: 'The preview_token of the preview. A confirm needs it.'
            }
          },
          required: ['transaction_ids', 'category_id']
        }
      },
      {
        name: 'batch_categorize_pos_sales',
        description: 'Categorize a batch of uncategorized POS sales items. With preview:true, it returns the changes and saves nothing. With confirmed:true and the preview_token of that preview, it saves the changes. A changed set or category needs a new preview.',
        parameters: {
          type: 'object',
          properties: {
            sale_ids: {
              type: 'array',
              items: { type: 'string' },
              description: 'Array of unified_sales IDs to categorize'
            },
            category_id: {
              type: 'string',
              description: 'Category to assign: its id, its account code (for example 4000), or its exact name, from list_categories'
            },
            preview: {
              type: 'boolean',
              description: 'If true, returns preview of changes without executing',
              default: false
            },
            confirmed: {
              type: 'boolean',
              description: 'If true, saves the categorization.',
              default: false
            },
            preview_token: {
              type: 'string',
              description: 'The preview_token of the preview. A confirm needs it.'
            }
          },
          required: ['sale_ids', 'category_id']
        }
      },
      {
        name: 'create_categorization_rule',
        description: 'Create a new auto-categorization rule from a pattern. With preview:true, it returns the rule details and saves nothing. With confirmed:true and the preview_token of that preview, it creates the rule.',
        parameters: {
          type: 'object',
          properties: {
            rule_name: {
              type: 'string',
              description: 'Name for the new rule'
            },
            pattern_type: {
              type: 'string',
              enum: ['exact', 'contains', 'starts_with', 'ends_with', 'regex'],
              description: 'How to match the pattern'
            },
            pattern_value: {
              type: 'string',
              description: 'The pattern to match against transaction descriptions'
            },
            category_id: {
              type: 'string',
              description: 'Category to assign when matched: its id, its account code (for example 4000), or its exact name, from list_categories'
            },
            source: {
              type: 'string',
              enum: ['bank', 'pos', 'both'],
              description: 'Apply to bank transactions, POS sales, or both (default: both)',
              default: 'both'
            },
            preview: {
              type: 'boolean',
              description: 'If true, returns preview including historical match count',
              default: false
            },
            confirmed: {
              type: 'boolean',
              description: 'If true, creates the rule.',
              default: false
            },
            preview_token: {
              type: 'string',
              description: 'The preview_token of the preview. A confirm needs it.'
            }
          },
          required: ['rule_name', 'pattern_type', 'pattern_value', 'category_id']
        }
      },
      ...PUBLISH_TOOL_DEFINITIONS
    );
  }

  // Add AI-powered insights for owners
  if (userRole === 'owner') {
    tools.push({
      name: 'get_ai_insights',
      description: 'Get AI-powered actionable insights and recommendations for the business based on your data',
      parameters: {
        type: 'object',
        properties: {
          focus_area: {
            type: 'string',
            enum: ['cost_reduction', 'revenue_growth', 'inventory_optimization', 'menu_engineering', 'overall_health'],
            description: 'Area to focus insights on',
            default: 'overall_health'
          }
        }
      }
    });
  }

  // Shift template tools. staff and kiosk never hold edit:scheduling, so the
  // tools only add noise for them. The module checks the capability.
  if (userRole !== 'staff' && userRole !== 'kiosk') {
    tools.push(...SHIFT_TEMPLATE_TOOL_DEFINITIONS);
  }

  // get_kpis exposes P&L-equivalent data (revenue, COGS, labor, prime cost,
  // margins). collaborator_operations_manager is explicitly excluded from
  // financial_intelligence/the P&L dashboard, so don't offer this tool to
  // the model for that role — canUseTool() denies it anyway, but omitting it
  // here stops the model from a tool call that
  // canUseTool() rejects as TOOL_PERMISSION_DENIED.
  // The availability tools have their own gate (canUseAvailabilityTool).
  tools.push(...AVAILABILITY_TOOL_DEFINITIONS);
  // The shift tools are for every role. The dispatcher gates them on
  // edit:scheduling, so a custom area role with scheduling: manage sees them.
  tools.push(...SCHEDULE_WRITE_TOOL_DEFINITIONS);
  // The web-only tools (week templates, employees, punches, and more). The
  // role decides which ones show. The dispatcher checks the gate again.
  tools.push(...webToolsForRole(userRole));

  const visible = tools.filter((tool) => {
    if (options.hasSchedulingOrPayroll === false) {
      if (isCapabilityGatedTool(tool.name) || tool.name === 'get_availability') return false;
    }
    if (options.hasEditScheduling === false && AVAILABILITY_WRITE_TOOLS.includes(tool.name)) return false;
    return true;
  });

  if (userRole === 'collaborator_tax_preparer') {
    return visible.filter((tool) => tool.name === 'navigate');
  }

  if (userRole === 'collaborator_operations_manager') {
    return visible.filter((tool) => tool.name !== 'get_kpis');
  }

  return visible;
}

/**
 * Tools that change data. The MCP connector marks them as destructive, so
 * Claude asks the user before it calls them. Add every new write tool here.
 */
export const WRITE_TOOLS: readonly string[] = [
  'batch_categorize_transactions',
  'batch_categorize_pos_sales',
  'create_categorization_rule',
  // Literal names: mcpAvailabilityTools.ts imports this file, so a spread
  // of AVAILABILITY_WRITE_TOOLS here can run before that module is ready.
  'update_availability',
  'add_availability_exception',
  ...SHIFT_TEMPLATE_WRITE_TOOLS,
  ...PUBLISH_WRITE_TOOL_NAMES,
  ...SCHEDULE_WRITE_TOOL_NAMES,
  // mcpWebToolDefs.ts has no runtime imports, so this spread is safe.
  ...WEB_WRITE_TOOL_NAMES,
];

/**
 * Check if user has permission to use a tool
 */
export function canUseTool(toolName: string, userRole: string): boolean {
  // The table rules hide the sales and the inventory from this role, so the
  // tools would report zero (20261226110500_tax_preparer_limits.sql).
  if (userRole === 'collaborator_tax_preparer') return toolName === 'navigate';

  // get_kpis returns revenue, COGS, labor, prime cost, and margin/profitability
  // data — the same P&L surface that collaborator_operations_manager is
  // explicitly excluded from (no view:financial_intelligence, kept off the
  // root dashboard). Block it for that role even though it is otherwise a
  // "basic" tool available to internal roles.
  if (toolName === 'get_kpis' && userRole === 'collaborator_operations_manager') {
    return false;
  }

  // get_labor_costs / get_schedule_overview are NOT in basicTools: they read
  // restaurant-wide labor/schedule data, gated on view:scheduling OR
  // view:payroll (see CAPABILITY_GATED_TOOLS / canUseCapabilityGatedTool
  // below). That capability set doesn't collapse to a static role list —
  // e.g. chef holds view:scheduling but not manager/owner — so canUseTool
  // always denies them here; the dispatcher must call
  // canUseCapabilityGatedTool for these two instead.

  // Navigation and basic query tools available to all users
  const basicTools = [
    'navigate',
    'get_kpis',
    'get_inventory_status',
    'get_recipe_analytics',
    'get_sales_summary',
    'get_inventory_transactions',
    'get_daily_sales_totals'     // Daily revenue totals visible to all
  ];

  if (basicTools.includes(toolName)) {
    return true;
  }

  // Financial intelligence, payroll, tips, and detailed financial tools for managers and owners
  const managerOwnerTools = [
    'get_financial_intelligence',
    'get_bank_transactions',
    'get_financial_statement',
    'generate_report',
    'get_payroll_summary',              // Payroll details - manager+
    'get_time_punches',                 // Per-shift work periods - manager+
    'get_tip_summary',                  // Tip pooling details - manager+
    'get_pending_outflows',             // Uncommitted expenses - manager+
    'get_operating_costs',              // Operating cost breakdown - manager+
    'get_monthly_trends',               // Monthly P&L trends - manager+
    'get_expense_health',               // Expense health metrics - manager+
    'get_break_even_progress',          // Break-even daily history + progress - manager+
    'list_categories',                  // Chart of accounts lookup - manager+
    'batch_categorize_transactions',    // Action: categorize bank txns - manager+
    'batch_categorize_pos_sales',       // Action: categorize POS sales - manager+
    'create_categorization_rule',       // Action: create rules - manager+
    ...PUBLISH_TOOL_NAMES               // Publish and notification tools - manager+
  ];

  if (managerOwnerTools.includes(toolName)) {
    return userRole === 'manager' || userRole === 'owner';
  }

  // AI insights only for owners
  if (toolName === 'get_ai_insights') {
    return userRole === 'owner';
  }

  return false;
}

let allToolsByName: Map<string, ToolDefinition> | undefined;

// The check does not enforce period. Every handler with a period has a
// default window (calculateDateRange: last 7 days; get_kpis and
// get_sales_summary: month). Calls without period worked before this check.
const DEFAULTED_ARGS = new Set(['period']);

const BOOLEAN_FLAG_ARGS = ['preview', 'confirmed'] as const;

/**
 * Return the flag arguments (preview, confirmed) that are present but not a
 * boolean. The write tools must not treat "true" or 1 as a confirm.
 */
export function nonBooleanFlagArgs(args: unknown): string[] {
  if (typeof args !== 'object' || args === null || Array.isArray(args)) return [];
  const values = args as Record<string, unknown>;
  return BOOLEAN_FLAG_ARGS.filter((flag) => flag in values && typeof values[flag] !== 'boolean');
}

/** True for null, undefined, a blank string, or an empty array. */
function isMissingValue(value: unknown): boolean {
  if (value === undefined || value === null) return true;
  if (typeof value === 'string') return value.trim() === '';
  if (Array.isArray(value)) return value.length === 0;
  return false;
}

/**
 * Return the required fields of a tool call that are missing (see
 * isMissingValue). When args is not a plain object (for example the raw
 * string of bad JSON from the model), every required field is missing.
 * The check uses the full registry, not a role-filtered list. It returns []
 * for an unknown tool; the dispatcher rejects those itself.
 */
export function missingRequiredArgs(toolName: string, args: unknown): string[] {
  allToolsByName ??= new Map(getTools('', 'owner').map((tool) => [tool.name, tool]));
  const required = (allToolsByName.get(toolName)?.parameters.required ?? []).filter(
    (field) => !DEFAULTED_ARGS.has(field)
  );
  if (typeof args !== 'object' || args === null || Array.isArray(args)) {
    return required;
  }
  const values = args as Record<string, unknown>;
  return required.filter((field) => isMissingValue(values[field]));
}

/**
 * Returns the lowest role that can use a given tool.
 * Used to build the TOOL_PERMISSION_DENIED error response.
 * Delegates to canUseTool so the two stay in sync automatically.
 */
export function requiredRoleFor(toolName: string): 'staff' | 'manager' | 'owner' {
  if (canUseTool(toolName, 'staff')) return 'staff';
  if (canUseTool(toolName, 'manager')) return 'manager';
  return 'owner';
}

/**
 * Tools whose access is determined by the view:scheduling / view:payroll
 * capability (resolved per-restaurant via the `user_has_capability` RPC)
 * rather than by role. These read the same restaurant-wide labor/schedule
 * data as the RLS-protected tables behind them (shifts, time_punches,
 * employee_compensation_history, etc.) — see
 * supabase/migrations/20260805130000_self_scope_employee_reads.sql — so the
 * dispatcher gate must match that RLS predicate instead of a second,
 * independently-maintained role list.
 */
export const CAPABILITY_GATED_TOOLS = ['get_labor_costs', 'get_schedule_overview', 'get_hourly_sales', 'get_scheduling_context', 'find_coverage'] as const;

type CapabilityRpcResult = { data: boolean | null; error: unknown };

/**
 * supabase-js rpc() returns a PostgREST builder. The builder has then() and no
 * catch(), so the return type is PromiseLike. Do not call .catch() on it.
 */
export interface CapabilityCheckClient {
  rpc: (
    fn: string,
    args: { p_restaurant_id: string; p_capability: string }
  ) => PromiseLike<CapabilityRpcResult>;
}

/**
 * Call user_has_capability and never reject. A thrown or rejected call becomes
 * { data: null, error }, so the callers log it and fail closed.
 */
async function callCapabilityRpc(
  supabase: CapabilityCheckClient,
  restaurantId: string,
  capability: string
): Promise<CapabilityRpcResult> {
  try {
    return await supabase.rpc('user_has_capability', {
      p_restaurant_id: restaurantId,
      p_capability: capability,
    });
  } catch (err: unknown) {
    return { data: null, error: err };
  }
}

/**
 * Resolves view:scheduling OR view:payroll for the calling user via the
 * `user_has_capability` RPC — the same function the RLS policies behind
 * shifts/time_punches/employee_compensation_history/etc. call. Shared by
 * canUseCapabilityGatedTool and by get_kpis's labor-component gate (get_kpis
 * itself stays a basic tool, but its labor/prime-cost fields must not be
 * computed from an RLS-truncated data set for a caller who lacks this).
 */
export async function hasSchedulingOrPayrollCapability(
  restaurantId: string,
  supabase: CapabilityCheckClient
): Promise<boolean> {
  // callCapabilityRpc never rejects, so Promise.all cannot reject and skip
  // the logged deny path below.
  const [scheduling, payroll] = await Promise.all([
    callCapabilityRpc(supabase, restaurantId, 'view:scheduling'),
    callCapabilityRpc(supabase, restaurantId, 'view:payroll'),
  ]);

  // An RPC failure here must not disappear silently: without logging it, a
  // genuine infra failure (e.g. the RPC unreachable) is indistinguishable
  // from a legitimate denial once it coerces to `false` below, and the
  // caller reports a plain permission-denied error with no trace of the
  // real cause. Fail closed (deny) either way — this gates security-
  // sensitive tools/RLS-adjacent reads, so an infra error must not fail open.
  if (scheduling.error) {
    console.error('hasSchedulingOrPayrollCapability: view:scheduling RPC failed', {
      restaurantId,
      error: scheduling.error,
    });
  }
  if (payroll.error) {
    console.error('hasSchedulingOrPayrollCapability: view:payroll RPC failed', {
      restaurantId,
      error: payroll.error,
    });
  }

  return Boolean(scheduling.data) || Boolean(payroll.data);
}

/**
 * Resolves view:pay_rates for the calling user, with the same RPC the
 * employees_secure view uses to mask pay (20260806110000). Without the flag
 * the view returns NULL pay, so the labor engine computes $0 for every
 * masked employee. The labor tools use this check to omit cost figures
 * instead of reporting a masked $0 as a real total. Fails closed and logs an
 * RPC failure through hasCapability.
 */
export async function hasPayRatesCapability(
  restaurantId: string,
  supabase: CapabilityCheckClient
): Promise<boolean> {
  return hasCapability(restaurantId, supabase, 'view:pay_rates');
}

/**
 * Resolves view:pos_sales for the calling user. Fails closed and logs an RPC failure through hasCapability.
 */
export async function hasPosSalesCapability(
  restaurantId: string,
  supabase: CapabilityCheckClient
): Promise<boolean> {
  return hasCapability(restaurantId, supabase, 'view:pos_sales');
}

/**
 * The capabilities of the two pages of the app that show sales: POS Sales, and
 * Profit & Loss. The accountant holds only the second one.
 */
export const SALES_VIEW_CAPABILITIES = ['view:pos_sales', 'view:financial_statements'] as const;

/** True when the caller can see sales in the app. Fails closed and logs an RPC failure through hasCapability. */
export async function hasSalesViewCapability(
  restaurantId: string,
  supabase: CapabilityCheckClient
): Promise<boolean> {
  const held = await Promise.all(SALES_VIEW_CAPABILITIES.map((name) => hasCapability(restaurantId, supabase, name)));
  return held.includes(true);
}

/**
 * The tools that give nothing without sales. get_hourly_sales is here because
 * its staff number comes from the sales. The dispatcher refuses them without
 * hasSalesViewCapability, after the other gate of the tool.
 */
export const SALES_ONLY_TOOLS: readonly string[] = ['get_sales_summary', 'get_daily_sales_totals', 'get_hourly_sales'];

export function needsSalesView(toolName: string): boolean {
  return SALES_ONLY_TOOLS.includes(toolName);
}

/**
 * Resolves edit:scheduling for the calling user. Fails closed and logs an RPC failure through hasCapability.
 */
export async function hasEditSchedulingCapability(
  restaurantId: string,
  supabase: CapabilityCheckClient
): Promise<boolean> {
  return hasCapability(restaurantId, supabase, 'edit:scheduling');
}

/**
 * Resolves one named capability for the calling user. Fails closed: an RPC error gives false,
 * also when `data` is true. Only `data === true` without an error grants access. Logs an RPC failure.
 */
export async function hasCapability(
  restaurantId: string,
  supabase: CapabilityCheckClient,
  capability: string
): Promise<boolean> {
  const result = await callCapabilityRpc(supabase, restaurantId, capability);

  if (result.error) {
    console.error(`hasCapability: ${capability} RPC failed`, {
      restaurantId,
      error: result.error,
    });
    return false;
  }

  return result.data === true;
}

/**
 * Type guard for CAPABILITY_GATED_TOOLS membership. Shared by
 * canUseCapabilityGatedTool and by the ai-execute-tool dispatcher, which
 * needs the same check to decide whether to call canUseTool or this file's
 * capability path at all — kept in one place so the two never drift.
 */
export function isCapabilityGatedTool(toolName: string): toolName is (typeof CAPABILITY_GATED_TOOLS)[number] {
  return (CAPABILITY_GATED_TOOLS as readonly string[]).includes(toolName);
}

/**
 * Resolves access for a CAPABILITY_GATED_TOOLS entry. Returns false
 * immediately — with no RPC call — for any tool not in that list.
 */
export async function canUseCapabilityGatedTool(
  toolName: string,
  restaurantId: string,
  supabase: CapabilityCheckClient
): Promise<boolean> {
  if (!isCapabilityGatedTool(toolName)) {
    return false;
  }

  return hasSchedulingOrPayrollCapability(restaurantId, supabase);
}
