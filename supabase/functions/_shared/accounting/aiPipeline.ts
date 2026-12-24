/**
 * The treatment of each bank line, in this order: exact transfer, open item,
 * rule, vendor history, AI. Pure: the caller gives the facts and the model call.
 * Nothing here posts to the ledger. A person accepts each proposal.
 * Design: docs/accounting/packages/10-ai.md
 */
import {
  accountTreatment, calculateConfidence, mainTreatment, splitTreatment,
  type ConfidenceLevel, type ProposalSource, type VendorHistory,
} from './aiConfidence.ts';
import { readModelOutput, type ModelAnswer } from './aiOutputRules.ts';
import { buildModelRequest } from './aiPrompt.ts';

export interface ProposalAccount {
  id: string;
  code: string;
  name: string;
  type: string;
  description: string | null;
  /** SQL refuses this account for AI and rules (LG008). */
  needsPerson: boolean;
  /** A loan balance. The loan screen divides a payment into principal and interest. */
  isLoan?: boolean;
  isBank: boolean;
  /** The default brand of the account. */
  brand?: string | null;
}

export interface SplitLine {
  accountId: string;
  amount: number;
}

export interface TransferCandidate {
  /** The bank line on the other account. */
  id: string;
  amount: number;
  date: string;
  bankName: string;
  exact: boolean;
}

export interface OpenItem {
  id: string;
  kind: string;
  amount: number;
  date: string;
  name: string;
  exact: boolean;
}

export interface MatchedRule {
  id: string;
  name: string;
  accountId: string | null;
  splitLines: SplitLine[] | null;
}

export interface ContextLine {
  id: string;
  /** The local date, YYYY-MM-DD. */
  date: string;
  /** Positive is money in. */
  amount: number;
  description: string;
  merchantName: string | null;
  bankId: string;
  bankName: string;
  brand: string | null;
  transfers: TransferCandidate[];
  openItems: OpenItem[];
  rule: MatchedRule | null;
  history: VendorHistory;
  /** The version of the line. SQL refuses a proposal for an old version. */
  fingerprint?: string;
}

export interface CategorizationContext {
  accounts: ProposalAccount[];
  lines: ContextLine[];
}

export interface Proposal {
  transactionId: string;
  source: ProposalSource;
  action: ModelAnswer['action'];
  accountId: string | null;
  splitLines: SplitLine[] | null;
  candidateId: string | null;
  candidateKind: string | null;
  ruleId: string | null;
  confidence: ConfidenceLevel;
  agree: number;
  total: number;
  reason: string;
  similarIds: string[];
  fingerprint: string | null;
}

export type ModelCall = (body: ReturnType<typeof buildModelRequest>['body']) => Promise<unknown>;

const ACCOUNT = 'account:';

function proposal(line: ContextLine, fields: Partial<Proposal> & Pick<Proposal, 'source' | 'action' | 'reason'>): Proposal {
  return {
    transactionId: line.id, accountId: null, splitLines: null, candidateId: null, candidateKind: null,
    ruleId: null, confidence: 'low', agree: 0, total: 0, similarIds: [],
    fingerprint: line.fingerprint ?? null, ...fields,
  };
}

const ask = (line: ContextLine, source: ProposalSource, reason: string) =>
  proposal(line, { source, action: 'ask', reason });

/** The screen shows a link to the loans for this kind. */
const askLoan = (line: ContextLine, source: ProposalSource, start: string, ruleId: string | null = null) =>
  proposal(line, {
    source, action: 'ask', candidateKind: 'loan', ruleId,
    reason: `${start} a loan account. A loan payment also has interest. Record it on the loan screen.`,
  });

/** One exact candidate, or null. Two candidates are not certain. */
function onlyExact<T extends { exact: boolean }>(items: T[]): T | null {
  const exact = items.filter((item) => item.exact);
  return exact.length === 1 ? exact[0] : null;
}

function withoutModel(line: ContextLine, accounts: Map<string, ProposalAccount>): Proposal | null {
  const usable = (id: string | null) => {
    const account = id === null ? undefined : accounts.get(id);
    return account !== undefined && !account.needsPerson && !account.isBank;
  };
  const isLoan = (id: string | null) => id !== null && accounts.get(id)?.isLoan === true;
  const similarIds = line.history.similar.slice(0, 3).map((past) => past.id);
  const { bankId, amount, history } = line;

  const transfer = onlyExact(line.transfers);
  if (transfer) {
    return proposal(line, {
      source: 'transfer', action: 'transfer', candidateId: transfer.id, confidence: 'high',
      reason: `The same amount moved on ${transfer.bankName} on ${transfer.date}.`,
    });
  }

  const item = onlyExact(line.openItems);
  if (item) {
    return proposal(line, {
      source: 'match', action: 'match', candidateId: item.id, candidateKind: item.kind, confidence: 'high',
      reason: `The amount agrees with the open item of ${item.name} from ${item.date}.`,
    });
  }

  const { rule } = line;
  if (rule) {
    const reason = `The rule "${rule.name}" fits this line.`;
    const ruleAccounts = rule.splitLines ? rule.splitLines.map((part) => part.accountId) : [rule.accountId];
    if (ruleAccounts.some(isLoan)) return askLoan(line, 'rule', `The rule "${rule.name}" uses`, rule.id);
    const shared = { source: 'rule', ruleId: rule.id, similarIds, reason } as const;
    if (rule.splitLines) {
      if (!rule.splitLines.every((part) => usable(part.accountId))) {
        return ask(line, 'rule', `The rule "${rule.name}" uses an account that a person must pick.`);
      }
      const treatment = splitTreatment(rule.splitLines.map((part) => part.accountId));
      const result = calculateConfidence({ treatment, source: 'rule', amount, bankId, history });
      return proposal(line, {
        ...shared, action: 'split', splitLines: rule.splitLines,
        confidence: result.level, agree: result.agree, total: result.total,
      });
    }
    if (rule.accountId === null || !usable(rule.accountId)) {
      return ask(line, 'rule', `The rule "${rule.name}" uses an account that a person must pick.`);
    }
    const result = calculateConfidence({ treatment: accountTreatment(rule.accountId), source: 'rule', amount, bankId, history });
    return proposal(line, {
      ...shared, action: 'categorize', accountId: rule.accountId,
      confidence: result.level, agree: result.agree, total: result.total,
    });
  }

  const treatment = mainTreatment(history, bankId);
  if (treatment === null) return null;
  const result = calculateConfidence({ treatment, source: 'history', amount, bankId, history });
  if (treatment === 'transfer' && result.level !== 'low' && line.transfers.length === 0) {
    return ask(line, 'history', 'Past lines of this vendor are transfers. The other side is not in the bank data.');
  }
  // "account:<id>" or "split:<id>+<id>". The amounts of a payment change each month.
  if (result.level !== 'low' && treatment.split(':').slice(1).join('').split('+').some(isLoan)) {
    return askLoan(line, 'history', 'Past choices for this vendor use');
  }
  // The model decides when the past choices do not fully agree.
  if (!treatment.startsWith(ACCOUNT) || result.level !== 'high') return null;
  const accountId = treatment.slice(ACCOUNT.length);
  if (!usable(accountId)) {
    return ask(line, 'history', 'Past choices for this vendor use an account that a person must pick.');
  }
  return proposal(line, {
    source: 'history', action: 'categorize', accountId, similarIds,
    confidence: result.level, agree: result.agree, total: result.total,
    reason: `${result.agree} of ${result.total} past choices for this vendor use this account.`,
  });
}

function fromModel(line: ContextLine, answer: ModelAnswer | undefined): Proposal {
  if (!answer) return ask(line, 'ai', 'AI gave no answer that passes the checks.');
  const fields = { source: 'ai', reason: answer.reason, similarIds: answer.similarIds } as const;
  if (answer.action === 'ask') return proposal(line, { ...fields, action: 'ask' });
  if (answer.action === 'match' || answer.action === 'transfer') {
    // Only one exact candidate gives a high confidence, and that line never gets here.
    const kind = line.openItems.find((item) => item.id === answer.candidateId)?.kind ?? null;
    return proposal(line, { ...fields, action: answer.action, candidateId: answer.candidateId, candidateKind: answer.action === 'match' ? kind : null });
  }
  const treatment = answer.splitLines
    ? splitTreatment(answer.splitLines.map((part) => part.accountId))
    : accountTreatment(answer.accountId ?? '');
  const result = calculateConfidence({
    treatment,
    source: 'ai', amount: line.amount, bankId: line.bankId, history: line.history,
    modelConfidence: answer.confidence,
  });
  // The history can confirm the accounts of a split, but not the amounts.
  let level = answer.splitLines && result.level === 'high' ? 'medium' : result.level;
  // A possible transfer must not become income or a cost without a check.
  if (line.transfers.length > 0) level = 'low';
  return proposal(line, {
    ...fields, action: answer.action, accountId: answer.accountId, splitLines: answer.splitLines,
    confidence: level, agree: result.agree, total: result.total,
  });
}

/**
 * One proposal for each line, in the order of the input. A line that does not
 * fit in the request to the model is not in the result. The next run takes it.
 */
export async function proposeTreatments(context: CategorizationContext, callModel: ModelCall): Promise<Proposal[]> {
  const accounts = new Map(context.accounts.map((account) => [account.id, account]));
  const done = new Map<string, Proposal>();
  const open: ContextLine[] = [];
  for (const line of context.lines) {
    const result = withoutModel(line, accounts);
    if (result) done.set(line.id, result);
    else open.push(line);
  }

  if (open.length > 0) {
    const { body, lineIds } = buildModelRequest({ accounts: context.accounts, lines: open });
    const sent = open.slice(0, lineIds.length);
    let output: unknown = null;
    if (sent.length > 0) {
      try {
        output = await callModel(body);
      } catch (error) {
        console.error('The AI call failed:', error instanceof Error ? error.message : error);
      }
    }
    const answers = readModelOutput(output, sent, context.accounts);
    for (const line of sent) done.set(line.id, fromModel(line, answers.get(line.id)));
  }
  return context.lines.flatMap((line) => done.get(line.id) ?? []);
}
