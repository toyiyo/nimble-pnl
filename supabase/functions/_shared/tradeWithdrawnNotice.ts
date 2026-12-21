// Pure content and status check for the `withdrawn` action of
// send-shift-trade-notification (design D7, and the accepter rule of D4).
// A `withdrawn` notice tells the trade participants that a manager cancelled
// the trade, or that a shift reassign cancelled it. The employee did not.
//
// See docs/superpowers/specs/2026-12-20-shift-trade-gaps-design.md.

export const WITHDRAWN_CANCEL_REASONS = ['manager', 'shift_reassigned'] as const;
export type WithdrawnCancelReason = typeof WITHDRAWN_CANCEL_REASONS[number];

export interface WithdrawnTradeState {
  status: string | null;
  cancel_reason?: string | null;
}

// Returns a refusal when the trade is not a real withdrawn trade, else null.
// Without this check, a co-worker who can read an open trade can send a false
// "a manager removed your trade" message.
export function checkWithdrawnTrade(
  trade: WithdrawnTradeState,
): { status: 409; error: string } | null {
  const reason = trade.cancel_reason ?? '';
  if (
    trade.status === 'cancelled' &&
    (WITHDRAWN_CANCEL_REASONS as readonly string[]).includes(reason)
  ) {
    return null;
  }
  return {
    status: 409,
    error: 'The trade is not cancelled by a manager or by a shift reassign.',
  };
}

export interface WithdrawnNoticeInput {
  cancelReason: WithdrawnCancelReason;
  recipient: 'offerer' | 'accepter';
  // A short shift label, for example the position. Plain text.
  shiftLabel?: string;
  accepterName?: string;
  // True when the shift holder now equals accepted_by_employee_id.
  accepterHasShift: boolean;
  managerNote?: string | null;
}

export interface WithdrawnNotice {
  subject: string;
  heading: string;
  statusColor: string;
  statusText: string;
  // The main sentence, without the manager note. Plain text.
  message: string;
  // The message plus the manager note, for push. Plain text.
  body: string;
  // The trimmed manager note, only for a manager cancel.
  managerNote?: string;
}

const GREY = '#6b7280';
const GREEN = '#10b981';

export function buildWithdrawnNotice(input: WithdrawnNoticeInput): WithdrawnNotice {
  const forShift = input.shiftLabel ? ` for ${input.shiftLabel}` : '';

  if (input.cancelReason === 'manager') {
    const note = input.managerNote?.trim() || undefined;
    const message = input.recipient === 'offerer'
      ? `A manager removed your shift trade${forShift} from the marketplace. The shift is still yours.`
      : `A manager removed the shift trade${forShift} from the marketplace.`;
    return {
      subject: 'Shift Trade Removed by a Manager',
      heading: 'A Manager Removed Your Shift Trade',
      statusColor: GREY,
      statusText: 'Cancelled',
      message,
      body: note ? `${message} Manager note: ${note}` : message,
      managerNote: note,
    };
  }

  if (input.accepterHasShift) {
    if (input.recipient === 'accepter') {
      const message = `A manager gave you the shift${forShift}. The shift is now yours.`;
      return {
        subject: 'The Shift Is Now Yours',
        heading: 'The Shift Is Now Yours',
        statusColor: GREEN,
        statusText: 'Assigned',
        message,
        body: message,
      };
    }
    const accepter = input.accepterName?.trim() || 'the employee who accepted it';
    const message = `Your shift trade${forShift} is closed. A manager gave this shift to ${accepter}.`;
    return {
      subject: 'Shift Trade Closed',
      heading: 'Your Shift Trade Is Closed',
      statusColor: GREY,
      statusText: 'Closed',
      message,
      body: message,
    };
  }

  const message = `Your shift trade${forShift} is cancelled. The shift moved to another employee.`;
  return {
    subject: 'Shift Trade Cancelled',
    heading: 'Your Shift Trade Is Cancelled',
    statusColor: GREY,
    statusText: 'Cancelled',
    message,
    body: message,
  };
}
