import { describe, it, expect } from 'vitest';
import {
  buildWithdrawnNotice,
  checkWithdrawnTrade,
  type WithdrawnNoticeInput,
} from '../../supabase/functions/_shared/tradeWithdrawnNotice';

const base: WithdrawnNoticeInput = {
  cancelReason: 'manager',
  recipient: 'offerer',
  shiftLabel: 'Server',
  accepterName: 'Sam Lee',
  accepterHasShift: false,
  managerNote: null,
};

describe('checkWithdrawnTrade', () => {
  it('refuses a trade that is still open with 409', () => {
    expect(checkWithdrawnTrade({ status: 'open', cancel_reason: null })).toEqual({
      status: 409,
      error: expect.any(String),
    });
  });

  it('refuses a trade that is pending approval with 409', () => {
    expect(checkWithdrawnTrade({ status: 'pending_approval', cancel_reason: null })?.status).toBe(409);
  });

  it('refuses a trade that the employee cancelled (no cancel_reason) with 409', () => {
    expect(checkWithdrawnTrade({ status: 'cancelled', cancel_reason: null })?.status).toBe(409);
  });

  it('refuses an unknown cancel_reason with 409', () => {
    expect(checkWithdrawnTrade({ status: 'cancelled', cancel_reason: 'other' })?.status).toBe(409);
  });

  it('accepts a trade that a manager cancelled', () => {
    expect(checkWithdrawnTrade({ status: 'cancelled', cancel_reason: 'manager' })).toBeNull();
  });

  it('accepts a trade that a shift reassign cancelled', () => {
    expect(checkWithdrawnTrade({ status: 'cancelled', cancel_reason: 'shift_reassigned' })).toBeNull();
  });
});

describe('buildWithdrawnNotice: manager', () => {
  it('tells the offerer that a manager removed the trade and the shift is still theirs', () => {
    const n = buildWithdrawnNotice(base);
    expect(n.message).toBe(
      'A manager removed your shift trade for Server from the marketplace. The shift is still yours.',
    );
    expect(n.body).toBe(n.message);
    expect(n.subject).toBeTruthy();
    expect(n.heading).toBeTruthy();
  });

  it('adds the manager note to the body when one exists', () => {
    const n = buildWithdrawnNotice({ ...base, managerNote: 'Coverage is already set.' });
    expect(n.message).toBe(
      'A manager removed your shift trade for Server from the marketplace. The shift is still yours.',
    );
    expect(n.body).toContain('Coverage is already set.');
    expect(n.managerNote).toBe('Coverage is already set.');
  });

  it('ignores a blank manager note', () => {
    const n = buildWithdrawnNotice({ ...base, managerNote: '   ' });
    expect(n.body).toBe(n.message);
    expect(n.managerNote).toBeUndefined();
  });

  it('does not tell an accepter that the shift is still theirs', () => {
    const n = buildWithdrawnNotice({ ...base, recipient: 'accepter' });
    expect(n.message).not.toContain('The shift is still yours.');
    expect(n.message).toContain('A manager removed');
  });
});

describe('buildWithdrawnNotice: shift_reassigned', () => {
  const reassigned: WithdrawnNoticeInput = { ...base, cancelReason: 'shift_reassigned' };

  it('tells the offerer the shift moved to another employee', () => {
    const n = buildWithdrawnNotice(reassigned);
    expect(n.message).toBe(
      'Your shift trade for Server is cancelled. The shift moved to another employee.',
    );
  });

  it('tells an accepter who did not get the shift the same text', () => {
    const n = buildWithdrawnNotice({ ...reassigned, recipient: 'accepter' });
    expect(n.message).toBe(
      'Your shift trade for Server is cancelled. The shift moved to another employee.',
    );
  });

  it('does not add a manager note to a reassign notice', () => {
    const n = buildWithdrawnNotice({ ...reassigned, managerNote: 'old note' });
    expect(n.body).toBe(n.message);
  });

  it('works without a shift label', () => {
    const n = buildWithdrawnNotice({ ...reassigned, shiftLabel: undefined });
    expect(n.message).toBe('Your shift trade is cancelled. The shift moved to another employee.');
  });
});

describe('buildWithdrawnNotice: reassign to the accepter (D4)', () => {
  const toAccepter: WithdrawnNoticeInput = {
    ...base,
    cancelReason: 'shift_reassigned',
    accepterHasShift: true,
  };

  it('tells the accepter "The shift is now yours."', () => {
    const n = buildWithdrawnNotice({ ...toAccepter, recipient: 'accepter' });
    expect(n.message).toContain('The shift is now yours.');
    expect(n.message).not.toContain('moved to another employee');
  });

  it('tells the offerer "A manager gave this shift to {accepter}."', () => {
    const n = buildWithdrawnNotice(toAccepter);
    expect(n.message).toContain('A manager gave this shift to Sam Lee.');
    expect(n.message).not.toContain('moved to another employee');
  });

  it('uses a fallback name when the accepter name is empty', () => {
    const n = buildWithdrawnNotice({ ...toAccepter, accepterName: '' });
    expect(n.message).toContain('A manager gave this shift to the employee who accepted it.');
  });
});
