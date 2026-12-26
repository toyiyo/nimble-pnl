import { describe, it, expect } from 'vitest';

import {
  RATE_LIMITS,
  commissionItemKey,
  validateRate,
  validateSetupRules,
  type SetupRuleRow,
} from '@/lib/commissions/ruleValidation';

describe('validateRate: flat ($ per item)', () => {
  it('accepts a whole dollar amount', () => {
    expect(validateRate('flat', '3')).toEqual({ ok: true, rate: 3 });
  });

  it('accepts cents', () => {
    expect(validateRate('flat', '3.25')).toEqual({ ok: true, rate: 3.25 });
  });

  it('accepts the upper limit of 1000', () => {
    expect(validateRate('flat', '1000')).toEqual({ ok: true, rate: 1000 });
  });

  it('rejects a value above 1000', () => {
    expect(validateRate('flat', '1000.01')).toEqual({ ok: false, error: 'Enter $1,000 or less.' });
  });

  it('rejects more than 2 decimal places', () => {
    expect(validateRate('flat', '3.125')).toEqual({
      ok: false,
      error: 'Use 2 decimal places or fewer.',
    });
  });
});

describe('validateRate: percent (% of sale)', () => {
  it('accepts a whole percent', () => {
    expect(validateRate('percent', '10')).toEqual({ ok: true, rate: 10 });
  });

  it('accepts up to 3 decimal places', () => {
    expect(validateRate('percent', '2.125')).toEqual({ ok: true, rate: 2.125 });
  });

  it('accepts the upper limit of 100', () => {
    expect(validateRate('percent', '100')).toEqual({ ok: true, rate: 100 });
  });

  it('rejects a value above 100', () => {
    expect(validateRate('percent', '100.5')).toEqual({ ok: false, error: 'Enter 100% or less.' });
  });

  it('rejects more than 3 decimal places', () => {
    expect(validateRate('percent', '2.1255')).toEqual({
      ok: false,
      error: 'Use 3 decimal places or fewer.',
    });
  });
});

describe('validateRate: shared rules', () => {
  it('rejects an empty value', () => {
    expect(validateRate('flat', '')).toEqual({ ok: false, error: 'Enter a rate.' });
  });

  it('rejects a value of spaces only', () => {
    expect(validateRate('percent', '   ')).toEqual({ ok: false, error: 'Enter a rate.' });
  });

  it('trims spaces around a valid value', () => {
    expect(validateRate('flat', ' 4.00 ')).toEqual({ ok: true, rate: 4 });
  });

  it('accepts a leading decimal point', () => {
    expect(validateRate('flat', '.5')).toEqual({ ok: true, rate: 0.5 });
  });

  it.each(['0', '0.00', '.0'])('rejects zero (%s)', (raw) => {
    expect(validateRate('flat', raw)).toEqual({ ok: false, error: 'Enter a rate above 0.' });
  });

  it.each(['abc', '-1', '1e3', '1,000', '$3', '3%', '1.2.3', 'Infinity', 'NaN'])(
    'rejects a value that is not a plain number (%s)',
    (raw) => {
      expect(validateRate('flat', raw)).toEqual({ ok: false, error: 'Enter a number.' });
    },
  );

  it('uses the limits of the commission_rules CHECK (D1)', () => {
    expect(RATE_LIMITS).toEqual({ flat: 1000, percent: 100 });
  });
});

describe('validateSetupRules', () => {
  const row = (over: Partial<SetupRuleRow> = {}): SetupRuleRow => ({
    item_name: 'Sm Rnd Custom',
    rate_type: 'flat',
    rate: '3.00',
    ...over,
  });

  it('blocks Next when no item is picked', () => {
    const result = validateSetupRules([]);
    expect(result.canContinue).toBe(false);
    expect(result.errors).toEqual([]);
    expect(result.rules).toEqual([]);
  });

  it('allows Next when each row has a valid rate', () => {
    const result = validateSetupRules([
      row(),
      row({ item_name: 'Lg Rnd Custom', rate_type: 'percent', rate: '5' }),
    ]);
    expect(result.canContinue).toBe(true);
    expect(result.errors).toEqual([null, null]);
    expect(result.rules).toEqual([
      { item_name: 'Sm Rnd Custom', rate_type: 'flat', rate: 3 },
      { item_name: 'Lg Rnd Custom', rate_type: 'percent', rate: 5 },
    ]);
  });

  it('blocks Next and gives the error of each bad row', () => {
    const result = validateSetupRules([
      row(),
      row({ item_name: 'Lg Rnd Custom', rate: '' }),
      row({ item_name: 'Wings', rate_type: 'percent', rate: '150' }),
    ]);
    expect(result.canContinue).toBe(false);
    expect(result.errors).toEqual([null, 'Enter a rate.', 'Enter 100% or less.']);
    expect(result.rules).toEqual([]);
  });

  it('checks the same rate again when the type changes', () => {
    expect(validateSetupRules([row({ rate: '150' })]).canContinue).toBe(true);
    expect(validateSetupRules([row({ rate_type: 'percent', rate: '150' })]).canContinue).toBe(false);
  });
});

describe('commissionItemKey', () => {
  it('matches the SQL commission_item_key: trim, lower case, one space', () => {
    expect(commissionItemKey('  Sm   Rnd\tCustom ')).toBe('sm rnd custom');
  });

  it('gives the same key for two spellings of one item', () => {
    expect(commissionItemKey('LG RND CUSTOM')).toBe(commissionItemKey('Lg Rnd  Custom'));
  });
});
