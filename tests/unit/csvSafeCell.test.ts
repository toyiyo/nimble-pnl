import { describe, it, expect } from 'vitest';
import { csvSafeCell } from '@/utils/csvExport';

describe('csvSafeCell', () => {
  it.each(['=1+1', '+cmd', '-cmd', '@SUM(A1)', '\t=1', '\r=1', ' =1+1'])('puts a quote before %j', (text) => expect(csvSafeCell(text)).toBe(`'${text}`));
  it.each(['Rent', '', '-50.00', '1,200.00', 'a=b'])('keeps %j', (text) => expect(csvSafeCell(text)).toBe(text));
  it('keeps a number and changes null to an empty cell', () => {
    expect(csvSafeCell(-5)).toBe(-5);
    expect(csvSafeCell(null)).toBe('');
  });
});
