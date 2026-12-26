/**
 * The rate checks of setup step 1 and the rule dialog (D9).
 *
 * The limits copy the `commission_rules` CHECK (D1). The database is
 * authoritative. These checks show the error before the save.
 */
import type { PreviewRule } from '@/hooks/useCommissions';

/** The rate types that a user can pick. `off` is only for "Stop paying". */
export type EditableRateType = 'flat' | 'percent';

/** The upper limit of each rate type (D1 CHECK). Both must be above 0. */
export const RATE_LIMITS: Record<EditableRateType, number> = {
  flat: 1000,
  percent: 100,
};

/** The labels of the type select (D9 step 1). */
export const RATE_TYPE_LABELS: Record<EditableRateType, string> = {
  flat: '$ per item',
  percent: '% of sale',
};

/** A flat rate is money, so it has cents. `rate` is numeric(10,3). */
const MAX_DECIMALS: Record<EditableRateType, number> = {
  flat: 2,
  percent: 3,
};

const LIMIT_ERRORS: Record<EditableRateType, string> = {
  flat: 'Enter $1,000 or less.',
  percent: 'Enter 100% or less.',
};

/** Digits with one optional decimal point. No sign, exponent, comma or affix. */
const PLAIN_NUMBER = /^(\d+(\.\d*)?|\.\d+)$/;

export type RateCheck = { ok: true; rate: number } | { ok: false; error: string };

/** The error of a check, or `null` for a valid rate. */
function checkError(check: RateCheck): string | null {
  return 'error' in check ? check.error : null;
}

/** Checks the text of one rate input. */
export function validateRate(type: EditableRateType, raw: string): RateCheck {
  const text = raw.trim();
  if (text === '') return { ok: false, error: 'Enter a rate.' };
  if (!PLAIN_NUMBER.test(text)) return { ok: false, error: 'Enter a number.' };

  const decimals = text.includes('.') ? text.length - text.indexOf('.') - 1 : 0;
  if (decimals > MAX_DECIMALS[type]) {
    return { ok: false, error: `Use ${MAX_DECIMALS[type]} decimal places or fewer.` };
  }

  const rate = Number(text);
  if (rate <= 0) return { ok: false, error: 'Enter a rate above 0.' };
  if (rate > RATE_LIMITS[type]) return { ok: false, error: LIMIT_ERRORS[type] };
  return { ok: true, rate };
}

/** One row of setup step 1, with the rate as the user typed it. */
export interface SetupRuleRow {
  item_name: string;
  rate_type: EditableRateType;
  rate: string;
}

export interface SetupRulesCheck {
  /** Next is enabled only with at least one row and no error. */
  canContinue: boolean;
  /** The error of each row, in row order. `null` means the row is valid. */
  errors: (string | null)[];
  /** The parsed rules when `canContinue` is true, else empty. */
  rules: PreviewRule[];
}

/** Checks all rows of setup step 1. */
export function validateSetupRules(rows: SetupRuleRow[]): SetupRulesCheck {
  const checks = rows.map((row) => validateRate(row.rate_type, row.rate));
  const errors = checks.map(checkError);
  const canContinue = rows.length > 0 && errors.every((error) => error === null);
  const rules: PreviewRule[] = canContinue
    ? rows.flatMap((row, i) => {
        const check = checks[i];
        return 'rate' in check ? [{ item_name: row.item_name, rate_type: row.rate_type, rate: check.rate }] : [];
      })
    : [];
  return { canContinue, errors, rules };
}

/**
 * The match key of an item name. It copies the SQL function
 * `public.commission_item_key` (D1): trim, lower case, one space.
 */
export function commissionItemKey(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, ' ');
}
