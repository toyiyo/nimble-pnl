// The preview token for the categorize tools. The flow and the token are the
// ones of the shift tools (mcpWriteFlow.ts). Bank text can mislead a model into
// `confirmed: true`. The server then writes only what a preview already showed.
import { fail, runHandler, runWriteFlow, type ToolResult } from '../mcpWriteFlow.ts';
import { canonicalArgsHash } from '../mcpShiftTemplateTools.ts';

interface ToolAnswer {
  data: Record<string, unknown>;
  evidence: unknown[];
}

export interface PreviewTokenCall {
  caller: { userId: string; restaurantId: string };
  tool: string;
  args: Record<string, unknown>;
  /** The checked arguments: the sorted ids and the id of the category. */
  boundArgs: unknown;
  /** The fields that the preview shows. A change of one makes the token stale. */
  rows: unknown;
  preview: () => Promise<ToolAnswer>;
  confirm: () => Promise<ToolAnswer>;
}

export async function runWithPreviewToken(call: PreviewTokenCall): Promise<ToolResult & { evidence?: unknown[] }> {
  const { args, caller, tool } = call;
  if (args.preview !== true && args.confirmed !== true) {
    return { ok: false, error: { code: 'INVALID_REQUEST', message: 'Must specify preview:true or confirmed:true' } };
  }
  // One hash for all rows. A list of 1000 rows makes the token too long.
  const rowsHash = await canonicalArgsHash(call.rows);
  let evidence: unknown[] = [];
  const result = await runHandler(() => runWriteFlow(caller, args, new Date(), {
    tool,
    normalizedArgs: call.boundArgs,
    tokenIds: null,
    preview: async () => {
      const answer = await call.preview();
      evidence = answer.evidence;
      return { data: answer.data, rows: [{ id: 'rows', updated_at: rowsHash }] };
    },
    confirm: async (tokenRows) => {
      if (tokenRows[0]?.updated_at !== rowsHash) {
        fail('STALE_PREVIEW', 'The data changed after the preview. Run the preview again.');
      }
      const answer = await call.confirm();
      evidence = answer.evidence;
      return answer.data;
    },
  }));
  return result.ok ? { ...result, evidence } : result;
}

/** The rows in a fixed order, so that the order of the database does not matter. */
export const previewRows = <T extends { id: string }>(rows: T[]): T[] =>
  [...rows].sort((a, b) => a.id.localeCompare(b.id));
