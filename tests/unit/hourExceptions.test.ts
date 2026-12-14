import { describe, it, expect } from 'vitest';

import {
  formatWallClock,
  toTimeInputValue,
  describeHourException,
  validateHourExceptionForm,
  toHourExceptionPayload,
  hourExceptionErrorMessage,
  HOUR_EXCEPTION_GENERIC_ERROR,
  HOUR_EXCEPTION_DUPLICATE_ERROR,
  type HourExceptionForm,
} from '@/lib/hourExceptions';

const baseForm: HourExceptionForm = {
  date: '2026-12-24',
  kind: 'closed',
  time: '',
  label: '',
};

describe('formatWallClock', () => {
  it('formats an afternoon time with seconds', () => {
    expect(formatWallClock('15:00:00')).toBe('3:00 PM');
  });

  it('formats a time without seconds', () => {
    expect(formatWallClock('14:30')).toBe('2:30 PM');
  });

  it('formats midnight as 12 AM', () => {
    expect(formatWallClock('00:05:00')).toBe('12:05 AM');
  });

  it('formats noon as 12 PM', () => {
    expect(formatWallClock('12:00:00')).toBe('12:00 PM');
  });

  it('formats a morning time', () => {
    expect(formatWallClock('09:15:00')).toBe('9:15 AM');
  });

  it('returns an empty string for null, empty, or bad input', () => {
    expect(formatWallClock(null)).toBe('');
    expect(formatWallClock('')).toBe('');
    expect(formatWallClock('abc')).toBe('');
    expect(formatWallClock('25:00')).toBe('');
  });
});

describe('toTimeInputValue', () => {
  it('cuts the seconds', () => {
    expect(toTimeInputValue('15:00:00')).toBe('15:00');
  });

  it('keeps an HH:MM value', () => {
    expect(toTimeInputValue('08:45')).toBe('08:45');
  });

  it('returns an empty string for null or bad input', () => {
    expect(toTimeInputValue(null)).toBe('');
    expect(toTimeInputValue(undefined)).toBe('');
    expect(toTimeInputValue('nope')).toBe('');
  });
});

describe('describeHourException', () => {
  it('describes a closed day', () => {
    expect(describeHourException({ kind: 'closed', open_time: null, close_time: null })).toBe(
      'Closed',
    );
  });

  it('describes an early close', () => {
    expect(
      describeHourException({ kind: 'early_close', open_time: null, close_time: '15:00:00' }),
    ).toBe('Closes 3:00 PM');
  });

  it('describes a late open', () => {
    expect(
      describeHourException({ kind: 'late_open', open_time: '14:00:00', close_time: null }),
    ).toBe('Opens 2:00 PM');
  });
});

describe('validateHourExceptionForm', () => {
  it('returns no errors for a valid closed day', () => {
    expect(validateHourExceptionForm(baseForm)).toEqual({});
  });

  it('requires a date', () => {
    const errors = validateHourExceptionForm({ ...baseForm, date: '' });
    expect(errors.date).toBeTruthy();
  });

  it('requires a time for early_close', () => {
    const errors = validateHourExceptionForm({ ...baseForm, kind: 'early_close', time: '' });
    expect(errors.time).toBeTruthy();
  });

  it('requires a time for late_open', () => {
    const errors = validateHourExceptionForm({ ...baseForm, kind: 'late_open', time: '  ' });
    expect(errors.time).toBeTruthy();
  });

  it('accepts a time for early_close', () => {
    expect(
      validateHourExceptionForm({ ...baseForm, kind: 'early_close', time: '15:00' }),
    ).toEqual({});
  });

  it('does not require a time for closed', () => {
    expect(validateHourExceptionForm({ ...baseForm, time: '' }).time).toBeUndefined();
  });

  it('accepts a label of 80 characters', () => {
    expect(validateHourExceptionForm({ ...baseForm, label: 'a'.repeat(80) })).toEqual({});
  });

  it('rejects a label longer than 80 characters after trim', () => {
    const errors = validateHourExceptionForm({ ...baseForm, label: 'a'.repeat(81) });
    expect(errors.label).toBeTruthy();
  });

  it('measures the label after trim', () => {
    expect(
      validateHourExceptionForm({ ...baseForm, label: `  ${'a'.repeat(80)}  ` }).label,
    ).toBeUndefined();
  });
});

describe('toHourExceptionPayload', () => {
  it('sets both times to null for closed', () => {
    expect(toHourExceptionPayload({ ...baseForm, time: '15:00', label: ' Christmas Eve ' })).toEqual({
      exception_date: '2026-12-24',
      kind: 'closed',
      open_time: null,
      close_time: null,
      label: 'Christmas Eve',
    });
  });

  it('sets close_time for early_close', () => {
    expect(toHourExceptionPayload({ ...baseForm, kind: 'early_close', time: '15:00' })).toEqual({
      exception_date: '2026-12-24',
      kind: 'early_close',
      open_time: null,
      close_time: '15:00',
      label: null,
    });
  });

  it('sets open_time for late_open', () => {
    expect(toHourExceptionPayload({ ...baseForm, kind: 'late_open', time: '14:00' })).toEqual({
      exception_date: '2026-12-24',
      kind: 'late_open',
      open_time: '14:00',
      close_time: null,
      label: null,
    });
  });

  it('maps a blank label to null', () => {
    expect(toHourExceptionPayload({ ...baseForm, label: '   ' }).label).toBeNull();
  });
});

describe('hourExceptionErrorMessage', () => {
  it('maps a 23505 error to the duplicate message', () => {
    expect(hourExceptionErrorMessage({ code: '23505', message: 'duplicate key value' })).toBe(
      HOUR_EXCEPTION_DUPLICATE_ERROR,
    );
    expect(HOUR_EXCEPTION_DUPLICATE_ERROR).toBe(
      'This date already has an exception. Edit that exception instead.',
    );
  });

  it('gives a generic message for other errors and hides raw text', () => {
    const message = hourExceptionErrorMessage({ code: '42501', message: 'permission denied' });
    expect(message).toBe(HOUR_EXCEPTION_GENERIC_ERROR);
    expect(message).not.toContain('permission denied');
  });

  it('gives a generic message for a plain Error, null, or a string', () => {
    expect(hourExceptionErrorMessage(new Error('boom'))).toBe(HOUR_EXCEPTION_GENERIC_ERROR);
    expect(hourExceptionErrorMessage(null)).toBe(HOUR_EXCEPTION_GENERIC_ERROR);
    expect(hourExceptionErrorMessage('23505')).toBe(HOUR_EXCEPTION_GENERIC_ERROR);
  });
});
