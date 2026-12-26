/**
 * One run for the button "AI categorize": load the open lines, propose, save.
 * The edge function gives the database and the model.
 */
import { proposeTreatments, type CategorizationContext, type ModelCall, type Proposal } from './aiPipeline.ts';

export interface CategorizationDeps {
  loadContext: () => Promise<CategorizationContext>;
  /** NULL when all models failed. */
  callModel: (body: Parameters<ModelCall>[0]) => Promise<{ data: unknown; model: string } | null>;
  /** Returns the number of saved rows. SQL checks each row again. */
  saveProposals: (rows: ReturnType<typeof toRow>[], model: string | null) => Promise<number>;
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
  const context = await deps.loadContext();
  if (context.lines.length === 0) return { saved: 0, needsPerson: 0, total: 0, modelFailed: false };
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
