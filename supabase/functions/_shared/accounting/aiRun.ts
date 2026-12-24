/**
 * One run for the button "AI categorize": load the open lines, propose, save.
 * The edge function gives the database and the model.
 */
import { proposeTreatments, type CategorizationContext, type ModelCall, type OpenItem, type Proposal } from './aiPipeline.ts';

/** One row of suggest_pending_outflow_matches with the name and the date of the expense. */
export interface OpenItemMatch {
  lineId: string;
  id: string;
  name: string;
  date: string;
  amount: number;
  amountDifference: number;
  /** 60 for the same amount, plus points for a near date and a similar name. */
  score: number;
}

export interface CategorizationDeps {
  loadContext: () => Promise<CategorizationContext>;
  loadOpenItems: () => Promise<OpenItemMatch[]>;
  /** NULL when all models failed. */
  callModel: (body: Parameters<ModelCall>[0]) => Promise<{ data: unknown; model: string } | null>;
  /** Returns the number of saved rows. SQL checks each row again. */
  saveProposals: (rows: ReturnType<typeof toRow>[], model: string | null) => Promise<number>;
}

/** The same amount plus a similar name or a date in the same few days. */
const CERTAIN_SCORE = 70;

/** Only an item with the same amount can match. The accept refuses all others. */
function addOpenItems(context: CategorizationContext, matches: OpenItemMatch[]): CategorizationContext {
  const byLine = new Map<string, OpenItem[]>();
  for (const { lineId, id, name, date, amount, amountDifference, score } of matches) {
    if (Math.abs(amountDifference) >= 0.005) continue;
    const items = byLine.get(lineId) ?? [];
    items.push({ id, kind: 'pending_outflow', amount, date, name, exact: score >= CERTAIN_SCORE });
    byLine.set(lineId, items);
  }
  return { ...context, lines: context.lines.map((line) => ({ ...line, openItems: byLine.get(line.id) ?? line.openItems })) };
}

/** The columns of save_bank_proposals. */
function toRow(proposal: Proposal) {
  return {
    transaction_id: proposal.transactionId,
    source: proposal.source,
    action: proposal.action,
    account_id: proposal.accountId,
    split_lines: proposal.splitLines?.map((part) => ({ account_id: part.accountId, amount: part.amount })) ?? null,
    candidate_id: proposal.candidateId,
    candidate_kind: proposal.candidateKind,
    rule_id: proposal.ruleId,
    confidence: proposal.confidence,
    agree: proposal.agree,
    total: proposal.total,
    reason: proposal.reason,
    similar_ids: proposal.similarIds,
    fingerprint: proposal.fingerprint,
  };
}

export async function runCategorization(deps: CategorizationDeps) {
  const loaded = await deps.loadContext();
  if (loaded.lines.length === 0) return { saved: 0, needsPerson: 0, total: 0, modelFailed: false };
  const context = addOpenItems(loaded, await deps.loadOpenItems());
  let model: string | null = null;
  let modelFailed = false;
  const proposals = await proposeTreatments(context, async (body) => {
    const result = await deps.callModel(body);
    if (!result) {
      modelFailed = true;
      return null;
    }
    model = result.model;
    return result.data;
  });
  // No model answered. Do not save "ask" for these lines: the next run tries again.
  const usable = modelFailed ? proposals.filter((proposal) => proposal.source !== 'ai') : proposals;
  const saved = usable.length > 0 ? await deps.saveProposals(usable.map(toRow), model) : 0;
  return {
    saved,
    needsPerson: usable.filter((proposal) => proposal.action === 'ask').length,
    total: context.lines.length,
    modelFailed,
  };
}
