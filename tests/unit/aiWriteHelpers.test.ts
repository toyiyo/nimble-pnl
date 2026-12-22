import { describe, it, expect } from 'vitest';

import { CONTROL_KEYS, stripControlKeys } from '@/lib/aiWriteControlKeys';
import { writeToolTitle } from '@/lib/aiWriteToolTitle';

describe('writeToolTitle', () => {
  it('makes a sentence-case title from a tool name', () => {
    expect(writeToolTitle('delete_time_punch')).toBe('Delete time punch');
    expect(writeToolTitle('x')).toBe('X');
  });
});

describe('stripControlKeys', () => {
  it('deletes preview, confirmed and preview_token and keeps the payload', () => {
    expect(
      stripControlKeys({ preview: true, confirmed: false, preview_token: 't', punch_id: 'p-1', note: null })
    ).toEqual({ punch_id: 'p-1', note: null });
  });

  it('lists the 3 control keys', () => {
    expect([...CONTROL_KEYS].sort()).toEqual(['confirmed', 'preview', 'preview_token']);
  });
});
