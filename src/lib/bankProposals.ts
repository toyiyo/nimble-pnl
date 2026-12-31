import type { ChartAccount } from '@/hooks/useChartOfAccounts';
import type { BankProposal } from '@/types/bankProposals';

/** The name of what the proposal does. */
export function proposalTitle(proposal: BankProposal, accounts: Pick<ChartAccount, 'id' | 'account_name'>[]): string {
  const name = (id: string | null) => accounts.find((account) => account.id === id)?.account_name ?? 'Unknown account';
  switch (proposal.action) {
    case 'categorize': return name(proposal.account_id);
    case 'split': return `Split: ${(proposal.split_lines ?? []).map((line) => name(line.account_id)).join(', ')}`;
    case 'match': return 'Match to an open item';
    case 'transfer': return 'Transfer between your accounts';
    case 'ask': return 'Needs your choice';
  }
}

/** "ask" has nothing to accept: the user picks an account. */
export const canAccept = (proposal: BankProposal | null): proposal is BankProposal =>
  proposal?.status === 'pending' && proposal.action !== 'ask';

/** A loan payment also has interest, so the loan screen records it. */
export const needsLoanScreen = (proposal: BankProposal): boolean =>
  proposal.action === 'ask' && proposal.candidate_kind === 'loan';

/** The job for clear transfers recorded this line. No person accepted it. */
export const isAutoTransfer = (proposal: BankProposal | null): boolean =>
  proposal?.status === 'posted' && proposal.candidate_kind === 'auto_transfer';

/** The label of an automatic posting, or null when a person posted the line. A recorded transfer has its own label. */
export function postedLabel(proposal: BankProposal | null): 'AI' | 'Rule' | null {
  if (proposal?.status !== 'posted' || isAutoTransfer(proposal)) return null;
  return proposal.source === 'rule' ? 'Rule' : 'AI';
}

export function agreementText({ agree_count, total_count }: BankProposal): string {
  if (total_count === 0) return 'No past choices for this vendor.';
  return `${agree_count} of ${total_count} past choices for this vendor agree.`;
}
