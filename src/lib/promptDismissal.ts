/** A dismissed prompt shows again after this time. */
export const PROMPT_DISMISSAL_MS = 30 * 24 * 60 * 60 * 1000;

/** True while a dismissal is less than 30 days old. */
export function isDismissalActive(dismissedAt: number | null, now: number = Date.now()): boolean {
  return dismissedAt !== null && now - dismissedAt < PROMPT_DISMISSAL_MS;
}

/** The time of the dismissal, or null. A value that is not a time (the old 'true') reads as null. */
export function readDismissedAt(key: string): number | null {
  try {
    const value = Number(localStorage.getItem(key));
    return Number.isFinite(value) && value > 0 ? value : null;
  } catch {
    return null;
  }
}

/** Record a dismissal. Returns its time, so the caller can keep it in state. */
export function writeDismissedAt(key: string, now: number = Date.now()): number {
  try {
    localStorage.setItem(key, String(now));
  } catch {
    // Storage is blocked: the dismissal holds only for this page.
  }
  return now;
}
