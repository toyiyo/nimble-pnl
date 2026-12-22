import type { PendingWrite } from '@/types/ai-chat';

import { CONTROL_KEYS } from '@/lib/aiWriteControlKeys';
import { writeToolTitle } from '@/lib/aiWriteToolTitle';

/** The card shows at most this number of rows. */
export const MAX_PREVIEW_ROWS = 12;
/** The card cuts a value that is longer than this number of characters. */
export const MAX_VALUE_LENGTH = 200;

export interface PreviewRow {
  label: string;
  value: string;
}

function rowValue(value: unknown): string {
  const text = typeof value === 'string' ? value : (JSON.stringify(value) ?? String(value));
  return text.length > MAX_VALUE_LENGTH ? `${text.slice(0, MAX_VALUE_LENGTH)}…` : text;
}

/**
 * Gives the rows of the card: the arguments, then the facts of the preview
 * result. The values are plain text. The rows do not have a limit here.
 */
export function previewRows(write: PendingWrite): PreviewRow[] {
  const toRows = (record: Record<string, unknown>) =>
    Object.entries(record)
      .filter(([key]) => !CONTROL_KEYS.has(key))
      .map(([key, value]) => ({ label: writeToolTitle(key), value: rowValue(value) }));
  const data = write.result.data;
  const facts = data && typeof data === 'object' && !Array.isArray(data) ? toRows(data as Record<string, unknown>) : [];
  return [...toRows(write.args), ...facts];
}
