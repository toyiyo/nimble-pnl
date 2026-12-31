import type { BankFeedChange } from '@/hooks/useBankFeed';

/** One row of the list "Changes from the bank". Invented data. */
export const bankFeedChange = (o: Partial<BankFeedChange> = {}): BankFeedChange => ({
  bank_transaction_id: 't1', entry_date: '2026-03-05', description: 'Test line', bank_name: 'Test Bank',
  amount: -100, new_amount: -120, new_status: 'posted', step: 'amount', reason: null, detail: null, can_accept: true, split_key: null, copies: [], ...o,
});
