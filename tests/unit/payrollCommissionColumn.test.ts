import { describe, it, expect } from 'vitest';
import {
  showCommissionColumn,
  unpaidCommissionNotice,
  payrollColumnCount,
  PAYROLL_BASE_COLUMN_COUNT,
} from '@/utils/payrollTableView';
import { commissionsPageHref } from '@/utils/payrollPeriodParams';
import type { EmployeePayroll } from '@/utils/payrollCalculations';

// D8: the Payroll table shows a Commission column after OT Pay when
// `commissionsEnabled` is true or a value is not 0. The colSpan comes from
// the visible columns, not from the constant 13.

function row(commissionPay: number): Pick<EmployeePayroll, 'commissionPay'> {
  return { commissionPay };
}

describe('showCommissionColumn', () => {
  it('is true when commissionsEnabled is true and all values are 0', () => {
    expect(showCommissionColumn({ commissionsEnabled: true, employees: [row(0)] })).toBe(true);
  });

  it('is true when commissionsEnabled is false but one value is not 0', () => {
    expect(showCommissionColumn({ commissionsEnabled: false, employees: [row(0), row(1250)] })).toBe(true);
  });

  it('is false when commissionsEnabled is false and all values are 0', () => {
    expect(showCommissionColumn({ commissionsEnabled: false, employees: [row(0), row(0)] })).toBe(false);
  });

  it('is false when there is no period', () => {
    expect(showCommissionColumn(null)).toBe(false);
    expect(showCommissionColumn(undefined)).toBe(false);
  });

  it('is false when commissionsEnabled is missing and there are no employees', () => {
    expect(showCommissionColumn({ employees: [] })).toBe(false);
  });
});

describe('payrollColumnCount', () => {
  it('is 13 without the Commission column', () => {
    expect(PAYROLL_BASE_COLUMN_COUNT).toBe(13);
    expect(payrollColumnCount(false)).toBe(13);
  });

  it('is 14 with the Commission column', () => {
    expect(payrollColumnCount(true)).toBe(14);
  });
});

describe('commissionsPageHref', () => {
  it('links to the Payouts tab with a preset period', () => {
    const href = commissionsPageHref({
      preset: 'last_week',
      start: new Date(2026, 11, 7),
      end: new Date(2026, 11, 13),
    });
    expect(href).toBe('/payroll/commissions?tab=payouts&period=last_week');
  });

  it('links with start and end for a custom period', () => {
    const href = commissionsPageHref({
      preset: 'custom',
      start: new Date(2026, 11, 1),
      end: new Date(2026, 11, 13),
    });
    expect(href).toBe('/payroll/commissions?tab=payouts&period=custom&start=2026-12-01&end=2026-12-13');
  });
});

describe('unpaidCommissionNotice (well-architected R2)', () => {
  it('names the unpaid amount when commissions are on', () => {
    expect(unpaidCommissionNotice({ commissionsEnabled: true, unpaidCommissionCents: 1250 })).toBe(
      '$12.50 of commission is not paid: some POS sales have no employee match. Payroll and the Gusto file leave it out.',
    );
  });

  it('is null when nothing is unpaid, the value is missing, or commissions are off', () => {
    expect(unpaidCommissionNotice({ commissionsEnabled: true, unpaidCommissionCents: 0 })).toBeNull();
    expect(unpaidCommissionNotice({ commissionsEnabled: true })).toBeNull();
    expect(unpaidCommissionNotice({ commissionsEnabled: false, unpaidCommissionCents: 500 })).toBeNull();
    expect(unpaidCommissionNotice(null)).toBeNull();
  });
});
