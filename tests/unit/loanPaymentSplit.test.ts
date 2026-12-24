import { describe, expect, it } from 'vitest';
import { checkLoanSplit, parseMoney, principalFromParts } from '@/lib/loanPaymentSplit';

describe('parseMoney', () => {
  it('reads an amount with a comma and a dollar sign', () => {
    expect(parseMoney('$1,234.50')).toBe(1234.5);
  });
  it('reads an empty field as zero', () => {
    expect(parseMoney('  ')).toBe(0);
  });
  it.each(['abc', '-5', '1.234', '1.2.3'])('refuses %s', (text) => {
    expect(parseMoney(text)).toBeNull();
  });
});

describe('principalFromParts', () => {
  it('gives the rest of the payment to the principal with no float error', () => {
    expect(principalFromParts(1580, { interest: 581.13, fees: 0, escrow: 0 })).toBe(998.87);
  });
  it('does not go below zero', () => {
    expect(principalFromParts(100, { interest: 90, fees: 20, escrow: 0 })).toBe(0);
  });
});

describe('checkLoanSplit', () => {
  it('accepts parts that equal the payment', () => {
    expect(checkLoanSplit(1800, { interest: 570.01, principal: 1000, fees: 29.99, escrow: 200 })).toEqual({
      difference: 0,
      isBalanced: true,
    });
  });
  it('shows the amount that is missing', () => {
    expect(checkLoanSplit(1580, { interest: 580, principal: 999, fees: 0, escrow: 0 })).toEqual({
      difference: 1,
      isBalanced: false,
    });
  });
});
