/**
 * Validity check and preview recipients for the "your published shift
 * changed" notification
 * (docs/superpowers/specs/2026-08-15-quiet-publish-live-edit-design.md).
 *
 * The recipients and the message come from the notification ledger:
 * schedule_change_recipients() in SQL and buildChangeLines() in
 * scheduleNotificationDelivery.ts
 * (docs/superpowers/specs/2026-11-28-mcp-publish-notifications-design.md).
 */

export interface ShiftChangeLogRow {
  id: string;
  restaurant_id: string;
  shift_id: string | null;
  change_type: string;
  changed_at: string; // ISO
  before_data: Record<string, unknown> | null;
  after_data: Record<string, unknown> | null;
}

export type ShiftChangeValidity =
  | { valid: true }
  | { valid: false; reason: 'too-old' | 'wrong-change-type' | 'no-shift-id' };

const MAX_AGE_MS = 10 * 60 * 1000;

/**
 * Design step 4: refuse rows that are too old, the wrong kind of change, or
 * restaurant-level (no shift_id — the `unpublished` change_type has none,
 * see 20251123000000_schedule_publishing.sql:243-259, and is not a valid
 * target here).
 */
export function checkShiftChangeValidity(
  row: Pick<ShiftChangeLogRow, 'change_type' | 'changed_at' | 'shift_id'>,
  now: Date = new Date(),
): ShiftChangeValidity {
  if (row.change_type !== 'updated' && row.change_type !== 'deleted') {
    return { valid: false, reason: 'wrong-change-type' };
  }
  if (!row.shift_id) {
    return { valid: false, reason: 'no-shift-id' };
  }
  const ageMs = now.getTime() - new Date(row.changed_at).getTime();
  if (ageMs > MAX_AGE_MS) {
    return { valid: false, reason: 'too-old' };
  }
  return { valid: true };
}

export type ShiftChangeRole = 'removed' | 'assigned' | 'updated';

export interface ShiftChangeRecipient {
  employeeId: string;
  role: ShiftChangeRole;
}

const employeeIdOf = (data: Record<string, unknown> | null | undefined): string | null => {
  const id = data?.employee_id;
  return typeof id === 'string' ? id : null;
};

/**
 * Who a change of one published shift concerns, from the row alone: the
 * before employee, and the after employee when it is different (a
 * reassignment). An open shift (both sides null) gives nobody.
 *
 * The MCP shift write tools use this for their preview. The send itself uses
 * schedule_change_recipients() in SQL, which also checks the ledger, so a
 * preview can name an employee that the send then finds already notified.
 */
export function deriveShiftChangeRecipients(
  row: Pick<ShiftChangeLogRow, 'change_type' | 'before_data' | 'after_data'>,
): ShiftChangeRecipient[] {
  const beforeId = employeeIdOf(row.before_data);
  const afterId = employeeIdOf(row.after_data);

  if (row.change_type === 'deleted') {
    return beforeId ? [{ employeeId: beforeId, role: 'removed' }] : [];
  }

  if (beforeId && afterId && beforeId !== afterId) {
    return [
      { employeeId: beforeId, role: 'removed' },
      { employeeId: afterId, role: 'assigned' },
    ];
  }
  const sameId = afterId ?? beforeId;
  return sameId ? [{ employeeId: sameId, role: 'updated' }] : [];
}
