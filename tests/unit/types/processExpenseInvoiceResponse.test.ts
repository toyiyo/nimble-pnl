/**
 * Compile-time check: `processInvoice` in `useExpenseInvoiceUpload` returns
 * `Promise<ProcessExpenseInvoiceResponse | null>`. The edge function and the
 * hook share that one type, so the date check fields reach the forms.
 * `npm run typecheck:types` is the real test.
 */
import { describe, it, expect } from 'vitest';
import type { ProcessExpenseInvoiceResponse } from '../../../supabase/functions/_shared/invoiceDateCheck';
import type { useExpenseInvoiceUpload } from '@/hooks/useExpenseInvoiceUpload';

type ProcessInvoiceResult = Awaited<ReturnType<ReturnType<typeof useExpenseInvoiceUpload>['processInvoice']>>;
type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;

const returnsSharedType: Equal<ProcessInvoiceResult, ProcessExpenseInvoiceResponse | null> = true;

const sample: ProcessExpenseInvoiceResponse = {
  success: true,
  vendorName: null,
  invoiceNumber: null,
  invoiceDate: '2026-12-15',
  dueDate: null,
  totalAmount: null,
  fieldConfidence: {
    vendorName: null,
    invoiceNumber: null,
    invoiceDate: 0.69,
    dueDate: null,
    totalAmount: null,
  },
  invoiceDateRaw: '12/15/26',
  dateCorrection: { from: '2006-12-15', to: '2026-12-15', raw: '12/15/26' },
  suggestedInvoiceDate: null,
};

describe('ProcessExpenseInvoiceResponse', () => {
  it('is the return type of processInvoice', () => {
    expect(returnsSharedType).toBe(true);
    expect(sample.dateCorrection?.to).toBe('2026-12-15');
  });
});
