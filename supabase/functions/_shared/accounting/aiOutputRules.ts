/**
 * The server rules for the output of the model. An answer that breaks one rule
 * is refused, and the line goes to a person. The model can obey text from a bank
 * description, so these rules do not trust any field.
 */
import type { ConfidenceLevel } from './aiConfidence.ts';
import type { ContextLine, ProposalAccount, SplitLine } from './aiPipeline.ts';
import { allowedAccounts, cleanText } from './aiPrompt.ts';

export interface ModelAnswer {
  action: 'categorize' | 'split' | 'match' | 'transfer' | 'ask';
  accountId: string | null;
  splitLines: SplitLine[] | null;
  candidateId: string | null;
  confidence: ConfidenceLevel;
  reason: string;
  similarIds: string[];
}

const FIELDS = ['line', 'action', 'account_code', 'split_lines', 'candidate', 'confidence', 'reason', 'similar'];
const MAX_SPLIT_LINES = 10;
const MAX_REASON = 300;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const hasOnly = (value: Record<string, unknown>, fields: string[]) =>
  Object.keys(value).length === fields.length && fields.every((field) => field in value);
const isLevel = (value: unknown): value is ConfidenceLevel =>
  value === 'high' || value === 'medium' || value === 'low';
const cents = (amount: number) => Math.round(amount * 100);

/** `M2` gives the second item. NULL when the name is not in the list. */
function byName<T>(items: T[], prefix: string, name: unknown): T | null {
  if (typeof name !== 'string' || !new RegExp(`^${prefix}[1-9][0-9]{0,2}$`).test(name)) return null;
  return items[Number(name.slice(1)) - 1] ?? null;
}

function readSplit(value: unknown, amount: number, idByCode: Map<string, string>): SplitLine[] | null {
  if (!Array.isArray(value) || value.length < 2 || value.length > MAX_SPLIT_LINES) return null;
  const lines: SplitLine[] = [];
  for (const part of value) {
    if (!isRecord(part) || !hasOnly(part, ['account_code', 'amount'])) return null;
    const accountId = idByCode.get(String(part.account_code));
    const partAmount = part.amount;
    if (!accountId || typeof partAmount !== 'number' || !(partAmount > 0)) return null;
    if (Math.abs(partAmount * 100 - cents(partAmount)) > 1e-6) return null;
    lines.push({ accountId, amount: partAmount });
  }
  const total = lines.reduce((sum, part) => sum + cents(part.amount), 0);
  return total === cents(Math.abs(amount)) ? lines : null;
}

/** Return the checked answer, or null when the answer breaks a rule. */
function readAnswer(raw: Record<string, unknown>, line: ContextLine, idByCode: Map<string, string>): ModelAnswer | null {
  if (!hasOnly(raw, FIELDS) || !isLevel(raw.confidence) || typeof raw.reason !== 'string') return null;

  const answer = { accountId: null, splitLines: null, candidateId: null } as Pick<ModelAnswer, 'accountId' | 'splitLines' | 'candidateId'>;
  switch (raw.action) {
    case 'categorize':
      answer.accountId = idByCode.get(String(raw.account_code)) ?? null;
      if (!answer.accountId) return null;
      break;
    case 'split':
      answer.splitLines = readSplit(raw.split_lines, line.amount, idByCode);
      if (!answer.splitLines) return null;
      break;
    case 'match':
      answer.candidateId = byName(line.openItems, 'M', raw.candidate)?.id ?? null;
      if (!answer.candidateId) return null;
      break;
    case 'transfer':
      answer.candidateId = byName(line.transfers, 'X', raw.candidate)?.id ?? null;
      if (!answer.candidateId) return null;
      break;
    case 'ask':
      break;
    default:
      return null;
  }

  const similar = (Array.isArray(raw.similar) ? raw.similar : [])
    .map((name) => byName(line.history.similar, 'H', name)?.id)
    .filter((id): id is string => id !== undefined);
  return {
    ...answer,
    action: raw.action,
    confidence: raw.confidence,
    reason: cleanText(raw.reason, MAX_REASON),
    similarIds: [...new Set(similar)].slice(0, 3),
  };
}

/** `lines[i]` has the name `L{i+1}`. A line with no correct answer is not in the result. */
export function readModelOutput(
  output: unknown, lines: ContextLine[], accounts: ProposalAccount[],
): Map<string, ModelAnswer> {
  const result = new Map<string, ModelAnswer>();
  if (!isRecord(output) || !Array.isArray(output.proposals)) return result;
  const idByCode = new Map(allowedAccounts(accounts).map((account) => [account.code, account.id]));

  const seen = new Set<string>();
  for (const raw of output.proposals) {
    if (!isRecord(raw)) continue;
    const line = byName(lines, 'L', raw.line);
    if (!line) continue;
    if (seen.has(line.id)) {
      // Two answers for one line: neither is safe.
      result.delete(line.id);
      continue;
    }
    seen.add(line.id);
    const answer = readAnswer(raw, line, idByCode);
    if (answer) result.set(line.id, answer);
  }
  return result;
}
