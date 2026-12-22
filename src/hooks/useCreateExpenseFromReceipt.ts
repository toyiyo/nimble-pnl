import { useMutation, useQueryClient } from '@tanstack/react-query';

import { invalidatePendingOutflowMatchQueries } from '@/hooks/usePendingOutflows';

import type { PaymentMethod } from '@/types/pending-outflows';

import { supabase } from '@/integrations/supabase/client';

export interface CreateExpenseFromReceiptInput {
  receiptId: string;
  vendorName: string;
  amount: number;
  issueDate: string;
  categoryId: string | null;
  paymentMethod: PaymentMethod;
  referenceNumber: string;
}

/**
 * Creates a pending outflow from a receipt import with the
 * create_expense_from_receipt RPC. The hook shows no toast: the caller
 * shows one. The RPC error passes through to the caller unchanged.
 */
export function useCreateExpenseFromReceipt() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (input: CreateExpenseFromReceiptInput): Promise<string> => {
      const { data, error } = await supabase.rpc('create_expense_from_receipt', {
        p_receipt_id: input.receiptId,
        p_vendor_name: input.vendorName,
        p_amount: input.amount,
        p_issue_date: input.issueDate,
        // The category can stay empty. The SQL function accepts NULL, but the
        // generated Args type marks every argument as non-null.
        p_category_id: input.categoryId as string,
        p_payment_method: input.paymentMethod,
        p_reference_number: input.referenceNumber,
      });
      if (error) throw error;
      return data;
    },
    onSuccess: () => {
      invalidatePendingOutflowMatchQueries(queryClient);
    },
  });
}
