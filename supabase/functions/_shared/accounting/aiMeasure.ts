/**
 * Measure the proposals against the approved answers of one closed month.
 * The history holds only lines from before that month. Pure: the command
 * dev-tools/measure-ai.ts reads the data and writes the report.
 */
import type { ConfidenceLevel, HistoryGroup, VendorHistory } from './aiConfidence.ts';
import { accountTreatment, splitTreatment } from './aiConfidence.ts';
import {
  proposeTreatments,
  type ContextLine, type MatchedRule, type ModelCall, type Proposal, type ProposalAccount,
} from './aiPipeline.ts';
import { vendorKey } from './aiVendorKey.ts';

export const TARGET = 0.95;

export interface MeasureLine extends Omit<ContextLine, 'history' | 'rule' | 'fingerprint'> {
  /** `changedAt` is the date of the last change of the rule. */
  rule: (MatchedRule & { changedAt: string }) | null;
  /** The treatment that a person approved. NULL for an open line. */
  approvedTreatment: string | null;
}

export interface MeasureInput {
  accounts: ProposalAccount[];
  lines: MeasureLine[];
  /** YYYY-MM */
  closedMonths: string[];
}

export interface Score {
  lines: number;
  correct: number;
}

export interface MeasureReport {
  month: string;
  /** Lines with an approved answer. */
  lines: number;
  /** Lines with the proposal "ask". They have no answer to score. */
  sentToPerson: number;
  usedModel: boolean;
  byConfidence: Record<ConfidenceLevel, Score>;
  bySource: Array<Score & { source: string }>;
  byAccount: Array<Score & { treatment: string; label: string; sentToPerson: number }>;
  targetMet: boolean | null;
}

const historyKey = (line: MeasureLine) => {
  const key = vendorKey(line.merchantName, line.description);
  return key === null ? null : `${key}|${line.amount > 0 ? 'in' : 'out'}`;
};

/** The same totals as get_ai_categorization_context in SQL. */
function buildHistory(lines: MeasureLine[]): VendorHistory {
  const groups = new Map<string, HistoryGroup>();
  for (const line of lines) {
    const treatment = line.approvedTreatment as string;
    const amount = Math.abs(line.amount);
    const key = `${treatment}|${line.bankId}`;
    const group = groups.get(key);
    if (!group) {
      groups.set(key, { treatment, bankId: line.bankId, count: 1, lastDate: line.date, minAmount: amount, maxAmount: amount });
      continue;
    }
    group.count += 1;
    group.lastDate = line.date > group.lastDate ? line.date : group.lastDate;
    group.minAmount = Math.min(group.minAmount, amount);
    group.maxAmount = Math.max(group.maxAmount, amount);
  }
  const latest = [...lines].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 3);
  return {
    groups: [...groups.values()],
    similar: latest.map((line) => ({
      id: line.id, date: line.date, amount: line.amount, description: line.description,
      treatment: line.approvedTreatment as string,
    })),
  };
}

function proposedTreatment(proposal: Proposal): string | null {
  switch (proposal.action) {
    case 'categorize': return accountTreatment(proposal.accountId as string);
    case 'split': return splitTreatment((proposal.splitLines ?? []).map((part) => part.accountId));
    case 'transfer': return 'transfer';
    case 'match': return 'match';
    case 'ask': return null;
  }
}

export async function measureMonth(input: MeasureInput, month: string, callModel?: ModelCall): Promise<MeasureReport> {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new Error(`The month "${month}" must have the form YYYY-MM.`);
  if (!input.closedMonths.includes(month)) {
    throw new Error(`The month ${month} is not closed. Its answers are not final.`);
  }
  const start = `${month}-01`;
  const hidden = input.lines.filter((line) => line.date.startsWith(month) && line.approvedTreatment !== null);

  const past = new Map<string, MeasureLine[]>();
  for (const line of input.lines) {
    const key = historyKey(line);
    if (line.date >= start || line.approvedTreatment === null || key === null) continue;
    const lines = past.get(key);
    if (lines) lines.push(line);
    else past.set(key, [line]);
  }

  // Name each field: a spread would also give the approved answer to the model.
  const contextLines = hidden.map((line): ContextLine => {
    const key = historyKey(line);
    return {
      id: line.id, date: line.date, amount: line.amount, description: line.description,
      merchantName: line.merchantName, bankId: line.bankId, bankName: line.bankName, brand: line.brand,
      transfers: line.transfers, openItems: line.openItems,
      // A later rule can come from the answers of this month.
      rule: line.rule && line.rule.changedAt < start ? line.rule : null,
      history: buildHistory(key === null ? [] : past.get(key) ?? []),
    };
  });

  // A request holds a limited number of lines, so run until each line has a proposal.
  const proposals = new Map<string, Proposal>();
  let waiting = contextLines;
  while (waiting.length > 0) {
    const batch = await proposeTreatments(
      { accounts: input.accounts, lines: waiting.slice(0, 100) }, callModel ?? (async () => null));
    if (batch.length === 0) throw new Error('One bank line is too large for a request.');
    for (const proposal of batch) proposals.set(proposal.transactionId, proposal);
    waiting = waiting.filter((line) => !proposals.has(line.id));
  }
  return score(input, month, hidden, proposals, callModel !== undefined);
}

function score(
  input: MeasureInput, month: string, hidden: MeasureLine[], proposals: Map<string, Proposal>, usedModel: boolean,
): MeasureReport {
  const empty = (): Score => ({ lines: 0, correct: 0 });
  const byConfidence = { high: empty(), medium: empty(), low: empty() };
  const bySource = new Map<string, Score>();
  const byTreatment = new Map<string, Score & { sentToPerson: number }>();
  let sentToPerson = 0;

  for (const line of hidden) {
    const approved = line.approvedTreatment as string;
    const proposal = proposals.get(line.id) as Proposal;
    const account = byTreatment.get(approved) ?? { ...empty(), sentToPerson: 0 };
    byTreatment.set(approved, account);
    account.lines += 1;
    const proposed = proposedTreatment(proposal);
    if (proposed === null) {
      sentToPerson += 1;
      account.sentToPerson += 1;
      continue;
    }
    const correct = proposed === approved ? 1 : 0;
    const source = bySource.get(proposal.source) ?? empty();
    bySource.set(proposal.source, source);
    account.correct += correct;
    for (const target of [byConfidence[proposal.confidence], source]) {
      target.lines += 1;
      target.correct += correct;
    }
  }

  const accountNames = new Map(input.accounts.map((account) => [account.id, `${account.code} ${account.name}`]));
  const label = (treatment: string) => {
    const [kind, ids] = treatment.split(':');
    if (!ids) return kind;
    const names = ids.split('+').map((id) => accountNames.get(id) ?? 'Unknown account').join(' + ');
    return kind === 'split' ? `split: ${names}` : names;
  };
  const { high } = byConfidence;
  return {
    month, lines: hidden.length, sentToPerson, usedModel, byConfidence,
    bySource: [...bySource].map(([source, value]) => ({ source, ...value })),
    byAccount: [...byTreatment]
      .map(([treatment, value]) => ({ treatment, label: label(treatment), ...value }))
      .sort((a, b) => b.lines - a.lines || a.label.localeCompare(b.label)),
    targetMet: high.lines === 0 ? null : high.correct / high.lines >= TARGET,
  };
}

const percent = ({ lines, correct }: Score) => (lines === 0 ? 'no lines' : `${((100 * correct) / lines).toFixed(1)}%`);

export function formatReport(report: MeasureReport): string {
  const { high } = report.byConfidence;
  let verdict = 'No high confidence lines, so there is no result.';
  if (report.targetMet !== null) {
    verdict = `Result: ${percent(high)} (${high.correct} of ${high.lines}). Target ${report.targetMet ? 'met' : 'not met'}.`;
  }
  const row = (name: string, value: Score, note = '') =>
    `  ${name.slice(0, 48).padEnd(50)}${percent(value).padStart(9)}  ${value.correct} of ${value.lines}${note}`;
  return [
    `AI proposals for ${report.month}`,
    `Target: 95% correct for high confidence lines. ${verdict}`,
    '',
    `Lines with an approved answer: ${report.lines}`,
    `Lines sent to a person: ${report.sentToPerson}`,
    report.usedModel ? 'The AI model answered the open lines.' : 'No AI model ran. Lines that need it went to a person.',
    '',
    'By confidence level',
    ...(['high', 'medium', 'low'] as const).map((level) => row(level, report.byConfidence[level])),
    '',
    'By step',
    ...report.bySource.map((item) => row(item.source, item)),
    '',
    'By approved account (a line sent to a person counts as not correct)',
    ...report.byAccount.map((item) => row(item.label, item, item.sentToPerson ? `, ${item.sentToPerson} to a person` : '')),
    '',
  ].join('\n');
}
