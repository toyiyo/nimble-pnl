import type { QueryClient } from '@tanstack/react-query';

/** Each query that a change of a bank line or its entry can change. */
export const BANK_LEDGER_QUERY_KEYS = [
  'bank-transactions',
  'bank-transfer-suggestions',
  'open-bank-transfers',
  'possible-duplicates',
  'bank-ledger-links',
  'bank-ledger-repair',
  'pending-outflows',
  'pending-outflow-matches',
  'chart-of-accounts',
  'income-statement',
  'balance-sheet',
] as const;

export function invalidateBankLedgerQueries(queryClient: QueryClient) {
  for (const key of BANK_LEDGER_QUERY_KEYS) {
    queryClient.invalidateQueries({ queryKey: [key] });
  }
}
