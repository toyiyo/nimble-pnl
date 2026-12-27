import { describe, it, expect } from 'vitest';

import { syncReviewShares } from '@/utils/tipReviewShares';
import type { TipShare } from '@/utils/tipPooling';

const share = (employeeId: string, amountCents: number, hours = 4): TipShare => ({
  employeeId,
  name: `Person ${employeeId}`,
  hours,
  amountCents,
});

const amounts = (shares: TipShare[]) =>
  Object.fromEntries(shares.map((s) => [s.employeeId, s.amountCents]));

const calculated = { shares: [share('a', 5000), share('b', 5000)], totalCents: 10000 };
// The order differs: rebalanceAllocations puts the edited person last.
const edited = [share('a', 10000), share('b', 0)];

describe('syncReviewShares', () => {
  it('uses the new shares when there is no edit', () => {
    const next = { shares: [share('a', 6000), share('b', 4000)], totalCents: 10000 };
    expect(syncReviewShares(calculated.shares, calculated, next)).toEqual({
      shares: next.shares,
      editDropped: false,
    });
  });

  it('keeps the edit when the people, the amounts and the total are equal', () => {
    // A new reference, in a different order.
    const next = { shares: [share('b', 5000), share('a', 5000)], totalCents: 10000 };
    const result = syncReviewShares(edited, calculated, next);
    expect(amounts(result.shares)).toEqual({ a: 10000, b: 0 });
    expect(result.editDropped).toBe(false);
  });

  it('keeps the edited amounts and takes the new hours when only the hours change', () => {
    const next = { shares: [share('a', 5000, 8), share('b', 5000, 8)], totalCents: 10000 };
    const result = syncReviewShares(edited, calculated, next);
    expect(result.shares).toEqual([share('a', 10000, 8), share('b', 0, 8)]);
    expect(result.editDropped).toBe(false);
  });

  it('drops the edit when the calculated amounts change', () => {
    const next = { shares: [share('a', 7500), share('b', 2500)], totalCents: 10000 };
    expect(syncReviewShares(edited, calculated, next)).toEqual({ shares: next.shares, editDropped: true });
  });

  it('drops the edit when a person joins', () => {
    const next = { shares: [share('a', 4000), share('b', 3000), share('c', 3000)], totalCents: 10000 };
    expect(syncReviewShares(edited, calculated, next)).toEqual({ shares: next.shares, editDropped: true });
  });

  it('drops the edit when a person with an amount leaves', () => {
    const next = { shares: [share('b', 10000)], totalCents: 10000 };
    expect(syncReviewShares(edited, calculated, next)).toEqual({ shares: next.shares, editDropped: true });
  });

  it('drops the edit when only the total changes', () => {
    const zero = { shares: [share('a', 0), share('b', 0)], totalCents: 10000 };
    expect(syncReviewShares(edited, zero, { ...zero, totalCents: 20000 }).editDropped).toBe(true);
  });

  it('reports no lost edit when the new shares equal the edit', () => {
    const next = { shares: [share('b', 0), share('a', 10000)], totalCents: 10000 };
    expect(syncReviewShares(edited, calculated, next)).toEqual({ shares: next.shares, editDropped: false });
  });

  it('keeps the other edited amounts when a person with $0 leaves', () => {
    const three = { shares: [share('a', 4000), share('b', 3000), share('c', 3000)], totalCents: 10000 };
    const editedThree = [share('a', 7000), share('c', 3000), share('b', 0)];
    const next = { shares: [share('a', 5000), share('c', 5000)], totalCents: 10000 };
    const result = syncReviewShares(editedThree, three, next);
    expect(amounts(result.shares)).toEqual({ a: 7000, c: 3000 });
    expect(result.editDropped).toBe(false);
  });

  it('drops the edit when a person with $0 leaves and the hours of another person change', () => {
    const three = { shares: [share('a', 4000), share('b', 3000), share('c', 3000)], totalCents: 10000 };
    const editedThree = [share('a', 7000), share('c', 3000), share('b', 0)];
    const next = { shares: [share('a', 8000, 16), share('c', 2000)], totalCents: 10000 };
    expect(syncReviewShares(editedThree, three, next)).toEqual({ shares: next.shares, editDropped: true });
  });
});
