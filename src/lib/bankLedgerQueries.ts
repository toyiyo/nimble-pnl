import type { QueryClient } from '@tanstack/react-query';

/** Each query that a change of a bank line or its entry can change. */
export const BANK_LEDGER_QUERY_KEYS = [
  'bank-transactions',
  'bank-transfer-suggestions',
  'open-bank-transfers',
  'possible-duplicates',
  'bank-ledger-links',
  'bank-ledger-repair',
  'transfer-clearing-repair',
  'pending-outflows',
  'pending-outflow-matches',
  'chart-of-accounts',
  'income-statement',
  'balance-sheet',
  'trial-balance',
  'connected-banks',
  'connectedBanks',
  'shared-statement-uploads',
  'statement-move-preview',
] as const;

export function invalidateBankLedgerQueries(queryClient: QueryClient) {
  return Promise.all(BANK_LEDGER_QUERY_KEYS.map((key) => queryClient.invalidateQueries({ queryKey: [key] })));
}
