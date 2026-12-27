export type PendingOutflowStatus = 'pending' | 'cleared' | 'voided' | 'stale_30' | 'stale_60' | 'stale_90';
export const PAYMENT_METHODS = ['check', 'ach', 'other'] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

export function isPaymentMethod(value: string): value is PaymentMethod {
  return (PAYMENT_METHODS as readonly string[]).includes(value);
}

/** Account types that an expense category can use. */
export const EXPENSE_CATEGORY_ACCOUNT_TYPES: readonly string[] = ['expense', 'asset', 'cogs'];

export interface PendingOutflow {
  id: string;
  restaurant_id: string;
  vendor_name: string;
  category_id: string | null;
  payment_method: PaymentMethod;
  amount: number;
  issue_date: string;
  due_date: string | null;
  notes: string | null;
  reference_number: string | null;
  status: PendingOutflowStatus;
  linked_bank_transaction_id: string | null;
  cleared_at: string | null;
  voided_at: string | null;
  voided_reason: string | null;
  auto_linked_at: string | null;
  auto_link_suppressed_at: string | null;
  created_at: string;
  updated_at: string;
  chart_account?: {
    account_name: string;
  } | null;
}

export interface PendingOutflowMatch {
  pending_outflow_id: string;
  bank_transaction_id: string;
  match_score: number;
  amount_delta: number;
  date_delta: number;
  payee_similarity: string;
  line_date: string;
  line_amount: number;
  line_description: string | null;
  category_id: string | null;
  category_name: string | null;
}

/** A bank line that can match an expense. */
export interface ExpenseMatchLine {
  bank_transaction_id: string;
  line_date: string;
  amount: number;
  payee: string | null;
  description: string | null;
  institution_name: string | null;
  category_id: string | null;
  category_name: string | null;
  /** A different category ends the loan payment or the asset purchase of the line. */
  has_loan_or_asset: boolean;
  total_count: number;
}

export interface CreatePendingOutflowInput {
  vendor_name: string;
  category_id?: string | null;
  payment_method: PaymentMethod;
  amount: number;
  issue_date: string;
  due_date?: string | null;
  notes?: string | null;
  reference_number?: string | null;
}

export interface UpdatePendingOutflowInput {
  vendor_name?: string;
  category_id?: string | null;
  payment_method?: PaymentMethod;
  amount?: number;
  issue_date?: string;
  due_date?: string | null;
  notes?: string | null;
  reference_number?: string | null;
  status?: PendingOutflowStatus;
  voided_reason?: string | null;
  check_bank_account_id?: string | null;
}
