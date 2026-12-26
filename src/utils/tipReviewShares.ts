import type { TipShare } from '@/utils/tipPooling';

/** The shares that the page calculated, and the total that they split. */
export interface CalculatedShares {
  shares: TipShare[];
  totalCents: number;
}

type AmountById = Map<string, number>;

const amountsById = (shares: TipShare[]): AmountById =>
  new Map(shares.map((s) => [s.employeeId, s.amountCents]));

/** The same people with the same amounts. The order is not important. */
const sameAmounts = (a: AmountById, b: AmountById): boolean =>
  a.size === b.size && [...a].every(([id, cents]) => b.get(id) === cents);

/** True when the only change is that people with $0 on the screen left. */
function onlyZeroSharesLeft(
  current: AmountById,
  previous: CalculatedShares,
  next: CalculatedShares,
): boolean {
  if (previous.totalCents !== next.totalCents || next.shares.length === 0) return false;
  const nextIds = new Set(next.shares.map((s) => s.employeeId));
  const left = [...current.keys()].filter((id) => !nextIds.has(id));
  if (left.length === 0 || left.some((id) => current.get(id) !== 0)) return false;
  // Each person who stays was there before, with the same hours.
  const previousById = new Map(previous.shares.map((s) => [s.employeeId, s]));
  return next.shares.every((s) => {
    const before = previousById.get(s.employeeId);
    return before !== undefined && current.has(s.employeeId) && before.hours === s.hours;
  });
}

/**
 * The shares to show after the page calculates them again.
 *
 * A hand edit stays when the calculated amounts, the people and the total are
 * equal, or when only people with $0 left. The edit then keeps its amounts and
 * takes the other fields (name, hours, role) from the new shares, because a
 * save stores the hours. On any other change the new shares replace the edit,
 * and `editDropped` tells the caller to show a message.
 */
export function syncReviewShares(
  current: TipShare[],
  previous: CalculatedShares,
  next: CalculatedShares,
): { shares: TipShare[]; editDropped: boolean } {
  const currentAmounts = amountsById(current);
  const previousAmounts = amountsById(previous.shares);
  const nextAmounts = amountsById(next.shares);

  const isEdited = !sameAmounts(currentAmounts, previousAmounts);
  if (!isEdited) return { shares: next.shares, editDropped: false };

  const isSameSplit =
    previous.totalCents === next.totalCents && sameAmounts(previousAmounts, nextAmounts);
  if (isSameSplit || onlyZeroSharesLeft(currentAmounts, previous, next)) {
    const nextById = new Map(next.shares.map((s) => [s.employeeId, s]));
    const shares = current.flatMap((share) => {
      const fresh = nextById.get(share.employeeId);
      return fresh ? [{ ...fresh, amountCents: share.amountCents }] : [];
    });
    return { shares, editDropped: false };
  }

  return { shares: next.shares, editDropped: !sameAmounts(currentAmounts, nextAmounts) };
}
