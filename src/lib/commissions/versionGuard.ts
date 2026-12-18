import type { CommissionRule, CommissionRuleInput, PosLinkInput, PosLogin } from '@/hooks/useCommissions';

import { loginKey } from './loginKey';
import { commissionItemKey } from './ruleValidation';

/**
 * The save guard of the dated versions (TLA+ spec
 * specs/tla/commission-version-writes). A manager reads the versions, then
 * saves. Another manager can save between the read and the save. The guard
 * makes each save a compare-and-swap, so a save never replaces a version that
 * its writer did not see:
 * - no version seen on the date: INSERT ... ON CONFLICT DO NOTHING;
 * - a version seen on the date: UPDATE ... WHERE it still has the seen values.
 */

/** The rule version on the save date that the page showed. */
export type SeenRule = Pick<CommissionRule, 'id' | 'rate_type' | 'rate'>;

/** The link version on the save date that the page showed. */
export interface SeenLink {
  employee_id: string | null;
  earns_commission: boolean;
}

const MAX_NAMES = 3;

function conflictMessage(names: readonly string[]): string {
  const shown = names.slice(0, MAX_NAMES).join(', ');
  const rest = names.length - MAX_NAMES;
  const list = rest > 0 ? `${shown} and ${rest} more` : shown;
  return `Another manager changed ${list}. The page now shows the latest values. Check them and save again.`;
}

/**
 * A save that found a version it did not see. The other saves of the same
 * call are saved. `keys` are the item names (rules) or the POS login ids
 * (links) that did not save.
 */
export class CommissionSaveConflictError extends Error {
  readonly keys: string[];
  readonly names: string[];

  constructor(keys: string[], names: string[]) {
    super(conflictMessage(names));
    this.name = 'CommissionSaveConflictError';
    this.keys = keys;
    this.names = names;
  }
}

/** One error for the conflicts of several saves, or null with none. */
export function mergeConflicts(errors: readonly CommissionSaveConflictError[]): CommissionSaveConflictError | null {
  if (errors.length === 0) return null;
  if (errors.length === 1) return errors[0];
  return new CommissionSaveConflictError(
    errors.flatMap((e) => e.keys),
    errors.flatMap((e) => e.names),
  );
}

/** The known version of the item on the save date, or null. */
export function seenRuleVersion(
  rule: Pick<CommissionRuleInput, 'item_name' | 'effective_from'>,
  known: readonly CommissionRule[],
): SeenRule | null {
  const key = commissionItemKey(rule.item_name);
  const match = known.find(
    (v) => v.effective_from === rule.effective_from && (v.item_key ?? commissionItemKey(v.item_name)) === key,
  );
  return match ? { id: match.id, rate_type: match.rate_type, rate: Number(match.rate) } : null;
}

/**
 * The shown version of the login when the save replaces it on its date, or
 * null. The shown versions are the one in effect today and the scheduled one.
 */
export function seenLinkVersion(
  link: Pick<PosLinkInput, 'pos_system' | 'pos_employee_id' | 'effective_from'>,
  known: readonly PosLogin[],
): SeenLink | null {
  const login = known.find((l) => loginKey(l) === loginKey(link));
  if (!login || login.effective_from === null) return null;
  if (login.effective_from === link.effective_from) {
    return { employee_id: login.employee_id, earns_commission: login.earns_commission ?? true };
  }
  const next = login.next_change;
  if (next && next.effective_from === link.effective_from) {
    return { employee_id: next.employee_id, earns_commission: next.earns_commission };
  }
  return null;
}
