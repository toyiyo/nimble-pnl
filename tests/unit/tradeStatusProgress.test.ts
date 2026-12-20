import { describe, it, expect } from 'vitest';
import {
  accepterGotShift,
  getPosterTradeProgress,
  getClaimantTradeStatusLine,
} from '@/lib/tradeStatusProgress';

const CLAIMANT = { name: 'Jordan' };

describe('getPosterTradeProgress', () => {
  it('open: posted done, claimed current with waiting label', () => {
    const p = getPosterTradeProgress({ status: 'open', accepted_by: null });
    expect(p.steps.map((s) => s.key)).toEqual(['posted', 'claimed', 'review', 'transferred']);
    expect(p.steps[0].state).toBe('done');
    expect(p.steps[1].state).toBe('current');
    expect(p.steps[1].label).toBe('Waiting for a claimant');
    expect(p.steps[2].state).toBe('upcoming');
    expect(p.steps[3].state).toBe('upcoming');
    expect(p.summary).toBe('Posted — waiting for a claimant');
    expect(p.outcome).toBe('active');
  });

  it('pending_approval: claimed done with claimant name, review current', () => {
    const p = getPosterTradeProgress({ status: 'pending_approval', accepted_by: CLAIMANT });
    expect(p.steps[0].state).toBe('done');
    expect(p.steps[1].state).toBe('done');
    expect(p.steps[1].label).toBe('Claimed by Jordan');
    expect(p.steps[2].state).toBe('current');
    expect(p.steps[3].state).toBe('upcoming');
    expect(p.summary).toBe('Claimed by Jordan — awaiting manager review');
    expect(p.outcome).toBe('active');
  });

  it('approved: all steps done, summary names the claimant', () => {
    const p = getPosterTradeProgress({ status: 'approved', accepted_by: CLAIMANT });
    expect(p.steps.every((s) => s.state === 'done')).toBe(true);
    expect(p.summary).toBe('Approved — shift transferred to Jordan');
    expect(p.outcome).toBe('approved');
  });

  it('rejected: review step rejected, transferred stays upcoming', () => {
    const p = getPosterTradeProgress({ status: 'rejected', accepted_by: CLAIMANT });
    expect(p.steps[0].state).toBe('done');
    expect(p.steps[1].state).toBe('done');
    expect(p.steps[2].state).toBe('rejected');
    expect(p.steps[3].state).toBe('upcoming');
    expect(p.summary).toBe('Rejected by manager');
    expect(p.outcome).toBe('rejected');
  });

  it('ghost claimant (null accepted_by past open) degrades to "a teammate"', () => {
    const p = getPosterTradeProgress({ status: 'pending_approval', accepted_by: null });
    expect(p.steps[1].label).toBe('Claimed by a teammate');
    expect(p.summary).toBe('Claimed by a teammate — awaiting manager review');
  });

  it('cancelled (defensive — excluded by the query): withdrawn outcome', () => {
    const p = getPosterTradeProgress({ status: 'cancelled', accepted_by: null });
    expect(p.outcome).toBe('withdrawn');
    expect(p.summary).toBe('Withdrawn');
    expect(p.steps[0].state).toBe('done');
    expect(p.steps.slice(1).every((s) => s.state === 'upcoming')).toBe(true);
  });

  it('cancelled + auto_expired marker → expired outcome with the ownership copy', () => {
    const p = getPosterTradeProgress({
      status: 'cancelled',
      accepted_by: null,
      manager_note: 'auto_expired',
    });
    expect(p.outcome).toBe('expired');
    expect(p.summary).toBe(
      'Expired — nobody accepted before the shift started. The shift is still yours.'
    );
    expect(p.steps[1]).toEqual({ key: 'claimed', label: 'Nobody accepted', state: 'rejected' });
  });

  it('cancelled with an unrelated manager note stays withdrawn', () => {
    const p = getPosterTradeProgress({
      status: 'cancelled',
      accepted_by: null,
      manager_note: 'other note',
    });
    expect(p.outcome).toBe('withdrawn');
  });

  it('always returns exactly four steps in canonical order', () => {
    for (const status of ['open', 'pending_approval', 'approved', 'rejected', 'cancelled'] as const) {
      const p = getPosterTradeProgress({ status, accepted_by: CLAIMANT });
      expect(p.steps.map((s) => s.key)).toEqual(['posted', 'claimed', 'review', 'transferred']);
    }
  });
});

describe('getClaimantTradeStatusLine', () => {
  it('pending_approval → awaiting approval', () => {
    expect(getClaimantTradeStatusLine({ status: 'pending_approval' })).toBe('Awaiting manager approval');
  });
  it('approved → shift on your schedule', () => {
    expect(getClaimantTradeStatusLine({ status: 'approved' })).toBe('Approved — this shift is on your schedule');
  });
  it('rejected → declined', () => {
    expect(getClaimantTradeStatusLine({ status: 'rejected' })).toBe('Declined');
  });
  it('unreachable statuses return empty string (defensive)', () => {
    expect(getClaimantTradeStatusLine({ status: 'open' })).toBe('');
    expect(getClaimantTradeStatusLine({ status: 'cancelled' })).toBe('');
  });
});

describe('cancel reasons', () => {
  it('poster: a manager cancel shows "Cancelled by a manager"', () => {
    const p = getPosterTradeProgress({ status: 'cancelled', cancel_reason: 'manager', accepted_by: null });
    expect(p.summary).toBe('Cancelled by a manager');
    expect(p.outcome).toBe('cancelled');
  });

  it('poster: a reassign cancel shows "Shift moved to another employee"', () => {
    const p = getPosterTradeProgress({
      status: 'cancelled',
      cancel_reason: 'shift_reassigned',
      accepted_by: null,
    });
    expect(p.summary).toBe('Shift moved to another employee');
    expect(p.outcome).toBe('cancelled');
  });

  it('poster: cancel_reason manager wins over the auto_expired note', () => {
    const p = getPosterTradeProgress({
      status: 'cancelled',
      cancel_reason: 'manager',
      manager_note: 'auto_expired',
      accepted_by: null,
    });
    expect(p.summary).toBe('Cancelled by a manager');
  });

  it('poster: a cancel with no reason and the auto_expired note stays expired', () => {
    const p = getPosterTradeProgress({
      status: 'cancelled',
      cancel_reason: null,
      manager_note: 'auto_expired',
      accepted_by: null,
    });
    expect(p.outcome).toBe('expired');
  });

  it('accepter: a manager cancel shows "Cancelled by a manager"', () => {
    expect(getClaimantTradeStatusLine({ status: 'cancelled', cancel_reason: 'manager' })).toBe('Cancelled by a manager');
  });

  it('accepter: a reassign cancel shows "Shift moved to another employee"', () => {
    expect(getClaimantTradeStatusLine({ status: 'cancelled', cancel_reason: 'shift_reassigned' })).toBe(
      'Shift moved to another employee',
    );
  });

  it('accepter: a cancel with no reason stays empty', () => {
    expect(getClaimantTradeStatusLine({ status: 'cancelled', cancel_reason: null })).toBe('');
  });
});

describe('the accepter rule of a reassign (D4)', () => {
  const reassignedToAccepter = {
    status: 'cancelled' as const,
    cancel_reason: 'shift_reassigned' as const,
    accepted_by: CLAIMANT,
    accepted_by_employee_id: 'emp-b',
    offered_shift: { employee_id: 'emp-b' },
  };

  it('is true when the shift holder is the accepter', () => {
    expect(accepterGotShift(reassignedToAccepter)).toBe(true);
  });

  it('is false when the shift moved to a third employee', () => {
    expect(accepterGotShift({ ...reassignedToAccepter, offered_shift: { employee_id: 'emp-c' } })).toBe(false);
  });

  it('is false with no accepter or no holder', () => {
    expect(accepterGotShift({ ...reassignedToAccepter, accepted_by_employee_id: null })).toBe(false);
    expect(accepterGotShift({ ...reassignedToAccepter, offered_shift: { employee_id: null } })).toBe(false);
    expect(accepterGotShift({ ...reassignedToAccepter, offered_shift: null })).toBe(false);
  });

  it('is false for a manager cancel', () => {
    expect(accepterGotShift({ ...reassignedToAccepter, cancel_reason: 'manager' })).toBe(false);
  });

  it('poster: shows "A manager gave this shift to {accepter}."', () => {
    const p = getPosterTradeProgress(reassignedToAccepter);
    expect(p.summary).toBe('A manager gave this shift to Jordan.');
    expect(p.outcome).toBe('cancelled');
  });

  it('poster: a reassign to a third employee keeps the reassign text', () => {
    const p = getPosterTradeProgress({ ...reassignedToAccepter, offered_shift: { employee_id: 'emp-c' } });
    expect(p.summary).toBe('Shift moved to another employee');
  });

  it('accepter: a reassign to a third employee keeps the reassign text', () => {
    expect(
      getClaimantTradeStatusLine({ ...reassignedToAccepter, offered_shift: { employee_id: 'emp-c' } }),
    ).toBe('Shift moved to another employee');
  });

  it('accepter: shows "The shift is now yours."', () => {
    expect(getClaimantTradeStatusLine(reassignedToAccepter)).toBe(
      'The shift is now yours.',
    );
  });

  it('accepter: a manager cancel keeps its text when the accepter holds the shift', () => {
    expect(getClaimantTradeStatusLine({ ...reassignedToAccepter, cancel_reason: 'manager' })).toBe(
      'Cancelled by a manager',
    );
  });
});
