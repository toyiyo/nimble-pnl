import { AMOUNT_FIELDS, WAGE_TYPES, type AmountField, type PayrollAmounts, type WageType } from './types';

export type MoneyField = WageType | AmountField;
export const MONEY_FIELDS: readonly MoneyField[] = [...WAGE_TYPES, ...AMOUNT_FIELDS];
export type Cents = Record<MoneyField, number>;

export const emptyCents = () => Object.fromEntries(MONEY_FIELDS.map((field) => [field, 0])) as Cents;

/** "$1,234.50" or "(12.00)" to cents. An empty cell is 0. Null means "not an amount". */
export function toCents(cell: string): number | null {
  const text = cell.replace(/[$,\s]/g, '');
  if (text === '' || text === '-') return 0;
  const match = /^(\()?(-)?(\d*)(?:\.(\d{1,2}))?(\))?$/.exec(text);
  if (!match || Boolean(match[1]) !== Boolean(match[5]) || (!match[3] && !match[4])) return null;
  const cents = Number(match[3] || '0') * 100 + Number((match[4] ?? '').padEnd(2, '0'));
  return cents !== 0 && (match[1] || match[2]) ? -cents : cents;
}

/** `net pay - (wages + paycheck tips + reimbursements - employee taxes - deductions)`, in cents. */
export function netPayDifference(cents: Cents): number {
  const wages = WAGE_TYPES.reduce((sum, type) => sum + cents[type], 0);
  return cents.net_pay - (wages + cents.paycheck_tips + cents.reimbursements - cents.employee_taxes - cents.deductions);
}

export function toAmounts(cents: Cents): PayrollAmounts {
  return {
    wages: Object.fromEntries(WAGE_TYPES.filter((type) => cents[type] !== 0).map((type) => [type, cents[type] / 100])),
    ...(Object.fromEntries(AMOUNT_FIELDS.map((field) => [field, cents[field] / 100])) as Record<AmountField, number>),
  };
}
