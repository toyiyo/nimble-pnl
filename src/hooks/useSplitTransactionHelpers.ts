import { QueryClient } from "@tanstack/react-query";

/**
 * Shared type for split line data
 */
export interface SplitLine {
  category_id: string;
  amount: number;
  description?: string;
  /** The brand of a bank split line. null: the brand rules decide. */
  segment_id?: string | null;
}

/**
 * Shared type for split form data
 */
export interface SplitFormData {
  splits: SplitLine[];
}

/**
 * Invalidates all split-related queries for both POS and bank transactions
 */
export const invalidateSplitQueries = (queryClient: QueryClient) => {
  queryClient.invalidateQueries({ queryKey: ['unified-sales'] });
  queryClient.invalidateQueries({ queryKey: ['unified-sales-grouped'] });
  queryClient.invalidateQueries({ queryKey: ['pos-sales-splits'] });
  queryClient.invalidateQueries({ queryKey: ['bank-transactions'] });
  void queryClient.invalidateQueries({ queryKey: ['pending-outflow-matches'] });
  queryClient.invalidateQueries({ queryKey: ['bank-transactions-split'] });
  void queryClient.invalidateQueries({ queryKey: ['bank-transaction-splits'] });
  void queryClient.invalidateQueries({ queryKey: ['ledger-segments'] });
  queryClient.invalidateQueries({ queryKey: ['chart-of-accounts'] });
};
