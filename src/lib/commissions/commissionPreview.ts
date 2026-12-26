import type { CommissionLinesResult } from '@/hooks/useCommissions';

import { countUnmatchedNames, UNKNOWN_EMPLOYEE } from './commissionPayouts';

/** One employee row of the step 3 preview (D9). */
export interface PreviewPerson {
  employeeId: string;
  name: string;
  items: number;
  cents: number;
}

/** The step 3 preview: the paid total, one row for each paid employee, and the POS names with no match. */
export interface CommissionPreviewSummary {
  totalCents: number;
  people: PreviewPerson[];
  unmatchedNames: number;
  unmatchedCents: number;
}

/** Groups the preview lines of `get_commission_lines` for step 3. The largest payout shows first. */
export function summarizeCommissionPreview(
  result: CommissionLinesResult | undefined,
  employeeNames: ReadonlyMap<string, string>,
): CommissionPreviewSummary {
  if (!result) return { totalCents: 0, people: [], unmatchedNames: 0, unmatchedCents: 0 };

  const byEmployee = new Map<string, PreviewPerson>();
  for (const line of result.lines) {
    if (line.status === 'paid' && line.employee_id) {
      const person = byEmployee.get(line.employee_id) ?? {
        employeeId: line.employee_id,
        name: employeeNames.get(line.employee_id) ?? UNKNOWN_EMPLOYEE,
        items: 0,
        cents: 0,
      };
      person.items += line.quantity;
      person.cents += line.commission_cents;
      byEmployee.set(line.employee_id, person);
    }
  }

  const people = [...byEmployee.values()].sort((a, b) => b.cents - a.cents || a.name.localeCompare(b.name));
  return {
    totalCents: result.totals.paid_cents,
    people,
    unmatchedNames: countUnmatchedNames(result.lines),
    unmatchedCents: result.totals.unmatched_cents,
  };
}
