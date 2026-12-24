import { describe, it, expect } from 'vitest';
import { parseAmount } from '@/lib/parseAmount';

describe('parseAmount', () => {
  it.each([
    ['1,295.50', 1295.5], ['$12', 12], ['-40.05', -40.05], ['.5', 0.5], ['7.', 7], [' 3 ', 3],
  ])('reads %s', (text, value) => expect(parseAmount(text)).toBe(value));
  it.each(['', '-', '.', '1.005', '1e3', 'abc', '1.2.3', '--1', '12,50', '1,2,3'])('refuses %s', (text) => expect(parseAmount(text)).toBeNull());
});
