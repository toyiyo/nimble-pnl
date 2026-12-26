/**
 * The names of the connector tools that change data.
 *
 * This module is pure. It has no imports, so the client bundle can use the
 * names without the web tool schemas. `mcpScheduleWriteToolDefs.ts` and
 * `mcpWebToolDefs.ts` re-export these lists.
 */

/** The 3 shift writes. `simulate_schedule_change` writes nothing, so it is not here. */
export const SCHEDULE_WRITE_TOOL_NAMES = ['update_shift', 'delete_shift', 'create_shift'] as const;

/** The 2 availability writes. `get_availability` writes nothing, so it is not here. */
export const AVAILABILITY_WRITE_TOOL_NAMES: readonly string[] = ['update_availability', 'add_availability_exception'];

/** The web tools that change data. */
export const WEB_WRITE_TOOL_NAMES: readonly string[] = [
  'update_week_template',
  'apply_week_template',
  'update_employee',
  'set_employee_status',
  'create_time_punch',
  'update_time_punch',
  'delete_time_punch',
  'swap_shifts',
  'batch_update_shifts',
  'approve_shift_trade',
  'decline_shift_trade',
  'cancel_shift_trade',
  'set_tip_pool_participants',
  'allocate_tips',
  'reopen_tip_split',
  'create_journal_entry',
];
