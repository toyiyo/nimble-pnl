/**
 * Confidence of a proposal, calculated from the past choices for the vendor.
 * The model does not set the confidence. It can only decrease it.
 */
export type ConfidenceLevel = 'high' | 'medium' | 'low';
export type ProposalSource = 'transfer' | 'match' | 'rule' | 'history' | 'ai';

/** One treatment that people approved for this vendor, on one bank account. */
export interface HistoryGroup {
  /** `account:<id>`, `split:<id>+<id>` with sorted ids, or `transfer`. */
  treatment: string;
  bankId: string;
  count: number;
  /** YYYY-MM-DD */
  lastDate: string;
  minAmount: number;
  maxAmount: number;
}

export interface SimilarLine {
  id: string;
  date: string;
  amount: number;
  description: string;
  treatment: string;
}

/** The groups hold only lines with the same direction of money. */
export interface VendorHistory {
  groups: HistoryGroup[];
  similar: SimilarLine[];
}

export const accountTreatment = (accountId: string) => `account:${accountId}`;
export const splitTreatment = (accountIds: string[]) => `split:${[...new Set(accountIds)].sort().join('+')}`;

const LEVELS: ConfidenceLevel[] = ['low', 'medium', 'high'];
const MIN_LINES_FOR_HIGH = 3;
const HIGH_SHARE = 0.95;
const MEDIUM_SHARE = 0.6;
const UNUSUAL_AMOUNT_FACTOR = 3;

/** Use one bank account when it has enough lines. Else use all bank accounts. */
function relevantGroups(history: VendorHistory, bankId: string): HistoryGroup[] {
  const sameBank = history.groups.filter((group) => group.bankId === bankId);
  return countLines(sameBank) >= MIN_LINES_FOR_HIGH ? sameBank : history.groups;
}

const countLines = (groups: HistoryGroup[]) => groups.reduce((sum, group) => sum + group.count, 0);

/** The treatment with the most lines, or null when there is no history. */
export function mainTreatment(history: VendorHistory, bankId: string): string | null {
  const counts = new Map<string, number>();
  for (const { treatment, count } of relevantGroups(history, bankId)) {
    counts.set(treatment, (counts.get(treatment) ?? 0) + count);
  }
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}

export function calculateConfidence(input: {
  treatment: string;
  source: ProposalSource;
  amount: number;
  bankId: string;
  history: VendorHistory;
  modelConfidence?: ConfidenceLevel;
}): { level: ConfidenceLevel; agree: number; total: number } {
  const groups = relevantGroups(input.history, input.bankId);
  const agreeing = groups.filter((group) => group.treatment === input.treatment);
  const total = countLines(groups);
  const agree = countLines(agreeing);
  if (total === 0) return { level: input.source === 'rule' ? 'medium' : 'low', agree, total };

  const share = agree / total;
  const latestDate = groups.reduce((latest, group) => (group.lastDate > latest ? group.lastDate : latest), '');
  const latestAgrees = groups.every((group) => group.lastDate < latestDate || group.treatment === input.treatment);
  let level = 0;
  if (share >= MEDIUM_SHARE) level = 1;
  if (share >= HIGH_SHARE && total >= MIN_LINES_FOR_HIGH && latestAgrees) level = 2;

  const largest = Math.max(...agreeing.map((group) => group.maxAmount));
  const unusualAmount = agree > 0 && Math.abs(input.amount) > largest * UNUSUAL_AMOUNT_FACTOR;
  const modelDoubts = input.modelConfidence !== undefined && input.modelConfidence !== 'high';
  if (unusualAmount || modelDoubts) level = Math.max(0, level - 1);
  return { level: LEVELS[level], agree, total };
}
