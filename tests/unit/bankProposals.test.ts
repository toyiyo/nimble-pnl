import { describe, it, expect } from 'vitest';
import { agreementText, canAccept, needsLoanScreen, postedLabel, proposalTitle } from '@/lib/bankProposals';
import type { BankProposal } from '@/types/bankProposals';

const proposal = (extra: Partial<BankProposal> = {}): BankProposal => ({
  id: 'p', source: 'ai', action: 'categorize', status: 'pending', account_id: 'a', split_lines: null,
  confidence: 'high', agree_count: 4, total_count: 5, reason: 'r', similar_ids: [], candidate_kind: null, ...extra,
});
const accounts = [{ id: 'a', account_name: 'Food Cost' }, { id: 'b', account_name: 'Rent' }];

describe('bankProposals', () => {
  it('names each action', () => {
    expect(proposalTitle(proposal(), accounts)).toBe('Food Cost');
    expect(proposalTitle(proposal({ action: 'split', account_id: null, split_lines: [{ account_id: 'a', amount: 1 }, { account_id: 'b', amount: 2 }] }), accounts)).toBe('Split: Food Cost, Rent');
    expect(proposalTitle(proposal({ action: 'transfer', account_id: null }), accounts)).toBe('Transfer between your accounts');
    expect(proposalTitle(proposal({ action: 'match', account_id: null }), accounts)).toBe('Match to an open item');
    expect(proposalTitle(proposal({ action: 'ask', account_id: null }), accounts)).toBe('Needs your choice');
    expect(proposalTitle(proposal({ account_id: 'gone' }), accounts)).toBe('Unknown account');
  });
  it('accepts only a pending proposal that has an answer', () => {
    expect(canAccept(proposal())).toBe(true);
    expect(canAccept(proposal({ action: 'ask' }))).toBe(false);
    expect(canAccept(proposal({ status: 'posted' }))).toBe(false);
    expect(canAccept(null)).toBe(false);
  });
  it('labels only an automatic posting', () => {
    expect(postedLabel(proposal())).toBeNull();
    expect(postedLabel(null)).toBeNull();
    expect(postedLabel(proposal({ status: 'posted', source: 'rule' }))).toBe('Rule');
    expect(postedLabel(proposal({ status: 'posted', source: 'history' }))).toBe('AI');
  });
  it('sends a loan payment to the loan screen', () => {
    expect(needsLoanScreen(proposal({ action: 'ask', candidate_kind: 'loan' }))).toBe(true);
    expect(needsLoanScreen(proposal({ action: 'ask', candidate_kind: null }))).toBe(false);
  });
  it('explains the confidence', () => {
    expect(agreementText(proposal())).toBe('4 of 5 past choices for this vendor agree.');
    expect(agreementText(proposal({ total_count: 0 }))).toBe('No past choices for this vendor.');
  });
});
