import { describe, it, expect } from 'vitest';
import {
  calculateConfidence,
  type VendorHistory,
} from '../../supabase/functions/_shared/accounting/aiConfidence';

const group = (treatment: string, count: number, lastDate: string, extra = {}) => ({
  treatment, count, lastDate, bankId: 'bank-1', minAmount: 50, maxAmount: 100, ...extra,
});
const history = (...groups: ReturnType<typeof group>[]): VendorHistory => ({ groups, similar: [] });
const base = { treatment: 'account:food', source: 'ai' as const, amount: -80, bankId: 'bank-1' };

describe('calculateConfidence', () => {
  it('is high when three or more past choices agree', () => {
    const r = calculateConfidence({ ...base, history: history(group('account:food', 3, '2026-02-10')) });
    expect(r.level).toBe('high');
    expect(r).toMatchObject({ agree: 3, total: 3 });
  });

  it('is medium when fewer than three past choices agree', () => {
    expect(calculateConfidence({ ...base, history: history(group('account:food', 2, '2026-02-10')) }).level).toBe('medium');
  });

  it('is low when the vendor has no history, also when the model is certain', () => {
    expect(calculateConfidence({ ...base, modelConfidence: 'high', history: history() }).level).toBe('low');
  });

  it('is low when the history points to a different account', () => {
    const h = history(group('account:rent', 9, '2026-02-10'), group('account:food', 1, '2026-01-10'));
    expect(calculateConfidence({ ...base, modelConfidence: 'high', history: h }).level).toBe('low');
  });

  it('is not high when the latest choice is a different account', () => {
    const h = history(group('account:food', 99, '2026-01-10'), group('account:rent', 1, '2026-02-10'));
    expect(calculateConfidence({ ...base, history: h }).level).toBe('medium');
  });

  it('goes down one level when the model is not certain', () => {
    const h = history(group('account:food', 5, '2026-02-10'));
    expect(calculateConfidence({ ...base, modelConfidence: 'low', history: h }).level).toBe('medium');
  });

  it('goes down one level when the amount is more than three times the largest past amount', () => {
    const h = history(group('account:food', 5, '2026-02-10'));
    expect(calculateConfidence({ ...base, amount: -301, history: h }).level).toBe('medium');
  });

  it('uses the same bank account when that account has enough history', () => {
    const h = history(
      group('account:food', 3, '2026-02-10'),
      group('account:rent', 30, '2026-02-12', { bankId: 'bank-2' }),
    );
    expect(calculateConfidence({ ...base, history: h }).level).toBe('high');
  });

  it('gives a rule with no history the level medium', () => {
    expect(calculateConfidence({ ...base, source: 'rule', history: history() }).level).toBe('medium');
  });

  it('gives a rule that the history contradicts the level low', () => {
    const h = history(group('account:rent', 9, '2026-02-10'));
    expect(calculateConfidence({ ...base, source: 'rule', history: h }).level).toBe('low');
  });
});
