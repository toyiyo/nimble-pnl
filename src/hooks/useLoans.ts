import { useQuery } from '@tanstack/react-query';

import { supabase } from '@/integrations/supabase/client';
import { useLedgerMutation } from '@/hooks/useLedgerMutation';
import type { Database, Json } from '@/integrations/supabase/types';

type Functions = Database['public']['Functions'];

export type InterestMethod = 'monthly' | '30/360' | 'actual/360' | 'actual/365';
export type Loan = Functions['get_loans']['Returns'][number];
export type LoanPaymentCandidate = Functions['get_loan_payment_candidates']['Returns'][number];
export type LoanActivity = Functions['get_loan_activity']['Returns'][number];

export interface LoanInput {
  id: string;
  lender: string;
  liability_account_id: string;
  interest_account_id: string | null;
  fee_account_id: string | null;
  escrow_account_id: string | null;
  start_date: string;
  annual_rate_pct: number;
  interest_method: InterestMethod;
  payment_amount: number | null;
  bank_text: string | null;
  opening_principal: number;
  opening_date: string | null;
  status: string;
  notes: string | null;
}

export interface DrawLine {
  account_id?: string;
  asset_id?: string;
  amount: number;
}

export interface DrawInput {
  loanId: string;
  /** Made one time for each open form, so a retry does not post a second draw. */
  disbursementId: string;
  date: string;
  lines: DrawLine[];
  description: string;
  bankTransactionId?: string;
}

export interface LoanPaymentInput {
  loanId: string;
  transactionId: string;
  interest: number;
  principal: number;
  fees: number;
  escrow: number;
  statementBalance: number | null;
}

export interface UndoActivityInput {
  activity: Pick<LoanActivity, 'activity_id' | 'kind'>;
  /** Only for a draw with no bank line, when its month is closed. */
  reversalDate?: string;
}

/** The start values for a new loan, from one bank line. */
export function useLoanBankLine(restaurantId: string, lineId: string | null) {
  return useQuery({
    queryKey: ['loan-bank-line', restaurantId, lineId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('bank_transactions')
        .select('amount, description, merchant_name')
        .eq('restaurant_id', restaurantId)
        .eq('id', lineId!)
        .maybeSingle();
      if (error) throw error;
      if (!data) return null;
      return {
        lender: data.merchant_name ?? '',
        payment: Math.abs(data.amount),
        // An empty text finds the lines with the name of the lender.
        bankText: data.merchant_name ? '' : data.description,
      };
    },
    enabled: lineId !== null,
    staleTime: 30000,
  });
}

export function useLoans(restaurantId: string | undefined) {
  const loans = useQuery({
    queryKey: ['loans', restaurantId],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('get_loans', { p_restaurant_id: restaurantId ?? '' });
      if (error) throw error;
      return data;
    },
    enabled: !!restaurantId,
    staleTime: 30000,
  });

  const candidates = useQuery({
    queryKey: ['loan-payment-candidates', restaurantId],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('get_loan_payment_candidates', { p_restaurant_id: restaurantId ?? '' });
      if (error) throw error;
      return data;
    },
    enabled: !!restaurantId,
    staleTime: 30000,
  });

  const saveLoan = useLedgerMutation({
    run: async (loan: LoanInput) => {
      const { error } = await supabase.rpc('save_loan', {
        p_restaurant_id: restaurantId ?? '',
        p_loan: loan as unknown as Json,
      });
      if (error) throw error;
    },
    success: () => ({ title: 'Loan saved' }),
  });

  const recordDraw = useLedgerMutation({
    run: async (draw: DrawInput) => {
      const { error } = await supabase.rpc('record_loan_disbursement', {
        p_loan_id: draw.loanId,
        p_disbursement_id: draw.disbursementId,
        p_date: draw.date,
        p_lines: draw.lines as unknown as Json,
        p_description: draw.description,
        p_bank_transaction_id: draw.bankTransactionId,
      });
      if (error) throw error;
    },
    success: () => ({ title: 'Draw posted' }),
  });

  const recordPayment = useLedgerMutation({
    run: async (payment: LoanPaymentInput) => {
      const { error } = await supabase.rpc('record_loan_payment', {
        p_loan_id: payment.loanId,
        p_transaction_id: payment.transactionId,
        p_interest: payment.interest,
        p_principal: payment.principal,
        p_fees: payment.fees,
        p_escrow: payment.escrow,
        p_statement_balance: payment.statementBalance ?? undefined,
      });
      if (error) throw error;
    },
    success: () => ({ title: 'Loan payment posted' }),
  });

  const undoActivity = useLedgerMutation({
    run: async ({ activity, reversalDate }: UndoActivityInput) => {
      const reason = 'The user undid this record';
      const { error } =
        activity.kind === 'payment'
          ? await supabase.rpc('void_loan_payment', { p_payment_id: activity.activity_id, p_reason: reason })
          : await supabase.rpc('void_loan_disbursement', {
              p_disbursement_id: activity.activity_id, p_reason: reason, p_reversal_date: reversalDate,
            });
      if (error) throw error;
    },
    success: () => ({ title: 'Entry reversed' }),
  });

  return {
    loans: loans.data ?? [],
    candidates: candidates.data ?? [],
    isLoading: loans.isLoading || candidates.isLoading,
    /** After a draw or a payment, the old suggestions are wrong until the new list arrives. */
    isRefreshingCandidates: candidates.isFetching,
    error: loans.error ?? candidates.error,
    saveLoan,
    recordDraw,
    recordPayment,
    undoActivity,
  };
}

export function useLoanActivity(loanId: string | null) {
  return useQuery({
    queryKey: ['loan-activity', loanId],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('get_loan_activity', { p_loan_id: loanId ?? '' });
      if (error) throw error;
      return data;
    },
    enabled: !!loanId,
    staleTime: 30000,
  });
}
