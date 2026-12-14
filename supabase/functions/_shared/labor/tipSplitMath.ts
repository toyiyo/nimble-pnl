/**
 * The full-pool tip split math: the share methods and the role percentage
 * guarantees. The web Tips page (src/utils/tipPooling.ts) and the MCP tool
 * allocate_tips (mcpTipTools.ts) both use this file, so the two give the
 * same shares for the same input.
 *
 * This file has no imports. Keep it pure, so Deno and Vite can both load it.
 */

export type RoleAllocationMode = 'at_least' | 'exactly';

/** How a Full Pool is divided between the people in it. */
export type ShareMethod = 'hours' | 'role' | 'manual';

/** Whether the restaurant pools everything or has servers contribute a cut. */
export type PoolingModel = 'full_pool' | 'percentage_contribution';

/** A per-role allocation rule. Evaluated per person, not per role. */
export type RoleAllocationRule = {
  mode: RoleAllocationMode;
  /** 0-100. Enforced by tip_pool_settings_role_percentages_check in the database. */
  percentage: number;
};

/**
 * Whether a rule actually changes an employee's share.
 *
 * `at_least 0%` is a floor nobody can fall below, so it is indistinguishable
 * from "by hours" and is treated as no rule at all. `exactly 0%` is a real
 * instruction — pay this person nothing out of the pool — so it survives.
 *
 * The allocator and every badge that advertises a rule must agree on this
 * predicate, or the UI promises a guarantee the split does not honour.
 */
export function isRuleActive(rule: RoleAllocationRule | undefined | null): rule is RoleAllocationRule {
  return !!rule && (rule.mode === 'exactly' || rule.percentage > 0);
}

/** Everything needed to decide whether a rule is in force for one person today. */
export type RuleEligibility = {
  poolingModel: PoolingModel;
  shareMethod: ShareMethod;
  /** Hours logged for the day. Only consulted when `shareMethod` is `hours`. */
  hours: number;
};

/**
 * Whether a role's rule is in force for this person, on this day, in this pool.
 *
 * Three conditions, each load-bearing:
 *
 * 1. **Full Pool only.** Percentage-contribution pools allocate per sub-pool,
 *    where "a percentage of the pool" has no single meaning. Rules are ignored.
 * 2. **The rule has to do something** — see `isRuleActive`.
 * 3. **The person has to have worked.** The guarantee is for "the days they
 *    worked", so an off-shift manager draws nothing. Hours are the
 *    participation signal for the hours method *only*: the role and manual
 *    methods never collect hours, so everyone would read as zero and every
 *    guarantee would silently vanish. There, being selected for the pool is
 *    the signal instead.
 *
 * The allocator and the badge in the hours grid both call this, so the UI
 * cannot advertise a guarantee the split does not honour.
 */
export function ruleAppliesTo(
  rule: RoleAllocationRule | undefined | null,
  { poolingModel, shareMethod, hours }: RuleEligibility,
): rule is RoleAllocationRule {
  return (
    poolingModel === 'full_pool' &&
    isRuleActive(rule) &&
    (shareMethod !== 'hours' || hours > 0)
  );
}

/**
 * User-facing badge label for a rule, e.g. "Guaranteed 10%" / "Fixed 15%".
 * Shared between the hours-entry grid and the review screen's allocation
 * table so the two never drift in wording.
 */
export function formatAppliedRuleLabel(rule: RoleAllocationRule): string {
  return rule.mode === 'at_least'
    ? `Guaranteed ${rule.percentage}%`
    : `Fixed ${rule.percentage}%`;
}

export type TipShare = {
  employeeId: string;
  name: string;
  hours?: number;
  role?: string;
  amountCents: number;
  /** The rule in force for this employee, when one applied. */
  appliedRule?: RoleAllocationRule;
  /** True when an `at_least` floor raised this share above its base-method value. */
  lifted?: boolean;
};

/**
 * Distribute totalCents among items by ratio using the largest-remainder method.
 * Returns an array of allocated amounts in the same order as `ratios`.
 *
 * Every share is floored and the leftover cents go to the largest fractional
 * parts, so the amounts always sum to `totalCents` and none can overshoot. The
 * earlier "round each, give the remainder to the last item" approach could hand
 * the last item a *negative* share whenever rounding overshot — 2 cents across
 * four equal ratios produced `[1, 1, 1, -1]`.
 */
export function distributeByRatio(totalCents: number, ratios: number[]): number[] {
  const count = ratios.length;
  if (count === 0) return [];

  const totalRatio = ratios.reduce((sum, r) => sum + r, 0);
  // No ratios at all (everyone at zero hours/weight) splits the pool evenly.
  const weights = totalRatio > 0 ? ratios : ratios.map(() => 1);
  const weightTotal = totalRatio > 0 ? totalRatio : count;

  const exact = weights.map(w => (totalCents * w) / weightTotal);
  const amounts = exact.map(Math.floor);
  let remainder = totalCents - amounts.reduce((sum, a) => sum + a, 0);

  // Ties break toward the *last* item, preserving the long-standing "the last
  // person absorbs the rounding remainder" behaviour for the common case of
  // equal shares — this only changes who gets the odd cent when the fractions
  // genuinely differ, and it can no longer take a share below zero.
  const byLargestFraction = exact
    .map((value, index) => ({ index, fraction: value - Math.floor(value) }))
    .sort((a, b) => b.fraction - a.fraction || b.index - a.index);

  for (let k = 0; remainder > 0; k++, remainder--) {
    amounts[byLargestFraction[k % count].index] += 1;
  }

  return amounts;
}

/**
 * Distribute totalCents evenly among `count` items using Math.floor.
 * Remainder goes to the last item.
 */
export function distributeEvenly(totalCents: number, count: number): number[] {
  const share = Math.floor(totalCents / count);
  const amounts = new Array<number>(count).fill(share);
  amounts[count - 1] = totalCents - share * (count - 1);
  return amounts;
}

/**
 * Even split when the user chooses manual/no rules.
 * Uses Math.floor per-share; remainder goes to the last participant.
 */
export function calculateTipSplitEven(
  totalTipsCents: number,
  participants: Array<{ id: string; name: string }>
): TipShare[] {
  if (totalTipsCents <= 0 || participants.length === 0) {
    return participants.map(p => ({ employeeId: p.id, name: p.name, amountCents: 0 }));
  }

  const amounts = distributeEvenly(totalTipsCents, participants.length);

  return participants.map((p, i) => ({
    employeeId: p.id,
    name: p.name,
    amountCents: amounts[i],
  }));
}

/**
 * Calculate tip splits by hours worked.
 * Rounds each share to cents and assigns any rounding remainder to the last participant.
 * Falls back to even split if no hours are recorded (prevents $0 allocations).
 */
export function calculateTipSplitByHours(
  totalTipsCents: number,
  participants: Array<{ id: string; name: string; hours: number }>
): TipShare[] {
  if (totalTipsCents <= 0 || participants.length === 0) {
    return participants.map(p => ({ employeeId: p.id, name: p.name, hours: p.hours, amountCents: 0 }));
  }

  const totalHours = participants.reduce((sum, p) => sum + (p.hours || 0), 0);
  // Fall back to even split if no hours are logged (prevents $0 allocations)
  const amounts = totalHours > 0
    ? distributeByRatio(totalTipsCents, participants.map(p => p.hours || 0))
    : distributeEvenly(totalTipsCents, participants.length);

  return participants.map((p, i) => ({
    employeeId: p.id,
    name: p.name,
    hours: p.hours,
    amountCents: amounts[i],
  }));
}

/**
 * Calculate tip splits by role weights.
 * Weight is attached to position; remainder goes to last participant.
 * Falls back to even split if no weights are defined (prevents $0 allocations).
 */
export function calculateTipSplitByRole(
  totalTipsCents: number,
  participants: Array<{ id: string; name: string; role: string; weight: number }>
): TipShare[] {
  if (totalTipsCents <= 0 || participants.length === 0) {
    return participants.map(p => ({ employeeId: p.id, name: p.name, role: p.role, amountCents: 0 }));
  }

  const totalWeight = participants.reduce((sum, p) => sum + (p.weight || 0), 0);
  // Fall back to even split if no weights are defined (prevents $0 allocations)
  const amounts = totalWeight > 0
    ? distributeByRatio(totalTipsCents, participants.map(p => p.weight || 0))
    : distributeEvenly(totalTipsCents, participants.length);

  return participants.map((p, i) => ({
    employeeId: p.id,
    name: p.name,
    role: p.role,
    amountCents: amounts[i],
  }));
}

export type GuaranteedParticipant = {
  id: string;
  name: string;
  hours?: number;
  role?: string;
  rule?: RoleAllocationRule;
};

export type GuaranteedSplitResult = {
  shares: TipShare[];
  /** Set when guarantees exceeded the pool and every rule was scaled down. */
  scaledDownFactor: number | null;
  /** Cents redistributed because only `exactly` participants worked. */
  redistributedLeftoverCents: number;
};

const amountsById = (shares: TipShare[]): Map<string, number> =>
  new Map(shares.map(s => [s.employeeId, s.amountCents]));

type Distribute = (poolCents: number, subset: GuaranteedParticipant[]) => TipShare[];

const activeRuleOf = (p: GuaranteedParticipant): RoleAllocationRule | undefined =>
  isRuleActive(p.rule) ? p.rule : undefined;

function guaranteedShare(p: GuaranteedParticipant, amountCents: number): TipShare {
  const share: TipShare = { employeeId: p.id, name: p.name, amountCents };
  if (p.hours !== undefined) share.hours = p.hours;
  if (p.role !== undefined) share.role = p.role;
  const rule = activeRuleOf(p);
  if (rule) share.appliedRule = rule;
  return share;
}

/**
 * Step 1. The rules in cents.
 *
 * A floor rounds UP, a fixed share rounds to nearest. `Math.round` on an
 * `at_least` floor pays less than the percentage the manager configured
 * whenever the product lands below .5 — a 10% floor on a 101¢ pool would
 * compute 10¢, which is 9.9%. Rounding up can never overshoot the pool:
 * `percentage` is capped at 100 and `totalTipsCents` is an integer, so
 * `ceil(total × pct/100) <= total`. Multiple people over 100% in aggregate
 * is a different case, and `scaleGuarantees` scales that back down.
 */
function guaranteesInCents(totalTipsCents: number, participants: GuaranteedParticipant[]): Map<string, number> {
  const guarantees = new Map<string, number>();
  for (const p of participants) {
    const rule = activeRuleOf(p);
    if (!rule) continue;
    // Multiply first, then cut the float noise (7% of 100 is
    // 7.000000000000001 the other way). A cent part under 1e-6 is noise.
    const exact = Math.round(((totalTipsCents * rule.percentage) / 100) * 1e6) / 1e6;
    guarantees.set(p.id, rule.mode === 'at_least' ? Math.ceil(exact) : Math.round(exact));
  }
  return guarantees;
}

/**
 * Step 2. Feasibility — guarantees are per person, so several people in one
 * role can overshoot even when each individual percentage is legal. Scales the
 * map in place and returns the factor, or null when no scale is needed.
 */
function scaleGuarantees(totalTipsCents: number, guarantees: Map<string, number>): number | null {
  let guaranteedTotal = 0;
  for (const cents of guarantees.values()) guaranteedTotal += cents;
  if (guaranteedTotal <= totalTipsCents) return null;
  const factor = totalTipsCents / guaranteedTotal;
  for (const [id, cents] of guarantees) guarantees.set(id, Math.floor(cents * factor));
  return factor;
}

/**
 * Steps 3 and 4. Reserve the `exactly` participants off the top, then
 * water-fill: run the base method, lock anyone below their floor, repeat.
 * Returns the locked cents of each participant and the ids lifted to a floor.
 */
function lockShares(
  totalTipsCents: number,
  participants: GuaranteedParticipant[],
  guarantees: Map<string, number>,
  distributeRemainder: Distribute,
): { locked: Map<string, number>; lifted: Set<string> } {
  const locked = new Map<string, number>();
  let pool = totalTipsCents;
  for (const p of participants) {
    if (activeRuleOf(p)?.mode !== 'exactly') continue;
    const cents = guarantees.get(p.id) ?? 0;
    locked.set(p.id, cents);
    pool -= cents;
  }
  pool = Math.max(pool, 0);

  const lifted = new Set<string>();
  let candidates = participants.filter(p => !locked.has(p.id));
  while (candidates.length > 0) {
    const amounts = amountsById(distributeRemainder(pool, candidates));
    const belowFloor = candidates.filter(
      p => activeRuleOf(p)?.mode === 'at_least' && (amounts.get(p.id) ?? 0) < (guarantees.get(p.id) ?? 0),
    );
    if (belowFloor.length === 0) {
      for (const p of candidates) locked.set(p.id, amounts.get(p.id) ?? 0);
      break;
    }
    for (const p of belowFloor) {
      const floor = guarantees.get(p.id) ?? 0;
      locked.set(p.id, floor);
      lifted.add(p.id);
      pool -= floor;
    }
    pool = Math.max(pool, 0);
    candidates = candidates.filter(p => !locked.has(p.id));
  }
  return { locked, lifted };
}

/**
 * Step 5. Leftover — only reachable when every participant is locked, i.e.
 * every rule is `exactly` and they total under 100%. Split it in proportion to
 * the configured percentages. Returns the leftover that the result reports.
 */
function spreadLeftover(
  totalTipsCents: number,
  participants: GuaranteedParticipant[],
  locked: Map<string, number>,
  scaledDownFactor: number | null,
): number {
  const allocated = participants.reduce((sum, p) => sum + (locked.get(p.id) ?? 0), 0);
  const leftover = totalTipsCents - allocated;
  if (leftover <= 0) return 0;
  const extra = distributeByRatio(leftover, participants.map(p => activeRuleOf(p)?.percentage ?? 0));
  participants.forEach((p, i) => {
    locked.set(p.id, (locked.get(p.id) ?? 0) + extra[i]);
  });
  // Don't report a leftover that is only the rounding dust from scaling down —
  // the scale-down advisory already explains that case, and "no hourly staff
  // worked" would be wrong.
  return scaledDownFactor === null ? leftover : 0;
}

/**
 * Step 6. Reconcile so the shares sum to the pool exactly — Approve is gated
 * on it.
 *
 * Prefer a rule-free participant for the residual cent so an `at_least` floor
 * is only ever touched as a last resort — matching the "a floor only ever
 * raises someone and never caps them" guarantee. `exactly` participants come
 * last (via `all` as the final fallback) since their share is a fixed promise,
 * not a base-method result the residual is meant to nudge.
 *
 * Walk the candidates in priority order, giving each as much of the residual
 * as it can absorb without going negative. A positive residual is always taken
 * whole by the first candidate; a negative one only spills onward when the
 * preferred candidate cannot cover it. Spilling — rather than clamping at zero
 * — is what keeps `sum(shares) === totalTipsCents` true.
 */
function reconcileResidual(totalTipsCents: number, participants: GuaranteedParticipant[], shares: TipShare[]): void {
  const residual = totalTipsCents - shares.reduce((sum, s) => sum + s.amountCents, 0);
  if (residual === 0) return;
  const indexes = participants.map((_, i) => i);
  const free = indexes.filter(i => !activeRuleOf(participants[i]));
  const atLeastOnly = indexes.filter(i => activeRuleOf(participants[i])?.mode === 'at_least');
  const order = [...new Set([...free, ...atLeastOnly, ...indexes])];
  let unassigned = residual;
  for (const i of order) {
    if (unassigned === 0) break;
    const delta = unassigned > 0 ? unassigned : Math.max(unassigned, -shares[i].amountCents);
    shares[i].amountCents += delta;
    unassigned -= delta;
  }
}

/**
 * Overlay per-role guarantees on top of any base share method.
 *
 * `exactly` participants are reserved off the top. Everyone else is water-filled
 * through `distributeRemainder`: anyone landing below their `at_least` floor is
 * locked at the floor and the pass repeats, so a floor only ever raises someone
 * and never caps them. Shares come back in the input order and always sum to
 * `totalTipsCents` exactly.
 */
export function calculateTipSplitWithGuarantees(
  totalTipsCents: number,
  participants: GuaranteedParticipant[],
  distributeRemainder: Distribute,
): GuaranteedSplitResult {
  if (participants.length === 0) {
    return { shares: [], scaledDownFactor: null, redistributedLeftoverCents: 0 };
  }
  if (totalTipsCents <= 0) {
    return { shares: participants.map(p => guaranteedShare(p, 0)), scaledDownFactor: null, redistributedLeftoverCents: 0 };
  }

  const guarantees = guaranteesInCents(totalTipsCents, participants);
  if (guarantees.size === 0) {
    const amounts = amountsById(distributeRemainder(totalTipsCents, participants));
    return {
      shares: participants.map(p => guaranteedShare(p, amounts.get(p.id) ?? 0)),
      scaledDownFactor: null,
      redistributedLeftoverCents: 0,
    };
  }

  const scaledDownFactor = scaleGuarantees(totalTipsCents, guarantees);
  const { locked, lifted } = lockShares(totalTipsCents, participants, guarantees, distributeRemainder);
  const redistributedLeftoverCents = spreadLeftover(totalTipsCents, participants, locked, scaledDownFactor);
  const shares = participants.map(p => guaranteedShare(p, locked.get(p.id) ?? 0));
  reconcileResidual(totalTipsCents, participants, shares);
  for (const share of shares) {
    if (lifted.has(share.employeeId)) share.lifted = true;
  }
  return { shares, scaledDownFactor, redistributedLeftoverCents };
}
