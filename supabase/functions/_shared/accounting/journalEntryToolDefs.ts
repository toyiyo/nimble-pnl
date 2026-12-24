/**
 * The definitions of the journal entry tools. This file has no runtime
 * import, because a runtime import of a tool module makes a cycle
 * (see mcpWebToolDefs.ts).
 */
import type { ToolDefinition } from '../tools-registry.ts';

export const JOURNAL_LIST_DEFAULT = 50;
export const JOURNAL_LIST_MAX = 200;
export const JOURNAL_MAX_LINES = 100;

/** `flow` holds the preview, confirmed and preview_token properties of all the write tools. */
export function journalEntryToolDefinitions(flow: Record<string, unknown>, writeSteps: string): ToolDefinition[] {
  return [
    {
      name: 'list_journal_entries',
      description:
        'List the journal entries of the books, newest first, each with its lines, its type, and its status ' +
        '(active, reversed, or reversal). has_more true means that older entries exist in the period. Read only.',
      parameters: {
        type: 'object',
        properties: {
          start_date: { type: 'string', format: 'date', description: 'The first entry date, YYYY-MM-DD.' },
          end_date: { type: 'string', format: 'date', description: 'The last entry date, YYYY-MM-DD.' },
          type: {
            type: 'string',
            description: 'Only this type, for example manual_entry, auto_reversal, recurring_entry, opening_balance, or bank_transaction.',
          },
          limit: { type: 'integer', minimum: 1, maximum: JOURNAL_LIST_MAX, description: `Entries to return. Default ${JOURNAL_LIST_DEFAULT}.` },
        },
      },
    },
    {
      name: 'create_journal_entry',
      description:
        'Post one manual journal entry, for something that the bank does not show. The debits and the credits must be equal. ' +
        'With auto_reverse true, a second entry with opposite sides posts on the first day of the next month. ' +
        `A repeated confirm with the same preview_token posts one entry. ${writeSteps}`,
      parameters: {
        type: 'object',
        properties: {
          entry_date: { type: 'string', format: 'date', description: 'The date of the entry, YYYY-MM-DD.' },
          memo: { type: 'string', description: 'What the entry records.' },
          lines: {
            type: 'array',
            minItems: 2,
            maxItems: JOURNAL_MAX_LINES,
            description: 'Each line has one side: a debit or a credit, in dollars.',
            items: {
              type: 'object',
              properties: {
                account: { type: 'string', description: 'The account: its id, its code, or its exact name, from list_categories.' },
                debit: { type: 'number', description: 'The debit in dollars.' },
                credit: { type: 'number', description: 'The credit in dollars.' },
                note: { type: 'string', description: 'A note for the line.' },
              },
              required: ['account'],
            },
          },
          auto_reverse: { type: 'boolean', description: 'Reverse on the first day of the next month. Default false.' },
          ...flow,
        },
        required: ['entry_date', 'memo', 'lines'],
      },
    },
  ];
}
