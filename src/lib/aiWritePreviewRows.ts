import type { PendingWrite } from '@/types/ai-chat';

import { stripControlKeys } from '@/lib/aiWriteControlKeys';
import { fieldLabel } from '@/lib/aiWriteToolTitle';

/** The card shows at most this number of rows. */
export const MAX_PREVIEW_ROWS = 12;
/** The card cuts a value that is longer than this number of characters. */
export const MAX_VALUE_LENGTH = 200;

export interface PreviewRow {
  label: string;
  value: string;
}

function cut(text: string): string {
  return text.length > MAX_VALUE_LENGTH ? `${text.slice(0, MAX_VALUE_LENGTH)}…` : text;
}

function plainText(value: unknown): string {
  return typeof value === 'string' ? value : (JSON.stringify(value) ?? String(value));
}

function rowValue(value: unknown): string {
  return cut(plainText(value));
}

/**
 * Gives the rows of the card: the arguments, then the facts of the preview
 * result. The values are plain text. The rows do not have a limit here.
 */
export function previewRows(write: PendingWrite): PreviewRow[] {
  const toRows = (record: Record<string, unknown>) =>
    Object.entries(stripControlKeys(record)).map(([key, value]) => ({ label: fieldLabel(key), value: rowValue(value) }));
  const data = write.result.data;
  const facts = data && typeof data === 'object' && !Array.isArray(data) ? toRows(data as Record<string, unknown>) : [];
  return [...toRows(write.args), ...facts];
}

/**
 * Gives the payload arguments as `name: value` pairs, cut at MAX_VALUE_LENGTH
 * characters. The Approve and Cancel messages use it, so that the model knows
 * which preview the user answered when 2 previews have the same tool. The model
 * picks the values, so line breaks become spaces: a value cannot start a new
 * line in the user message.
 */
export function writeArgumentSummary(args: Record<string, unknown>): string {
  return cut(
    Object.entries(stripControlKeys(args))
      .map(([key, value]) => `${key}: ${plainText(value).replace(/\s+/g, ' ')}`)
      .join(', ')
  );
}
