import type { ShiftTradeStatus } from '@/hooks/useShiftTrades';
import {
  AUTO_EXPIRED_NOTE,
  CANCEL_REASON_LABELS,
  type ShiftTradeCancelReason,
} from '@/lib/shiftTradeStatus';

export type TradeStepState = 'done' | 'current' | 'upcoming' | 'rejected';

export interface TradeStep {
  key: 'posted' | 'claimed' | 'review' | 'transferred';
  label: string;
  state: TradeStepState;
}

export interface PosterTradeProgress {
  /** Always four steps, in canonical order. */
  steps: TradeStep[];
  /** One-line status used as the stepper's accessible name and visible summary. */
  summary: string;
  outcome: 'active' | 'approved' | 'rejected' | 'withdrawn' | 'expired' | 'cancelled';
}

const FALLBACK_CLAIMANT = 'a teammate';

/** The fields of the accepter rule (design D4). */
export interface AccepterRuleFields {
  cancel_reason?: ShiftTradeCancelReason | null;
  accepted_by_employee_id?: string | null;
  offered_shift?: { employee_id?: string | null } | null;
}

/**
 * True when a reassign cancelled the trade and the shift went to the
 * accepter (design D4). A manager often moves the shift straight to the
 * accepter. Then the text must not say "moved to another employee".
 */
export function accepterGotShift(trade: AccepterRuleFields): boolean {
  const holder = trade.offered_shift?.employee_id;
  return (
    trade.cancel_reason === 'shift_reassigned' &&
    !!holder &&
    holder === trade.accepted_by_employee_id
  );
}

/**
 * Derive the poster-facing progress of a shift trade.
 *
 * Pure — no clock, no React. A `rejected` trade always has a claimant at the
 * DB level (rejection is only reachable from pending_approval, which sets
 * accepted_by atomically); the fallback name covers ghost rows where the
 * claimant employee was later deleted (FK is ON DELETE SET NULL).
 */
export function getPosterTradeProgress(trade: AccepterRuleFields & {
  status: ShiftTradeStatus;
  accepted_by?: { name: string } | null;
  manager_note?: string | null;
}): PosterTradeProgress {
  const claimant = trade.accepted_by?.name ?? FALLBACK_CLAIMANT;
  const claimedLabel = `Claimed by ${claimant}`;

  switch (trade.status) {
    case 'open':
      return {
        steps: [
          { key: 'posted', label: 'Posted', state: 'done' },
          { key: 'claimed', label: 'Waiting for a claimant', state: 'current' },
          { key: 'review', label: 'Manager review', state: 'upcoming' },
          { key: 'transferred', label: 'Transferred', state: 'upcoming' },
        ],
        summary: 'Posted — waiting for a claimant',
        outcome: 'active',
      };
    case 'pending_approval':
      return {
        steps: [
          { key: 'posted', label: 'Posted', state: 'done' },
          { key: 'claimed', label: claimedLabel, state: 'done' },
          { key: 'review', label: 'Manager review', state: 'current' },
          { key: 'transferred', label: 'Transferred', state: 'upcoming' },
        ],
        summary: `${claimedLabel} — awaiting manager review`,
        outcome: 'active',
      };
    case 'approved':
      return {
        steps: [
          { key: 'posted', label: 'Posted', state: 'done' },
          { key: 'claimed', label: claimedLabel, state: 'done' },
          { key: 'review', label: 'Manager review', state: 'done' },
          { key: 'transferred', label: 'Transferred', state: 'done' },
        ],
        summary: `Approved — shift transferred to ${claimant}`,
        outcome: 'approved',
      };
    case 'rejected':
      return {
        steps: [
          { key: 'posted', label: 'Posted', state: 'done' },
          { key: 'claimed', label: claimedLabel, state: 'done' },
          { key: 'review', label: 'Rejected', state: 'rejected' },
          { key: 'transferred', label: 'Transferred', state: 'upcoming' },
        ],
        summary: 'Rejected by manager',
        outcome: 'rejected',
      };
    case 'cancelled':
      // A server cancel (manager or reassign) has a cancel_reason. Check it
      // before the auto_expired marker, so the reason always wins.
      if (trade.cancel_reason) {
        return {
          steps: [
            { key: 'posted', label: 'Posted', state: 'done' },
            {
              key: 'claimed',
              label: trade.accepted_by ? claimedLabel : 'Claimed',
              state: trade.accepted_by ? 'done' : 'upcoming',
            },
            { key: 'review', label: 'Cancelled', state: 'rejected' },
            { key: 'transferred', label: 'Transferred', state: 'upcoming' },
          ],
          summary: accepterGotShift(trade)
            ? `A manager gave this shift to ${claimant}.`
            : CANCEL_REASON_LABELS[trade.cancel_reason],
          outcome: 'cancelled',
        };
      }
      // An auto-expired trade (expire_stale_shift_trades sets the marker)
      // must tell the poster the shift is still theirs. A plain cancel is
      // defensive only — the activity query excludes those.
      if (trade.manager_note === AUTO_EXPIRED_NOTE) {
        return {
          steps: [
            { key: 'posted', label: 'Posted', state: 'done' },
            { key: 'claimed', label: 'Nobody accepted', state: 'rejected' },
            { key: 'review', label: 'Manager review', state: 'upcoming' },
            { key: 'transferred', label: 'Transferred', state: 'upcoming' },
          ],
          summary: 'Expired — nobody accepted before the shift started. The shift is still yours.',
          outcome: 'expired',
        };
      }
      return {
        steps: [
          { key: 'posted', label: 'Posted', state: 'done' },
          { key: 'claimed', label: 'Claimed', state: 'upcoming' },
          { key: 'review', label: 'Manager review', state: 'upcoming' },
          { key: 'transferred', label: 'Transferred', state: 'upcoming' },
        ],
        summary: 'Withdrawn',
        outcome: 'withdrawn',
      };
  }
}

/**
 * Claimant-facing one-line status. The claimant sees a binary outcome, not the
 * pipeline, so no stepper. A server cancel shows its reason. When the
 * reassign gave the shift to the claimant, the line says so (design D4).
 * Other unreachable statuses return '' so callers can render nothing.
 */
export function getClaimantTradeStatusLine(
  status: ShiftTradeStatus,
  cancelReason?: ShiftTradeCancelReason | null,
  accepterHasShift = false,
): string {
  if (status === 'cancelled' && cancelReason) {
    if (cancelReason === 'shift_reassigned' && accepterHasShift) return 'The shift is now yours.';
    return CANCEL_REASON_LABELS[cancelReason];
  }
  switch (status) {
    case 'pending_approval':
      return 'Awaiting manager approval';
    case 'approved':
      return 'Approved — this shift is on your schedule';
    case 'rejected':
      return 'Declined';
    default:
      return '';
  }
}
