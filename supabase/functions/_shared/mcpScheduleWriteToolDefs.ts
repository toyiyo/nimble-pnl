/**
 * The tool definitions of the MCP shift write tools (design section 4).
 *
 * This file has no runtime imports. `tools-registry.ts` imports it, and
 * `mcpScheduleWriteTools.ts` imports `tools-registry.ts`. A runtime import
 * here would make a cycle, and the top-level `WRITE_TOOLS` spread would then
 * read an uninitialized binding.
 */

import type { ToolDefinition } from './tools-registry.ts';

/** The 3 shift writes. `simulate_schedule_change` writes nothing, so it is not here. */
export const SCHEDULE_WRITE_TOOL_NAMES = ['update_shift', 'delete_shift', 'create_shift'] as const;

export type ScheduleWriteToolName = (typeof SCHEDULE_WRITE_TOOL_NAMES)[number];

const MCP_ONLY_TOOL_NAMES: readonly string[] = [...SCHEDULE_WRITE_TOOL_NAMES, 'simulate_schedule_change'];

export function isScheduleWriteTool(toolName: string): toolName is ScheduleWriteToolName {
  return (SCHEDULE_WRITE_TOOL_NAMES as readonly string[]).includes(toolName);
}

/**
 * The 4 schedule tools. They are for the connector only (design D4), and the
 * dispatcher gates them on `edit:scheduling` (design D3).
 */
export function isMcpOnlyTool(toolName: string): boolean {
  return MCP_ONLY_TOOL_NAMES.includes(toolName);
}

const TIME_HELP =
  'An ISO instant with Z or an offset, or a restaurant wall clock YYYY-MM-DDTHH:mm with no offset.';

const FLAG_PROPERTIES = {
  preview: {
    type: 'boolean',
    description: 'true: show the change, the conflicts, and the labor change. Writes nothing. Returns preview_token.',
  },
  confirmed: {
    type: 'boolean',
    description: 'true: write the change. Needs the preview_token of the preview and the same arguments.',
  },
  preview_token: {
    type: 'string',
    description: 'The preview_token of the preview. Required with confirmed: true.',
  },
  notify: {
    type: 'boolean',
    description: 'true: notify the affected employees of a published shift after the write.',
  },
};

const SHIFT_FIELDS = {
  employee_id: { type: 'string', description: 'The id of an active employee of the restaurant.' },
  start: { type: 'string', description: `The shift start. ${TIME_HELP}` },
  end: { type: 'string', description: `The shift end. Must be after start. ${TIME_HELP}` },
  break: { type: 'integer', minimum: 0, description: 'The unpaid break in minutes.' },
  position: { type: 'string', description: 'The position of the shift, for example "Server".' },
  notes: { type: 'string', description: 'Notes for the shift.' },
};

const WRITE_STEPS =
  'Two steps: preview: true returns the change, the conflicts, the labor change, and a preview_token, and writes nothing. ' +
  'confirmed: true with that preview_token and the same arguments writes the change.';

export const SCHEDULE_WRITE_TOOL_DEFINITIONS: ToolDefinition[] = [
  {
    name: 'update_shift',
    description:
      'Change one shift: the employee, the times, the break, the position, or the notes. ' +
      `${WRITE_STEPS} A changed shift since the preview gives STALE_PREVIEW: preview again.`,
    parameters: {
      type: 'object',
      properties: {
        shift_id: { type: 'string', description: 'The id of the shift to change.' },
        ...SHIFT_FIELDS,
        ...FLAG_PROPERTIES,
      },
      required: ['shift_id', 'notify'],
    },
  },
  {
    name: 'delete_shift',
    description:
      'Delete one shift. A recurring series parent gives SERIES_PARENT: the schedule editor changes a series. ' +
      WRITE_STEPS,
    parameters: {
      type: 'object',
      properties: {
        shift_id: { type: 'string', description: 'The id of the shift to delete.' },
        ...FLAG_PROPERTIES,
      },
      required: ['shift_id', 'notify'],
    },
  },
  {
    name: 'create_shift',
    description:
      'Add one draft (unpublished) shift. Nobody gets a notification for a draft. ' +
      `${WRITE_STEPS} The same employee, start, and end as a shift that is not cancelled gives DUPLICATE_SHIFT. A cancelled shift does not block a new one.`,
    parameters: {
      type: 'object',
      properties: {
        ...SHIFT_FIELDS,
        ...FLAG_PROPERTIES,
      },
      required: ['employee_id', 'start', 'end', 'position', 'notify'],
    },
  },
  {
    name: 'simulate_schedule_change',
    description:
      'Show the result of 1 to 20 shift changes, applied in order: the conflicts and the labor change. ' +
      'Writes nothing and gives no preview_token. update_shift, delete_shift, and create_shift write.',
    parameters: {
      type: 'object',
      properties: {
        changes: {
          type: 'array',
          minItems: 1,
          maxItems: 20,
          description: 'The changes, applied in order.',
          items: {
            type: 'object',
            properties: {
              action: { type: 'string', enum: ['create', 'update', 'delete'] },
              shift_id: { type: 'string', description: 'Required for update and delete.' },
              ...SHIFT_FIELDS,
            },
            required: ['action'],
          },
        },
      },
      required: ['changes'],
    },
  },
];
