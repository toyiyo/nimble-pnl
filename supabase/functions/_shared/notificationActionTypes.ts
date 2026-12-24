// Single source of truth mapping each firing function's request-body `action`
// (or, for send-team-invitation/notify-pin-changed/notify-availability-reminder,
// their one implicit action) onto the matrix's `NotificationType` catalog key.
// Consumed by the retrofitted edge functions in Task 3 of the notification-
// channel-matrix feature; kept here (rather than duplicated per-function) so a
// single vitest suite (tests/unit/notificationActionTypes.test.ts) can assert
// every mapped value is a real catalog key with the channels the function
// actually gates.
//
// See docs/superpowers/specs/2026-07-13-notification-channel-matrix-design.md.

import type { PunchReminderKind } from './punchReminderContent.ts';
import type { NotificationType } from './resolveChannels.ts';

export const SHIFT_ACTION_TYPE: Record<'created' | 'modified' | 'deleted', NotificationType> = {
  created: 'shift_created',
  modified: 'shift_modified',
  deleted: 'shift_deleted',
};

// `withdrawn` is a cancel that the employee did not do: a manager cancel or a
// shift reassign (design D7, D4). It uses the same settings row as `cancelled`.
export const TRADE_ACTION_TYPE: Record<
  'created' | 'accepted' | 'approved' | 'rejected' | 'cancelled' | 'withdrawn',
  NotificationType
> = {
  created: 'shift_trade_created',
  accepted: 'shift_trade_accepted',
  approved: 'shift_trade_approved',
  rejected: 'shift_trade_rejected',
  cancelled: 'shift_trade_cancelled',
  withdrawn: 'shift_trade_cancelled',
};

export const TIME_OFF_ACTION_TYPE: Record<'created' | 'approved' | 'rejected', NotificationType> = {
  created: 'time_off_requested',
  approved: 'time_off_approved',
  rejected: 'time_off_rejected',
};

// The shift-trade-reminders worker (design B3). `employee` covers the 72h,
// 24h and 6h stages (push only). `unclaimed` covers the scheduler and poster
// stage (email and push).
export const TRADE_REMINDER_TYPE: Record<'employee' | 'unclaimed', NotificationType> = {
  employee: 'shift_trade_reminder',
  unclaimed: 'shift_trade_unclaimed',
};

// The punch-reminders worker. The employee and the manager clock-in messages
// use the same settings row.
export const PUNCH_REMINDER_TYPE: Record<PunchReminderKind, NotificationType> = {
  clock_in_employee: 'late_clock_in',
  clock_in_manager: 'late_clock_in',
  clock_out_employee: 'missed_clock_out',
};
