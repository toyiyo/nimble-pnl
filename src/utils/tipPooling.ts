import type { Employee } from '@/types/scheduling';
import { isTipEligible } from '@/utils/tipParticipants';
import {
  calculateTipSplitByHours,
  calculateTipSplitByRole,
  calculateTipSplitEven,
  distributeByRatio,
  type TipShare,
} from '../../supabase/functions/_shared/labor/tipSplitMath';

// The full-pool math lives in supabase/functions/_shared/labor/tipSplitMath.ts,
// so this page and the MCP tool allocate_tips use the same allocator. The
// allocator gives an extra cent by the order of the participants. This page
// sorts by name and the tool sorts by name and id, so two people with the
// same name and the same hours can get that cent in a different order.
export * from '../../supabase/functions/_shared/labor/tipSplitMath';

/**
 * Rebalance allocations after manually overriding one share.
 * Keeps total constant and distributes the delta proportionally to others.
 */
export function rebalanceAllocations(
  totalTipsCents: number,
  allocations: TipShare[],
  changedEmployeeId: string,
  newAmountCents: number
): TipShare[] {
  const clamped = Math.max(0, Math.min(newAmountCents, totalTipsCents));
  const others = allocations.filter(a => a.employeeId !== changedEmployeeId);
  const remaining = totalTipsCents - clamped;
  const currentOtherTotal = others.reduce((sum, a) => sum + a.amountCents, 0) || 1;

  const ratios = others.map(a => a.amountCents / currentOtherTotal);
  const amounts = others.length > 0
    ? distributeByRatio(remaining, ratios)
    : [];

  const adjusted = others.map((a, i) => ({
    ...a,
    amountCents: Math.max(0, amounts[i]),
  }));

  return [
    ...adjusted,
    {
      ...allocations.find(a => a.employeeId === changedEmployeeId)!,
      amountCents: clamped,
    },
  ];
}

export type ServerEarning = {
  employeeId: string;
  name: string;
  earnedAmountCents: number;
};

export type ContributionPool = {
  id: string;
  name: string;
  contributionPercentage: number;
  shareMethod: 'hours' | 'role' | 'even';
  eligibleEmployeeIds: string[];
  roleWeights: Record<string, number>;
};

export type PoolWorker = {
  employeeId: string;
  name: string;
  hoursWorked: number;
  role: string;
};

export type Contribution = {
  serverId: string;
  poolId: string;
  amountCents: number;
};

export type Refund = {
  serverId: string;
  poolId: string;
  refundCents: number;
};

export type ServerResult = {
  employeeId: string;
  name: string;
  earnedAmountCents: number;
  retainedAmountCents: number;
  refundedAmountCents: number;
};

export type PoolResult = {
  poolId: string;
  poolName: string;
  totalContributed: number;
  totalDistributed: number;
  totalRefunded: number;
  recipientShares: TipShare[];
};

export type PercentageAllocationResult = {
  serverResults: ServerResult[];
  poolResults: PoolResult[];
  splitItems: TipShare[];
};

/**
 * Calculate how much each server contributes to each pool.
 * Returns one Contribution per (server, pool) pair.
 */
export function calculatePercentageContributions(
  servers: ServerEarning[],
  pools: ContributionPool[],
): Contribution[] {
  const contributions: Contribution[] = [];
  for (const s of servers) {
    for (const p of pools) {
      const amount = Math.round(s.earnedAmountCents * p.contributionPercentage / 100);
      contributions.push({ serverId: s.employeeId, poolId: p.id, amountCents: amount });
    }
  }
  return contributions;
}

/**
 * Calculate proportional refunds when a pool is empty (no eligible workers).
 * Each server gets back proportional to what they contributed.
 * Remainder assigned to last server to preserve total.
 */
export function calculatePoolRefunds(
  poolId: string,
  contributions: Contribution[],
  poolTotal: number,
): Refund[] {
  const poolContributions = contributions.filter(c => c.poolId === poolId);

  if (poolTotal <= 0) {
    return poolContributions.map(c => ({ serverId: c.serverId, poolId, refundCents: 0 }));
  }

  const ratios = poolContributions.map(c => c.amountCents);
  const amounts = distributeByRatio(poolTotal, ratios);

  return poolContributions.map((c, i) => ({
    serverId: c.serverId,
    poolId,
    refundCents: amounts[i],
  }));
}

/**
 * Distribute a pool's total among active workers using the pool's configured share method.
 */
function distributePoolShares(
  poolTotal: number,
  pool: ContributionPool,
  activeWorkers: PoolWorker[],
): TipShare[] {
  switch (pool.shareMethod) {
    case 'hours':
      return calculateTipSplitByHours(
        poolTotal,
        activeWorkers.map(w => ({ id: w.employeeId, name: w.name, hours: w.hoursWorked })),
      );
    case 'role':
      return calculateTipSplitByRole(
        poolTotal,
        activeWorkers.map(w => ({
          id: w.employeeId,
          name: w.name,
          role: w.role,
          weight: pool.roleWeights[w.role] ?? 0,
        })),
      );
    default:
      return calculateTipSplitEven(
        poolTotal,
        activeWorkers.map(w => ({ id: w.employeeId, name: w.name })),
      );
  }
}

/**
 * End-to-end percentage pool allocation.
 * 1. Calculate contributions (server × pool)
 * 2. For each pool, check if any eligible employees worked
 * 3. Active pools: distribute using existing split functions
 * 4. Empty pools: refund proportionally to servers
 * 5. Build combined split items (server retained + pool distributions)
 */
export function calculatePercentagePoolAllocations(
  servers: ServerEarning[],
  pools: ContributionPool[],
  workers: PoolWorker[],
): PercentageAllocationResult {
  const contributions = calculatePercentageContributions(servers, pools);
  const poolResults: PoolResult[] = [];
  const allRefunds: Refund[] = [];

  for (const p of pools) {
    const poolContribs = contributions.filter(c => c.poolId === p.id);
    const poolTotal = poolContribs.reduce((s, c) => s + c.amountCents, 0);
    const activeWorkers = workers.filter(w => p.eligibleEmployeeIds.includes(w.employeeId));

    if (activeWorkers.length === 0) {
      const refunds = calculatePoolRefunds(p.id, contributions, poolTotal);
      allRefunds.push(...refunds);
      poolResults.push({
        poolId: p.id,
        poolName: p.name,
        totalContributed: poolTotal,
        totalDistributed: 0,
        totalRefunded: poolTotal,
        recipientShares: [],
      });
    } else {
      const shares = distributePoolShares(poolTotal, p, activeWorkers);
      poolResults.push({
        poolId: p.id,
        poolName: p.name,
        totalContributed: poolTotal,
        totalDistributed: poolTotal,
        totalRefunded: 0,
        recipientShares: shares,
      });
    }
  }

  // Build server results
  const serverResults: ServerResult[] = servers.map(s => {
    const totalContributed = contributions
      .filter(c => c.serverId === s.employeeId)
      .reduce((sum, c) => sum + c.amountCents, 0);
    const totalRefunded = allRefunds
      .filter(r => r.serverId === s.employeeId)
      .reduce((sum, r) => sum + r.refundCents, 0);
    return {
      employeeId: s.employeeId,
      name: s.name,
      earnedAmountCents: s.earnedAmountCents,
      retainedAmountCents: s.earnedAmountCents - totalContributed + totalRefunded,
      refundedAmountCents: totalRefunded,
    };
  });

  // Build combined split items (server retained + pool distributions)
  const itemMap = new Map<string, TipShare>();

  for (const sr of serverResults) {
    itemMap.set(sr.employeeId, {
      employeeId: sr.employeeId,
      name: sr.name,
      amountCents: sr.retainedAmountCents,
    });
  }

  for (const pr of poolResults) {
    for (const share of pr.recipientShares) {
      const existing = itemMap.get(share.employeeId);
      if (existing) {
        existing.amountCents += share.amountCents;
      } else {
        itemMap.set(share.employeeId, { ...share });
      }
    }
  }

  const splitItems = Array.from(itemMap.values()).filter(
    item => item.amountCents > 0 || servers.some(s => s.employeeId === item.employeeId),
  );

  return { serverResults, poolResults, splitItems };
}

export function formatCurrencyFromCents(cents: number): string {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(cents / 100);
}

export function filterTipEligible(employees: Employee[]): Employee[] {
  return employees.filter(isTipEligible);
}
