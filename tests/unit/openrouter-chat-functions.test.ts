import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { RETIRED_OPENROUTER_MODEL_IDS } from '../../supabase/functions/_shared/openrouter-models';

// Source checks for the chat and tool edge functions. They run in Deno, so
// Vitest cannot import them. These checks read the source text.
function readSource(name: string): string {
  return readFileSync(resolve(__dirname, `../../supabase/functions/${name}/index.ts`), 'utf8');
}

function expectNoRetiredIds(source: string): void {
  for (const retired of RETIRED_OPENROUTER_MODEL_IDS) {
    for (const quote of ['"', "'", '`']) {
      expect(source).not.toContain(`${quote}${retired}${quote}`);
    }
  }
}

describe('ai-chat-stream OpenRouter request shape', () => {
  const source = readSource('ai-chat-stream');

  it('contains no retired model id', () => {
    expectNoRetiredIds(source);
  });

  it('imports the shared OpenRouter helpers', () => {
    expect(source).toContain('../_shared/openrouter-models.ts');
  });

  it('callOpenRouter takes a list of models and sends the models field', () => {
    expect(source).toMatch(/async function callOpenRouter\(\s*models: string\[\]/);
    expect(source).toContain('...fallbackModelFields(models)');
    expect(source).not.toMatch(/^\s*model,\s*$/m);
  });

  it('the connection loop uses a queue with nextModelQueue', () => {
    expect(source).toContain('nextModelQueue(');
    expect(source).toContain('OPENROUTER_MAX_MODELS_PER_REQUEST');
  });

  it('processStream records the served model', () => {
    expect(source).toMatch(/currentModel = readServedModel\(chunk, currentModel\)/);
    expect(source).toMatch(/triedModels\.push\(currentModel\)/);
  });

  it('MALFORMED fallback calls send one model id', () => {
    expect(source).toMatch(/callOpenRouter\(\[fallbackModel\]/);
  });
});

describe('ai-execute-tool get_ai_insights request shape', () => {
  const source = readSource('ai-execute-tool');

  it('contains no retired model id', () => {
    expectNoRetiredIds(source);
  });

  it('uses a model queue with the shared helpers', () => {
    expect(source).toContain('../_shared/openrouter-models.ts');
    expect(source).toContain('nextModelQueue(');
    expect(source).toContain('...fallbackModelFields(');
    expect(source).not.toMatch(/^\s*model: model\.id,\s*$/m);
  });

  it('reads model_used from the served model', () => {
    expect(source).toContain('readServedModel(data,');
    expect(source).not.toMatch(/model_used: model\.name/);
  });
});
