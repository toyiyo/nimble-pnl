// The 4 MCP shift template tools. The logic is in mcpShiftTemplateTools.ts.
// This module is pure, so the registry and the tests can import it.

import type { ToolDefinition } from './tools-registry.ts';

export const SHIFT_TEMPLATE_TOOLS = [
  'list_shift_templates',
  'create_shift_template',
  'update_shift_template',
  'delete_shift_template',
] as const;

export type ShiftTemplateToolName = (typeof SHIFT_TEMPLATE_TOOLS)[number];

const SHIFT_TEMPLATE_TOOL_SET: ReadonlySet<string> = new Set(SHIFT_TEMPLATE_TOOLS);

/** True for the 4 shift template tools. The module checks the capability for them. */
export function isShiftTemplateTool(name: string): name is ShiftTemplateToolName {
  return SHIFT_TEMPLATE_TOOL_SET.has(name);
}

/** A shift template tool that changes data. */
export type ShiftTemplateWriteToolName = Exclude<ShiftTemplateToolName, 'list_shift_templates'>;

/** The 3 shift template tools that change data. */
export const SHIFT_TEMPLATE_WRITE_TOOLS: readonly ShiftTemplateWriteToolName[] = SHIFT_TEMPLATE_TOOLS.filter(
  (name): name is ShiftTemplateWriteToolName => name !== 'list_shift_templates',
);

const DAYS_PROPERTY = {
  type: 'array',
  items: { type: ['string', 'integer'] },
  description: 'Days of the week: "sun".."sat" (any case) or 0-6 (0 = Sunday). The tool sorts and deduplicates them.',
};

const ROW_FIELDS = {
  name: { type: 'string', description: 'Template name. Max 100 characters.' },
  position: { type: 'string', description: 'Job position, for example "Server". Max 100 characters.' },
  area: { type: 'string', description: 'Optional area, for example "Patio". An empty value clears it.' },
  days: DAYS_PROPERTY,
  start_time: { type: 'string', description: 'Start time "HH:MM", 24 h, restaurant local time.' },
  end_time: {
    type: 'string',
    description: 'End time "HH:MM", 24 h, restaurant local time. An end before the start is an overnight slot.',
  },
  break_minutes: { type: 'integer', minimum: 0, description: 'Break length in minutes. Default 0.' },
  staff_needed: { type: 'integer', minimum: 1, description: 'Number of staff for the slot. Default 1.' },
};

const FLOW_PROPERTIES = {
  preview: {
    type: 'boolean',
    description: 'If true, returns the preview and a preview_token. Nothing changes.',
    default: false,
  },
  confirmed: {
    type: 'boolean',
    description: 'If true, applies the change that the preview showed.',
    default: false,
  },
  preview_token: {
    type: 'string',
    description: 'The preview_token from the preview. Required with confirmed: true. The arguments must be the same as in the preview.',
  },
};

export const SHIFT_TEMPLATE_TOOL_DEFINITIONS: readonly ToolDefinition[] = [
  {
    name: 'list_shift_templates',
    description:
      'List the shift templates (the recurring slots of the planner) of the restaurant. Each template has template_id, name, position, area, days, start_time, end_time, overnight, break_minutes, staff_needed, is_active, updated_at, and linked_future_shifts. Times are "HH:MM" in the restaurant time zone (tz). A page holds at most 100 templates. If truncated is true, call again with cursor set to next_cursor and the same status, area, and position. The next page starts after the last returned template, so a change between calls does not skip a template. A template that alone is too large for one result shows its long text fields cut, and truncated_fields names them. Needs view:scheduling.',
    parameters: {
      type: 'object',
      properties: {
        status: {
          type: 'string',
          enum: ['active', 'inactive', 'all'],
          description: 'Which templates to return (default: active)',
          default: 'active',
        },
        area: { type: 'string', description: 'Only templates in this area' },
        position: { type: 'string', description: 'Only templates for this position' },
        cursor: {
          type: 'string',
          description: 'The next_cursor value of an earlier call, unchanged. Send the same filters. Omit it for the first page.',
        },
      },
      required: [],
    },
  },
  {
    name: 'create_shift_template',
    description:
      'Create 1-50 shift templates in one transaction. preview: true returns a preview and a preview_token and changes nothing. confirmed: true with that preview_token applies the change. Two active templates cannot have the same position, area, days, start_time, and end_time. Needs edit:scheduling.',
    parameters: {
      type: 'object',
      properties: {
        templates: {
          type: 'array',
          minItems: 1,
          maxItems: 50,
          description: 'The templates to create',
          items: {
            type: 'object',
            properties: ROW_FIELDS,
            required: ['name', 'position', 'days', 'start_time', 'end_time'],
          },
        },
        ...FLOW_PROPERTIES,
      },
      required: ['templates'],
    },
  },
  {
    name: 'update_shift_template',
    description:
      'Change 1-50 shift templates in one transaction. Each row has template_id and only the fields to change. Set is_active: true to restore a hidden template. Linked shifts keep their current hours; the preview lists them. preview: true returns a preview and a preview_token and changes nothing. confirmed: true with that preview_token applies the change. Needs edit:scheduling.',
    parameters: {
      type: 'object',
      properties: {
        updates: {
          type: 'array',
          minItems: 1,
          maxItems: 50,
          description: 'The changes, one row for each template',
          items: {
            type: 'object',
            properties: {
              template_id: { type: 'string', description: 'The template to change (from list_shift_templates)' },
              ...ROW_FIELDS,
              is_active: { type: 'boolean', description: 'Set true to restore a hidden template' },
            },
            required: ['template_id'],
          },
        },
        ...FLOW_PROPERTIES,
      },
      required: ['updates'],
    },
  },
  {
    name: 'delete_shift_template',
    description:
      'Hide or delete 1-50 shift templates. mode "hide" keeps the template, its linked shifts, and its claims; update_shift_template with is_active: true restores it. mode "delete" deletes the template and all its claims, and clears the link on its shifts; this cannot be undone. preview: true returns a preview and a preview_token and changes nothing. confirmed: true with that preview_token applies the change. Needs edit:scheduling.',
    parameters: {
      type: 'object',
      properties: {
        template_ids: {
          type: 'array',
          minItems: 1,
          maxItems: 50,
          items: { type: 'string' },
          description: 'The templates to hide or delete (from list_shift_templates)',
        },
        mode: {
          type: 'string',
          enum: ['hide', 'delete'],
          description: '"hide" (can be restored) or "delete" (cannot be undone)',
        },
        ...FLOW_PROPERTIES,
      },
      required: ['template_ids', 'mode'],
    },
  },
];
