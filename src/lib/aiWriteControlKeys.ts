/**
 * Keys of a write call that control the preview and confirm steps. They are
 * not part of the write payload and are not facts for the user.
 */
export const CONTROL_KEYS: ReadonlySet<string> = new Set(['preview', 'confirmed', 'preview_token']);

/** Gives a copy of the record without the control keys. */
export function stripControlKeys(record: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(record).filter(([key]) => !CONTROL_KEYS.has(key)));
}
