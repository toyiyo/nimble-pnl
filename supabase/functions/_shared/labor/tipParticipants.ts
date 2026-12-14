/**
 * Who is in a tip split. The web Tips page and the MCP tools use the same
 * rule, so the two never disagree on who was left out.
 *
 * - eligible: active, not salaried, and tip_eligible (null counts as true,
 *   the column default).
 * - selected: the saved team (eligible only), plus every eligible employee
 *   with hours on the split day, minus the excluded employees.
 * - autoAdded: selected, with hours, and not in the saved team.
 * - newlyAdded: selected, with hours, and not in the previous split. It does
 *   not use the saved team, because an empty saved team selects everyone.
 *   With no previous split, nobody is new.
 */

export interface TipParticipantEmployee {
  id: string;
  name: string;
  status?: string | null;
  compensation_type?: string | null;
  tip_eligible?: boolean | null;
}

export interface ResolveTipParticipantsInput {
  employees: TipParticipantEmployee[];
  /** The team list in tip_pool_settings.enabled_employee_ids. */
  savedTeamIds: string[];
  /** Hours on the split day, by employee id. */
  hoursByEmployee: Record<string, number>;
  /** Employees left out of this split with a reason. */
  excludedIds: string[];
  /** Employee ids in the previous saved split, or null when there is none. */
  previousSplitEmployeeIds: string[] | null;
}

export interface ResolvedTipParticipants {
  selectedIds: string[];
  autoAddedIds: string[];
  newlyAddedIds: string[];
}

export interface MissingTipParticipant {
  id: string;
  name: string;
  hours: number;
}

/**
 * Hours below this (3 minutes) count as no hours. The Tips page shows hours
 * to 0.1 h, so a smaller value shows as 0.0 h and must not block a save.
 * The web hours grid, the include toggle, the auto-include rule and the
 * missing-person check all use this one value.
 */
export const MIN_TIP_HOURS = 0.05;

export function isTipEligible(employee: TipParticipantEmployee): boolean {
  return (
    employee.status === 'active' &&
    employee.compensation_type !== 'salary' &&
    (employee.tip_eligible ?? true)
  );
}

export function hasTipHours(hoursByEmployee: Record<string, number>, id: string): boolean {
  return (hoursByEmployee[id] ?? 0) >= MIN_TIP_HOURS;
}

export function resolveTipParticipants(input: ResolveTipParticipantsInput): ResolvedTipParticipants {
  const saved = new Set(input.savedTeamIds);
  const excluded = new Set(input.excludedIds);
  const previous = input.previousSplitEmployeeIds ? new Set(input.previousSplitEmployeeIds) : null;

  const selectedIds: string[] = [];
  const autoAddedIds: string[] = [];
  const newlyAddedIds: string[] = [];

  // Saved team first, then the others, each in the employee list order.
  const eligible = input.employees.filter(isTipEligible);
  const ordered = [
    ...eligible.filter((e) => saved.has(e.id)),
    ...eligible.filter((e) => !saved.has(e.id)),
  ];

  for (const employee of ordered) {
    if (excluded.has(employee.id)) continue;
    const worked = hasTipHours(input.hoursByEmployee, employee.id);
    if (!saved.has(employee.id) && !worked) continue;

    selectedIds.push(employee.id);
    if (worked && !saved.has(employee.id)) autoAddedIds.push(employee.id);
    if (worked && previous && !previous.has(employee.id)) newlyAddedIds.push(employee.id);
  }

  return { selectedIds, autoAddedIds, newlyAddedIds };
}

/**
 * Eligible employees with hours on the split day who get no share (or a $0
 * share) and have no exclusion reason. A save with any of them must stop.
 */
export function missingTipParticipants(input: {
  employees: TipParticipantEmployee[];
  hoursByEmployee: Record<string, number>;
  shareCentsByEmployee: Record<string, number>;
  excludedIds: string[];
}): MissingTipParticipant[] {
  const excluded = new Set(input.excludedIds);
  return input.employees
    .filter(isTipEligible)
    .filter((e) => hasTipHours(input.hoursByEmployee, e.id))
    .filter((e) => !excluded.has(e.id))
    .filter((e) => (input.shareCentsByEmployee[e.id] ?? 0) <= 0)
    .map((e) => ({ id: e.id, name: e.name, hours: input.hoursByEmployee[e.id] }));
}

/** Positions that do not share in tips by default (case is ignored). */
const NON_TIPPED_POSITION = /\b(manager|owner)\b/i;

/**
 * The default of the "Shares in tips" switch for a new employee: off for a
 * manager or owner position, on for every other position.
 */
export function defaultTipEligibleForPosition(position: string | null | undefined): boolean {
  return !NON_TIPPED_POSITION.test(position ?? '');
}
