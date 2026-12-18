import { describe, it, expect } from 'vitest';
import {
  OPENROUTER_MAX_MODELS_PER_REQUEST,
  DOCUMENT_OCR_MODEL_IDS,
  BANK_STATEMENT_MODEL_IDS,
  RETIRED_OPENROUTER_MODEL_IDS,
  groupModelsForRequests,
  nextModelQueue,
  fallbackModelFields,
  readServedModel,
  formatModelGroup,
} from '../../supabase/functions/_shared/openrouter-models';
import {
  MODELS as ROUTER_MODELS,
  getModel,
  getMalformedFallbackModels,
} from '../../supabase/functions/_shared/model-router';
import { PREFERENCE_MODELS } from '../../supabase/functions/_shared/schedule-preference-llm';
// The real limits from the edge functions. A local copy could drift from production.
import {
  ASSET_DEFAULT_MAX_TOKENS,
  ASSET_REQUESTED_MAX_TOKENS,
  BANK_DEFAULT_MAX_TOKENS,
  BANK_MODEL_TOKEN_LIMITS,
  BANK_REQUESTED_MAX_TOKENS,
  DOCUMENT_MODEL_TOKEN_LIMITS,
  RECEIPT_DEFAULT_MAX_TOKENS,
  RECEIPT_REQUESTED_MAX_TOKENS,
} from '../../supabase/functions/_shared/openrouter-ocr';


describe('groupModelsForRequests', () => {
  it('builds the receipt groups from design 5.1', () => {
    expect(groupModelsForRequests(DOCUMENT_OCR_MODEL_IDS, RECEIPT_REQUESTED_MAX_TOKENS, DOCUMENT_MODEL_TOKEN_LIMITS, RECEIPT_DEFAULT_MAX_TOKENS)).toEqual([
      { models: ['google/gemini-3.5-flash-lite'], maxTokens: 32000 },
      { models: ['meta-llama/llama-4-maverick'], maxTokens: 8192 },
      { models: ['google/gemma-3-27b-it', 'openai/gpt-4.1-nano'], maxTokens: 16384 },
    ]);
  });

  it('builds the asset groups from design 5.1', () => {
    expect(groupModelsForRequests(DOCUMENT_OCR_MODEL_IDS, ASSET_REQUESTED_MAX_TOKENS, DOCUMENT_MODEL_TOKEN_LIMITS, ASSET_DEFAULT_MAX_TOKENS)).toEqual([
      { models: ['google/gemini-3.5-flash-lite'], maxTokens: 16000 },
      { models: ['meta-llama/llama-4-maverick'], maxTokens: 8192 },
      { models: ['google/gemma-3-27b-it', 'openai/gpt-4.1-nano'], maxTokens: 16000 },
    ]);
  });

  it('builds the bank groups from design 5.1', () => {
    expect(groupModelsForRequests(BANK_STATEMENT_MODEL_IDS, BANK_REQUESTED_MAX_TOKENS, BANK_MODEL_TOKEN_LIMITS, BANK_DEFAULT_MAX_TOKENS)).toEqual([
      { models: ['google/gemini-3.5-flash-lite'], maxTokens: 8000 },
      { models: ['meta-llama/llama-4-maverick', 'google/gemma-3-27b-it'], maxTokens: 4096 },
    ]);
  });

  it('puts at most 3 ids in a group and keeps the order', () => {
    const ids = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
    const groups = groupModelsForRequests(ids, 4000, {}, 8192);
    expect(groups.map((g) => g.models)).toEqual([['a', 'b', 'c'], ['d', 'e', 'f'], ['g']]);
    for (const g of groups) {
      expect(g.models.length).toBeLessThanOrEqual(OPENROUTER_MAX_MODELS_PER_REQUEST);
      expect(g.maxTokens).toBe(4000);
    }
  });

  it('gives all ids in a group the same clamped cap', () => {
    const groups = groupModelsForRequests(['a', 'b', 'c'], 10000, { a: 5000, b: 6000, c: 6000 }, 8192);
    expect(groups).toEqual([
      { models: ['a'], maxTokens: 5000 },
      { models: ['b', 'c'], maxTokens: 6000 },
    ]);
  });

  it('deletes duplicate ids', () => {
    const groups = groupModelsForRequests(['a', 'b', 'a', 'c', 'b'], 1000, {}, 8192);
    expect(groups).toEqual([{ models: ['a', 'b', 'c'], maxTokens: 1000 }]);
  });

  it('uses defaultMax for an unknown id', () => {
    const groups = groupModelsForRequests(['unknown/model'], 32000, {}, 8192);
    expect(groups).toEqual([{ models: ['unknown/model'], maxTokens: 8192 }]);
  });

  it('returns no groups for an empty list', () => {
    expect(groupModelsForRequests([], 1000, {}, 8192)).toEqual([]);
  });
});

describe('nextModelQueue', () => {
  const queue = ['a', 'b', 'c', 'd', 'e'];

  it('drops the whole group when servedId is null', () => {
    expect(nextModelQueue(queue, 3, null)).toEqual(['d', 'e']);
  });

  it('drops the ids up to and with the served id', () => {
    expect(nextModelQueue(queue, 3, 'a')).toEqual(['b', 'c', 'd', 'e']);
    expect(nextModelQueue(queue, 3, 'b')).toEqual(['c', 'd', 'e']);
    expect(nextModelQueue(queue, 3, 'c')).toEqual(['d', 'e']);
  });

  it('drops the whole group when the served id is unknown', () => {
    expect(nextModelQueue(queue, 3, 'zzz')).toEqual(['d', 'e']);
  });

  it('does not match a served id outside the group', () => {
    expect(nextModelQueue(queue, 3, 'e')).toEqual(['d', 'e']);
  });

  it('does not change the input queue', () => {
    const copy = [...queue];
    nextModelQueue(queue, 3, 'b');
    expect(queue).toEqual(copy);
  });
});

describe('fallbackModelFields', () => {
  it('returns { models } and no model key', () => {
    const fields = fallbackModelFields(['a', 'b']);
    expect(fields).toEqual({ models: ['a', 'b'] });
    expect('model' in fields).toBe(false);
  });

  it('returns a copy of the list', () => {
    const input = ['a'];
    const fields = fallbackModelFields(input);
    expect(fields.models).not.toBe(input);
  });

  it('throws on an empty list', () => {
    expect(() => fallbackModelFields([])).toThrow();
  });

  it('throws on more than 3 ids', () => {
    expect(() => fallbackModelFields(['a', 'b', 'c', 'd'])).toThrow();
  });
});

describe('readServedModel', () => {
  it('returns a string model field', () => {
    expect(readServedModel({ model: 'google/gemini-3.5-flash-lite' }, 'x')).toBe(
      'google/gemini-3.5-flash-lite',
    );
  });

  it('returns the fallback for other input', () => {
    expect(readServedModel(null, 'fb')).toBe('fb');
    expect(readServedModel(undefined, 'fb')).toBe('fb');
    expect(readServedModel('text', 'fb')).toBe('fb');
    expect(readServedModel({}, 'fb')).toBe('fb');
    expect(readServedModel({ model: 42 }, 'fb')).toBe('fb');
    expect(readServedModel({ model: '' }, 'fb')).toBe('fb');
  });
});

describe('formatModelGroup', () => {
  it('joins the ids in brackets', () => {
    expect(formatModelGroup(['a/x', 'b/y'])).toBe('[a/x, b/y]');
    expect(formatModelGroup(['a/x'])).toBe('[a/x]');
  });
});

describe('model id lists', () => {
  it.each([
    ['DOCUMENT_OCR_MODEL_IDS', DOCUMENT_OCR_MODEL_IDS],
    ['BANK_STATEMENT_MODEL_IDS', BANK_STATEMENT_MODEL_IDS],
  ])('%s is non-empty and has no retired id', (_name, ids) => {
    expect(ids.length).toBeGreaterThan(0);
    for (const id of ids) {
      expect(RETIRED_OPENROUTER_MODEL_IDS).not.toContain(id);
    }
  });

  it('lists the known retired ids', () => {
    expect(RETIRED_OPENROUTER_MODEL_IDS).toEqual(
      expect.arrayContaining([
        'google/gemini-2.5-flash',
        'google/gemini-flash-1.5',
        'anthropic/claude-3-haiku',
      ]),
    );
  });
});

describe('router and preference model ids', () => {
  it('router MODELS contains no retired id', () => {
    const ids = ROUTER_MODELS.map((m) => m.id);
    for (const retired of RETIRED_OPENROUTER_MODEL_IDS) {
      expect(ids).not.toContain(retired);
    }
  });

  it('PREFERENCE_MODELS contains no retired id', () => {
    const ids = PREFERENCE_MODELS.map((m) => m.id);
    expect(ids.length).toBeGreaterThan(0);
    for (const retired of RETIRED_OPENROUTER_MODEL_IDS) {
      expect(ids).not.toContain(retired);
    }
  });

  it('getMalformedFallbackModels includes anthropic/claude-haiku-5.5', () => {
    expect(getMalformedFallbackModels()).toContain('anthropic/claude-haiku-5.5');
  });

  it('narrative routing selects anthropic/claude-haiku-5.5', () => {
    expect(getModel({ routingKey: 'narrative' }).model).toBe('anthropic/claude-haiku-5.5');
  });
});
