import type { QueryClient } from '@tanstack/react-query';

/**
 * Each query that a change of a bank line or its entry can change. `bank-feed-repair` is not here: it
 * checks each held line, so it loads again only after a sync, after a repair and when its dialog opens.
 */
export const BANK_LEDGER_QUERY_KEYS = [
  'bank-transactions',
  'bank-transfer-suggestions',
  'open-bank-transfers',
  'possible-duplicates',
  'bank-ledger-links',
  'bank-ledger-repair',
  'transfer-clearing-repair',
  'bank-feed-changes',
  'old-pending-bank-lines',
  'pending-outflows',
  'pending-outflow-matches',
  'chart-of-accounts',
  'income-statement',
  'balance-sheet',
  'trial-balance',
  'journal-entries',
  'cash-flow-metrics',
  'connected-banks',
  'connectedBanks',
  'shared-statement-uploads',
  'statement-move-preview',
] as const;

export function invalidateBankLedgerQueries(queryClient: QueryClient) {
  return Promise.all(BANK_LEDGER_QUERY_KEYS.map((key) => queryClient.invalidateQueries({ queryKey: [key] })));
}
