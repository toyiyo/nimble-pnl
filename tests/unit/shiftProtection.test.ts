import { describe, it, expect } from 'vitest';

import {
  PickupRefusedError,
  PolicyWarningError,
  SHIFT_PROTECTION_DEFAULTS,
  dateOnlyInTimeZone,
  throwIfPolicyBlocked,
  tradeDeadlineFinding,
  timeoffNoticeFinding,
  parseShiftProtectionError,
  parsePolicyFindings,
  primaryFinding,
  type PolicyFinding,
  type ShiftProtectionSettings,
} from '@/lib/shiftProtection';

const settings = (overrides: Partial<ShiftProtectionSettings>): ShiftProtectionSettings => ({
  ...SHIFT_PROTECTION_DEFAULTS,
  ...overrides,
});

describe('tradeDeadlineFinding', () => {
  const now = new Date('2026-09-03T12:00:00Z');

  it('returns null when the mode is off', () => {
    const s = settings({ trade_deadline_mode: 'off', trade_deadline_hours: 24 });
    expect(tradeDeadlineFinding(s, '2026-09-03T18:00:00Z', now)).toBeNull();
  });

  it('returns null when the shift start is outside the window', () => {
    const s = settings({ trade_deadline_mode: 'warn', trade_deadline_hours: 24 });
    // Starts in 48 hours.
    expect(tradeDeadlineFinding(s, '2026-09-05T12:00:00Z', now)).toBeNull();
  });

  it('flags exactly at the window boundary, like the server checks', () => {
    const s = settings({ trade_deadline_mode: 'warn', trade_deadline_hours: 24 });
    // Starts in exactly 24 hours; the server flags `now() >= start - window`.
    expect(tradeDeadlineFinding(s, '2026-09-04T12:00:00Z', now)).not.toBeNull();
  });

  it('returns a warn finding inside the window', () => {
    const s = settings({ trade_deadline_mode: 'warn', trade_deadline_hours: 24 });
    const finding = tradeDeadlineFinding(s, '2026-09-04T09:00:00Z', now);
    expect(finding).not.toBeNull();
    expect(finding?.rule).toBe('trade_deadline');
    expect(finding?.mode).toBe('warn');
    expect(finding?.message).toContain('21');
  });

  it('returns a block finding when the mode is block', () => {
    const s = settings({ trade_deadline_mode: 'block', trade_deadline_hours: 24 });
    const finding = tradeDeadlineFinding(s, '2026-09-03T18:00:00Z', now);
    expect(finding?.mode).toBe('block');
  });

  it('reports a started shift with dedicated copy', () => {
    const s = settings({ trade_deadline_mode: 'warn', trade_deadline_hours: 24 });
    const finding = tradeDeadlineFinding(s, '2026-09-03T10:00:00Z', now);
    expect(finding).not.toBeNull();
    expect(finding?.message.toLowerCase()).toContain('started');
  });

  it('returns null for an invalid start time', () => {
    const s = settings({ trade_deadline_mode: 'warn', trade_deadline_hours: 24 });
    expect(tradeDeadlineFinding(s, 'not-a-date', now)).toBeNull();
    expect(tradeDeadlineFinding(s, undefined, now)).toBeNull();
  });
});

describe('timeoffNoticeFinding', () => {
  const today = '2026-09-03';

  it('returns null when the mode is off', () => {
    const s = settings({ timeoff_notice_mode: 'off', timeoff_notice_days: 7 });
    expect(timeoffNoticeFinding(s, '2026-09-04', today)).toBeNull();
  });

  it('returns null when the start date honors the notice', () => {
    const s = settings({ timeoff_notice_mode: 'warn', timeoff_notice_days: 7 });
    // Exactly 7 days out satisfies a 7-day notice.
    expect(timeoffNoticeFinding(s, '2026-09-10', today)).toBeNull();
    expect(timeoffNoticeFinding(s, '2026-10-01', today)).toBeNull();
  });

  it('returns a finding inside the notice window', () => {
    const s = settings({ timeoff_notice_mode: 'warn', timeoff_notice_days: 7 });
    const finding = timeoffNoticeFinding(s, '2026-09-09', today);
    expect(finding).not.toBeNull();
    expect(finding?.rule).toBe('timeoff_notice');
    expect(finding?.mode).toBe('warn');
    expect(finding?.message).toContain('7');
  });

  it('returns a finding for a same-day start', () => {
    const s = settings({ timeoff_notice_mode: 'block', timeoff_notice_days: 7 });
    const finding = timeoffNoticeFinding(s, today, today);
    expect(finding?.mode).toBe('block');
  });

  it('returns null for an invalid date', () => {
    const s = settings({ timeoff_notice_mode: 'warn', timeoff_notice_days: 7 });
    expect(timeoffNoticeFinding(s, 'nope', today)).toBeNull();
    expect(timeoffNoticeFinding(s, undefined, today)).toBeNull();
  });
});

describe('dateOnlyInTimeZone', () => {
  it('formats the date in the given timezone', () => {
    // 2026-09-03T03:00Z is still 2026-09-02 in Chicago.
    const instant = new Date('2026-09-03T03:00:00Z');
    expect(dateOnlyInTimeZone(instant, 'America/Chicago')).toBe('2026-09-02');
    expect(dateOnlyInTimeZone(instant, 'UTC')).toBe('2026-09-03');
  });

  it('falls back to the device zone for a garbage timezone', () => {
    const instant = new Date('2026-09-03T12:00:00Z');
    expect(dateOnlyInTimeZone(instant, 'Not/AZone')).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});

describe('throwIfPolicyBlocked', () => {
  const finding: PolicyFinding = {
    rule: 'timeoff_notice',
    mode: 'warn',
    message: 'Too short notice.',
  };

  it('returns on a success result', () => {
    expect(() => throwIfPolicyBlocked({ success: true }, 'fallback')).not.toThrow();
  });

  it('throws PolicyWarningError with the findings on policy_warning', () => {
    let caught: unknown;
    try {
      throwIfPolicyBlocked({ success: false, code: 'policy_warning', warnings: [finding] }, 'fallback');
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(PolicyWarningError);
    expect((caught as PolicyWarningError).warnings).toEqual([finding]);
    expect((caught as PolicyWarningError).message).toBe('Too short notice.');
  });

  it('throws a plain Error with the server message', () => {
    expect(() => throwIfPolicyBlocked({ success: false, error: 'Request not found' }, 'fallback'))
      .toThrowError('Request not found');
  });

  it('throws the fallback for a null result', () => {
    expect(() => throwIfPolicyBlocked(null, 'fallback')).toThrowError('fallback');
  });
});

describe('parseShiftProtectionError', () => {
  it('parses a prefixed trigger message', () => {
    const parsed = parseShiftProtectionError(
      'shift_protection:timeoff_notice This restaurant needs 7 days of notice for time off.'
    );
    expect(parsed).toEqual({
      rule: 'timeoff_notice',
      message: 'This restaurant needs 7 days of notice for time off.',
    });
  });

  it('parses a message embedded in Postgres decoration', () => {
    const parsed = parseShiftProtectionError(
      'P0001: shift_protection:trade_deadline Trades close 24 hours before the shift.'
    );
    expect(parsed?.rule).toBe('trade_deadline');
    expect(parsed?.message).toBe('Trades close 24 hours before the shift.');
  });

  it('returns null for an unrelated message', () => {
    expect(parseShiftProtectionError('duplicate key value violates unique constraint')).toBeNull();
    expect(parseShiftProtectionError('')).toBeNull();
  });
});

describe('throwIfPolicyBlocked with pickup_refused', () => {
  const block: PolicyFinding = {
    rule: 'position_mismatch',
    mode: 'block',
    message: 'This shift is for Cook. Your position is Server.',
  };
  const warn: PolicyFinding = {
    rule: 'weekly_overtime',
    mode: 'warn',
    message: 'This shift takes you to 46 h this week. The overtime limit is 40 h.',
  };

  it('throws PickupRefusedError with every reason', () => {
    let caught: unknown;
    try {
      throwIfPolicyBlocked(
        { success: false, code: 'pickup_refused', error: block.message, reasons: [block, warn] },
        'fallback',
      );
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(PickupRefusedError);
    expect(caught).toBeInstanceOf(Error);
    expect((caught as PickupRefusedError).reasons).toEqual([block, warn]);
    expect((caught as PickupRefusedError).message).toBe(block.message);
    expect((caught as PickupRefusedError).name).toBe('PickupRefusedError');
  });

  it('uses the first reason as the message when the error text is missing', () => {
    let caught: unknown;
    try {
      throwIfPolicyBlocked({ success: false, code: 'pickup_refused', reasons: [block] }, 'fallback');
    } catch (error) {
      caught = error;
    }
    expect((caught as PickupRefusedError).message).toBe(block.message);
  });

  it('gives an empty reasons array when the server sends none', () => {
    let caught: unknown;
    try {
      throwIfPolicyBlocked({ success: false, code: 'pickup_refused' }, 'fallback');
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(PickupRefusedError);
    expect((caught as PickupRefusedError).reasons).toEqual([]);
    expect((caught as PickupRefusedError).message).toBe('fallback');
  });
});

describe('primaryFinding', () => {
  const warn: PolicyFinding = { rule: 'position_mismatch', mode: 'warn', message: 'warn text' };
  const block: PolicyFinding = { rule: 'weekly_overtime', mode: 'block', message: 'block text' };

  it('picks the first block finding, also after a warn finding', () => {
    expect(primaryFinding([warn, block])).toBe(block);
  });

  it('falls back to the first finding when no finding blocks', () => {
    expect(primaryFinding([warn])).toBe(warn);
  });

  it('gives undefined for an empty list', () => {
    expect(primaryFinding([])).toBeUndefined();
  });

  it('gives the block reason as the PickupRefusedError message when the error text is missing', () => {
    let caught: unknown;
    try {
      throwIfPolicyBlocked({ success: false, code: 'pickup_refused', reasons: [warn, block] }, 'fallback');
    } catch (error) {
      caught = error;
    }
    expect((caught as PickupRefusedError).message).toBe('block text');
  });
});

describe('parsePolicyFindings', () => {
  it('keeps the valid findings in order', () => {
    const findings = [
      { rule: 'overlap', mode: 'block', message: 'a' },
      { rule: 'weekly_overtime', mode: 'warn', message: 'b' },
    ];
    expect(parsePolicyFindings(findings)).toEqual(findings);
  });

  it('deletes an entry with no rule, a bad mode, or no message', () => {
    expect(
      parsePolicyFindings([
        { mode: 'block', message: 'a' },
        { rule: 'overlap', mode: 'off', message: 'b' },
        { rule: 'overlap', mode: 'block' },
        null,
        'overlap',
        { rule: 'overlap', mode: 'block', message: 'kept' },
      ]),
    ).toEqual([{ rule: 'overlap', mode: 'block', message: 'kept' }]);
  });

  it('keeps a block finding with an unknown rule, so the client fails closed', () => {
    const findings = [{ rule: 'availability_conflict', mode: 'block', message: 'Not available.' }];
    expect(parsePolicyFindings(findings)).toEqual(findings);
  });

  it('gives an empty list for a value that is not an array', () => {
    expect(parsePolicyFindings(null)).toEqual([]);
    expect(parsePolicyFindings({ rule: 'overlap' })).toEqual([]);
  });
});

describe('SHIFT_PROTECTION_DEFAULTS trade pickup modes', () => {
  it('turns the position and overtime rules off', () => {
    expect(SHIFT_PROTECTION_DEFAULTS.trade_position_mode).toBe('off');
    expect(SHIFT_PROTECTION_DEFAULTS.trade_overtime_mode).toBe('off');
  });
});
