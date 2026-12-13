import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { RETIRED_OPENROUTER_MODEL_IDS } from '../../supabase/functions/_shared/openrouter-models';

// Source checks for the document OCR edge functions. They run in Deno, so
// Vitest cannot import them. These checks read the source text.
const OCR_FUNCTIONS = ['process-receipt', 'process-bank-statement', 'process-asset-document'];

function readSource(name: string): string {
  return readFileSync(resolve(__dirname, `../../supabase/functions/${name}/index.ts`), 'utf8');
}

describe.each(OCR_FUNCTIONS)('%s OpenRouter request shape', (name) => {
  const source = readSource(name);

  it('contains no retired model id', () => {
    for (const retired of RETIRED_OPENROUTER_MODEL_IDS) {
      for (const quote of ['"', "'", '`']) {
        expect(source).not.toContain(`${quote}${retired}${quote}`);
      }
    }
  });

  it('builds request groups with the shared helpers', () => {
    expect(source).toContain('../_shared/openrouter-models.ts');
    expect(source).toContain('groupModelsForRequests(');
    expect(source).toContain('fallbackModelFields(');
    expect(source).toContain('max_tokens: group.maxTokens');
  });

  it('reads the served model from the stream', () => {
    expect(source).toContain('readServedModel(');
  });

  it('does not send a single `model` field', () => {
    expect(source).not.toMatch(/^\s*model:\s*modelId,?\s*$/m);
  });

  it('keys the token map on google/gemini-3.5-flash-lite', () => {
    expect(source).toMatch(/["']google\/gemini-3\.5-flash-lite["']:\s*\d+/);
  });
});
