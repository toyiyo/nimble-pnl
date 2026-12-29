import { describe, expect, it } from 'vitest';
import { stripeBalanceToDollars } from '../../supabase/functions/_shared/stripeBalanceDollars';

describe('stripeBalanceToDollars', () => {
  it('converts cents to dollars', () => {
    expect(stripeBalanceToDollars({ usd: 123456 }, { usd: 100050 })).toEqual({
      current: 1234.56,
      available: 1000.5,
    });
  });

  it('keeps a real 0 for both amounts', () => {
    expect(stripeBalanceToDollars({ usd: 0 }, { usd: 0 })).toEqual({ current: 0, available: 0 });
  });

  it('keeps the sign of a negative balance', () => {
    expect(stripeBalanceToDollars({ usd: -2599 }, { usd: -1 })).toEqual({
      current: -25.99,
      available: -0.01,
    });
  });

  it.each([undefined, null, {}])('gives 0 for a missing current balance (%s)', (current) => {
    expect(stripeBalanceToDollars(current, { usd: 500 })).toEqual({ current: 0, available: 5 });
  });

  it.each([undefined, null, {}])('gives null for a missing available balance (%s)', (available) => {
    expect(stripeBalanceToDollars({ usd: 500 }, available)).toEqual({ current: 5, available: null });
  });

  it('does not read a different currency when the usd key is missing', () => {
    expect(stripeBalanceToDollars({ eur: 500 }, { eur: 400 })).toEqual({ current: 0, available: null });
  });

  it('reads both amounts from the given currency only', () => {
    expect(stripeBalanceToDollars({ cad: 500 }, { usd: 400 }, 'cad')).toEqual({
      current: 5,
      available: null,
    });
  });
});
