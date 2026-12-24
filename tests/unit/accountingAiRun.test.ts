import { describe, it, expect, vi } from 'vitest';
import { runCategorization } from '../../supabase/functions/_shared/accounting/aiRun';
import type { OpenItemMatch } from '../../supabase/functions/_shared/accounting/aiRun';
import type { ContextLine } from '../../supabase/functions/_shared/accounting/aiPipeline';

const line = (id: string, extra: Partial<ContextLine> = {}): ContextLine => ({
  id, date: '2026-03-05', amount: -80, description: 'SAMPLE PRODUCE', merchantName: null, bankId: 'b', bankName: 'Test Bank',
  brand: null, transfers: [], openItems: [], rule: null, history: { groups: [], similar: [] }, fingerprint: `fp-${id}`, ...extra,
});
const accounts = [{ id: 'food', code: '5100', name: 'Food', type: 'cogs', description: null, needsPerson: false, isBank: false }];
const answer = { proposals: [{ line: 'L1', action: 'categorize', account_code: '5100', split_lines: [], candidate: null, confidence: 'high', reason: 'r', similar: [] }] };
const withRule = line('t2', { rule: { id: 'rule-1', name: 'Food', accountId: 'food', splitLines: null } });
const deps = (lines: ContextLine[], model: () => Promise<{ data: unknown; model: string } | null>) => ({
  loadContext: vi.fn(async () => ({ accounts, lines })),
  loadOpenItems: vi.fn(async (): Promise<OpenItemMatch[]> => []),
  callModel: vi.fn(model),
  saveProposals: vi.fn(async (rows: unknown[]) => rows.length),
});

describe('runCategorization', () => {
  it('saves the proposals in the form that SQL reads', async () => {
    const d = deps([line('t1')], async () => ({ data: answer, model: 'Test Model' }));
    const result = await runCategorization(d);
    expect(d.saveProposals).toHaveBeenCalledWith([expect.objectContaining({
      transaction_id: 't1', source: 'ai', action: 'categorize', account_id: 'food', split_lines: null, candidate_id: null,
      rule_id: null, confidence: 'low', similar_ids: [], fingerprint: 'fp-t1',
    })], 'Test Model');
    expect(result).toEqual({ saved: 1, needsPerson: 0, total: 1, modelFailed: false });
  });

  it('saves the other steps when the model fails, and leaves the open lines for the next run', async () => {
    const d = deps([line('t1'), withRule], async () => null);
    const result = await runCategorization(d);
    expect(d.saveProposals).toHaveBeenCalledWith([expect.objectContaining({ transaction_id: 't2', source: 'rule' })], null);
    expect(result).toMatchObject({ saved: 1, modelFailed: true });
  });

  it('does nothing when no line is open', async () => {
    const d = deps([], async () => null);
    expect(await runCategorization(d)).toEqual({ saved: 0, needsPerson: 0, total: 0, modelFailed: false });
    expect(d.saveProposals).not.toHaveBeenCalled();
  });

  describe('open items', () => {
    const match = (extra: Partial<OpenItemMatch> = {}): OpenItemMatch => ({
      lineId: 't1', id: 'po-1', name: 'Sample Produce', date: '2026-03-01', amount: 80, amountDifference: 0, score: 80, ...extra });
    const run = async (...items: OpenItemMatch[]) => {
      const d = deps([line('t1')], async () => ({ data: { proposals: [] }, model: 'm' }));
      d.loadOpenItems.mockResolvedValue(items);
      await runCategorization(d);
      return d.saveProposals.mock.calls[0][0][0] as Record<string, unknown>;
    };
    it('proposes a match for one certain item, with no model call', async () => {
      expect(await run(match())).toMatchObject({ source: 'match', action: 'match', candidate_id: 'po-1', candidate_kind: 'pending_outflow', confidence: 'high' });
    });
    it('does not offer an item with a different amount', async () => {
      expect(await run(match({ amountDifference: 0.5 }))).toMatchObject({ action: 'ask' });
    });
    it('does not decide when the name and the date do not agree', async () => {
      expect(await run(match({ score: 65 }))).toMatchObject({ source: 'ai' });
    });
  });

  it('counts the lines that need a person', async () => {
    const d = deps([line('t1')], async () => ({ data: { proposals: [] }, model: 'Test Model' }));
    expect(await runCategorization(d)).toMatchObject({ saved: 1, needsPerson: 1 });
  });
});
