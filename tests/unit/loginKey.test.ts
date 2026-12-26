import { describe, expect, it } from 'vitest';

import { hasBothPos, loginKey, posLoginTag } from '@/lib/commissions/loginKey';

describe('loginKey', () => {
  it('joins the POS system and the POS employee id', () => {
    expect(loginKey({ pos_system: 'toast', pos_employee_id: '17' })).toBe('toast:17');
    expect(loginKey({ pos_system: 'focus', pos_employee_id: '17' })).toBe('focus:17');
  });
});

describe('posLoginTag', () => {
  it('shows a Focus login as Focus #id', () => {
    expect(posLoginTag({ pos_system: 'focus', pos_employee_id: '17' })).toBe('Focus #17');
  });
  it('shows a Toast login with the first 8 characters of the GUID', () => {
    expect(posLoginTag({ pos_system: 'toast', pos_employee_id: '1a2b3c4d-5e6f' })).toBe('Toast server 1a2b3c4d');
  });
});

describe('hasBothPos', () => {
  it('is true only when both POS systems appear', () => {
    expect(hasBothPos([])).toBe(false);
    expect(hasBothPos([{ pos_system: 'focus' }, { pos_system: 'focus' }])).toBe(false);
    expect(hasBothPos([{ pos_system: 'toast' }])).toBe(false);
    expect(hasBothPos([{ pos_system: 'focus' }, { pos_system: 'toast' }])).toBe(true);
  });
});
