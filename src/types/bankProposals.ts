/** One live row of bank_transaction_proposals. Design: docs/accounting/packages/10-ai.md */
export interface BankProposal {
  id: string;
  source: 'transfer' | 'match' | 'rule' | 'history' | 'ai';
  action: 'categorize' | 'split' | 'match' | 'transfer' | 'ask';
  status: 'pending' | 'posted';
  account_id: string | null;
  /** 'loan': the line is a loan payment for the loan screen. 'auto_transfer': the job recorded the transfer. */
  candidate_kind: string | null;
  split_lines: Array<{ account_id: string; amount: number }> | null;
  confidence: 'high' | 'medium' | 'low';
  agree_count: number;
  total_count: number;
  reason: string;
  similar_ids: string[];
}

/** A rule that the app proposes after two equal corrections. */
export interface RuleProposal {
  id: string;
  vendor_key: string;
  direction: 'debit' | 'credit';
  account: { account_name: string; account_code: string } | null;
  connected_bank: { institution_name: string; account_mask: string | null } | null;
}
