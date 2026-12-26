/**
 * manager_note marker set only by expire_stale_shift_trades (SQL).
 * The SQL side stays a literal; keep the two in sync.
 */
export const AUTO_EXPIRED_NOTE = 'auto_expired';

/** Why the server cancelled a trade. NULL for a cancel by the offerer or the expire job. */
export type ShiftTradeCancelReason = 'manager' | 'shift_reassigned';

/** The employee-facing line for each cancel reason. */
export const CANCEL_REASON_LABELS: Record<ShiftTradeCancelReason, string> = {
  manager: 'Cancelled by a manager',
  shift_reassigned: 'Shift moved to another employee',
};

/** A trade is expired when its offered shift started in the past. */
export function isTradeExpired(startTimeIso: string | undefined, now: Date): boolean {
  if (!startTimeIso) return false;
  return new Date(startTimeIso).getTime() < now.getTime();
}
