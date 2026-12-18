import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { RETIRED_OPENROUTER_MODEL_IDS } from '../../supabase/functions/_shared/openrouter-models';

// Source checks for the document OCR edge functions. They run in Deno, so
// Vitest cannot import them. These checks read the source text. The behavior
// tests for the shared code are in openrouter-ocr.test.ts.
const OCR_FUNCTIONS = ['process-receipt', 'process-bank-statement', 'process-asset-document'];
const GROUPS_BY_FUNCTION: Record<string, string> = {
  'process-receipt': 'RECEIPT_MODEL_GROUPS',
  'process-bank-statement': 'BANK_MODEL_GROUPS',
  'process-asset-document': 'ASSET_MODEL_GROUPS',
};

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

  it('uses the shared OCR module for the request, the stream, and the group loop', () => {
    expect(source).toContain('../_shared/openrouter-ocr.ts');
    for (const helper of ['buildOcrRequestBody(', 'callModelGroup(', 'runModelGroups(', 'readOpenRouterStream(']) {
      expect(source).toContain(helper);
    }
  });

  it('uses its own production model groups', () => {
    expect(source).toContain(`${GROUPS_BY_FUNCTION[name]},`);
  });

  it('logs with the shared helpers (served model and real attempt)', () => {
    expect(source).toContain('ocrLogMetadata(');
    expect(source).toContain('ocrFailureLog(');
  });

  it('keeps no local copy of the stream reader or the group loop', () => {
    expect(source).not.toMatch(/async function (processStreamedResponse|callModelGroup)\(/);
    expect(source).not.toMatch(/const MODEL_GROUPS\b/);
  });
});
