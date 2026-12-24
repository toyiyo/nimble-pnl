import { describe, it, expect } from 'vitest';
import { vendorKey } from '../../supabase/functions/_shared/accounting/aiVendorKey';

// The SQL function bank_vendor_key must give the same results.
// supabase/tests/90_ai_history_rules.test.sql holds the same cases.
export const VENDOR_KEY_CASES: Array<[string | null, string | null, string | null]> = [
  ['Sample Produce Co', 'ACH 99812 SAMPLE', 'sample produce co'],
  [null, 'SAMPLE PRODUCE #1234 AUSTIN TX', 'sample produce austin tx'],
  [null, 'Sample Produce #9876 Austin TX', 'sample produce austin tx'],
  ['', 'POS DEBIT 04/12 DEMO-LINEN  SVC', 'pos debit demo linen svc'],
  ['  ', '12345 678', null],
  [null, null, null],
];

describe('vendorKey', () => {
  it.each(VENDOR_KEY_CASES)('maps %j and %j to %j', (merchant, description, expected) => {
    expect(vendorKey(merchant, description)).toBe(expected);
  });
});
