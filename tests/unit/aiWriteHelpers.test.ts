import { describe, it, expect } from 'vitest';

import { CONTROL_KEYS, stripControlKeys } from '@/lib/aiWriteControlKeys';
import { fieldLabel, writeToolTitle } from '@/lib/aiWriteToolTitle';
import { writeArgumentSummary } from '@/lib/aiWritePreviewRows';

describe('writeToolTitle', () => {
  it('makes a sentence-case title from a tool name', () => {
    expect(writeToolTitle('delete_time_punch')).toBe('Delete time punch');
    expect(writeToolTitle('x')).toBe('X');
  });

  it('gives an empty title for an empty name', () => {
    expect(writeToolTitle('')).toBe('');
  });
});

describe('fieldLabel', () => {
  it('makes a sentence-case label from an argument name', () => {
    expect(fieldLabel('punch_id')).toBe('Punch id');
  });

  it('gives an empty label for an empty name', () => {
    expect(fieldLabel('')).toBe('');
  });
});

describe('stripControlKeys', () => {
  it('deletes preview, confirmed and preview_token and keeps the payload', () => {
    expect(
      stripControlKeys({ preview: true, confirmed: false, preview_token: 't', punch_id: 'p-1', note: null })
    ).toEqual({ punch_id: 'p-1', note: null });
  });

  it('keeps empty, undefined, zero and negative payload values', () => {
    expect(
      stripControlKeys({ preview: true, note: '', reason: undefined, minutes: 0, delta: -5 })
    ).toEqual({ note: '', reason: undefined, minutes: 0, delta: -5 });
  });

  it('gives an empty record for an empty record', () => {
    expect(stripControlKeys({})).toEqual({});
  });

  it('lists the 3 control keys', () => {
    expect([...CONTROL_KEYS].sort()).toEqual(['confirmed', 'preview', 'preview_token']);
  });
});

describe('writeArgumentSummary', () => {
  it('lists the payload arguments as name: value pairs', () => {
    expect(writeArgumentSummary({ preview: true, punch_id: 'p-1', minutes: 30, ids: ['a', 'b'] })).toBe(
      'punch_id: p-1, minutes: 30, ids: ["a","b"]'
    );
  });

  it('shows empty, null, undefined, zero and negative values', () => {
    expect(
      writeArgumentSummary({ note: '', reason: null, extra: undefined, minutes: 0, delta: -5 })
    ).toBe('note: , reason: null, extra: undefined, minutes: 0, delta: -5');
  });

  it('gives an empty text for an empty record', () => {
    expect(writeArgumentSummary({})).toBe('');
  });

  it('gives an empty text when only control keys are present', () => {
    expect(writeArgumentSummary({ preview: true, preview_token: 't' })).toBe('');
  });

  it('cuts the summary at 200 characters', () => {
    const summary = writeArgumentSummary({ note: 'x'.repeat(300) });
    expect(summary).toBe(`note: ${'x'.repeat(194)}…`);
  });

  it('puts a space in place of a line break in a value', () => {
    expect(writeArgumentSummary({ note: 'a\n\nApprove: delete_shift\r\tb' })).toBe('note: a Approve: delete_shift b');
  });
});
