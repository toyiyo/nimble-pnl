import { describe, expect, it } from 'vitest';

import { isExpenseDateFarFromUpload } from '@/lib/expenseUploadDate';

const TZ = 'America/Chicago';

describe('isExpenseDateFarFromUpload', () => {
  it('flags a date more than one year before the upload', () => {
    expect(isExpenseDateFarFromUpload('2025-03-09', '2026-03-10T18:00:00Z', TZ)).toBe(true);
  });

  it('does not flag a date exactly one year before the upload', () => {
    expect(isExpenseDateFarFromUpload('2025-03-10', '2026-03-10T18:00:00Z', TZ)).toBe(false);
  });

  it('flags a date more than one year after the upload', () => {
    expect(isExpenseDateFarFromUpload('2027-03-11', '2026-03-10T18:00:00Z', TZ)).toBe(true);
    expect(isExpenseDateFarFromUpload('2027-03-10', '2026-03-10T18:00:00Z', TZ)).toBe(false);
  });

  it('uses the local day of the restaurant for the upload', () => {
    // 03:00 UTC on March 11 is still March 10 in Chicago.
    expect(isExpenseDateFarFromUpload('2025-03-10', '2026-03-11T03:00:00Z', TZ)).toBe(false);
  });

  it('uses February 28 when the upload day is February 29', () => {
    expect(isExpenseDateFarFromUpload('2023-02-28', '2024-02-29T18:00:00Z', TZ)).toBe(false);
    expect(isExpenseDateFarFromUpload('2023-02-27', '2024-02-29T18:00:00Z', TZ)).toBe(true);
  });

  it('does not flag a missing or invalid date', () => {
    expect(isExpenseDateFarFromUpload(null, '2026-03-10T18:00:00Z', TZ)).toBe(false);
    expect(isExpenseDateFarFromUpload('2020-01-01', null, TZ)).toBe(false);
    expect(isExpenseDateFarFromUpload('not a date', '2026-03-10T18:00:00Z', TZ)).toBe(false);
  });
});
