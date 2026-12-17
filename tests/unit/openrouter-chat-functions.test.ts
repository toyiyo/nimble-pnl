import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { RETIRED_OPENROUTER_MODEL_IDS } from '../../supabase/functions/_shared/openrouter-models';

// Source checks for the chat and tool edge functions. They run in Deno, so
// Vitest cannot import them. These checks read the source text. The behavior
// tests for the shared queue are in openrouter-queue.test.ts.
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

  it('the connection loop uses the shared queue', () => {
    expect(source).toContain('../_shared/openrouter-queue.ts');
    expect(source).toContain('runModelQueue(');
    expect(source).toContain('fetchOpenRouter(');
  });

  it('logs a group as one bracketed label', () => {
    expect(source).toContain('formatModelGroup(models)');
    expect(source).not.toContain("models.join(',')");
  });

  it('starts the SSE stream with the group that connected', () => {
    expect(source).toContain('queueResult.group[0]');
  });

  it('processStream records the served model', () => {
    expect(source).toMatch(/currentModel = readServedModel\(chunk, currentModel\)/);
    expect(source).toMatch(/triedModels\.push\(currentModel\)/);
  });

  it('MALFORMED fallback calls send one model id', () => {
    expect(source).toMatch(/callOpenRouter\(\[fallbackModel\]/);
  });

  it('a MALFORMED error names the served model, and the retry skips it', () => {
    expect(source).toContain('servedModelFromChunk(chunk) ?? model');
    expect(source).toMatch(/triedModels\.push\(error\.model\)/);
  });
});

describe('ai-execute-tool get_ai_insights request shape', () => {
  const source = readSource('ai-execute-tool');

  it('contains no retired model id', () => {
    expectNoRetiredIds(source);
  });

  it('uses the shared queue', () => {
    expect(source).toContain('../_shared/openrouter-queue.ts');
    expect(source).toContain('runModelQueue(');
    expect(source).toContain('fetchOpenRouter(');
    expect(source).toContain('...fallbackModelFields(');
    expect(source).not.toMatch(/^\s*model: model\.id,\s*$/m);
  });

  it('reads model_used from the served model', () => {
    expect(source).toContain('readFirstToolCall(data,');
    expect(source).not.toMatch(/model_used: model\.name/);
  });
});

// Every edge function file, not only the files that this change touches.
const FUNCTIONS_DIR = resolve(__dirname, '../../supabase/functions');
// The file that defines the retired list.
const RETIRED_LIST_FILE = '_shared/openrouter-models.ts';
// TODO: move process-expense-invoice off google/gemini-2.5-flash, then delete this entry.
const RETIRED_ID_ALLOWLIST: Record<string, string[]> = {
  'process-expense-invoice/index.ts': ['google/gemini-2.5-flash'],
};

function listSourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return listSourceFiles(path);
    return /\.(ts|js)$/.test(entry.name) ? [path] : [];
  });
}

function quotedIds(source: string, id: string): boolean {
  return ['"', "'", '`'].some((quote) => source.includes(`${quote}${id}${quote}`));
}

describe('retired model ids in all edge functions', () => {
  const files = listSourceFiles(FUNCTIONS_DIR).map((path) => ({
    name: relative(FUNCTIONS_DIR, path),
    source: readFileSync(path, 'utf8'),
  }));

  it('finds the edge function files', () => {
    expect(files.length).toBeGreaterThan(50);
  });

  it('no file sends a retired id, except the allowlist', () => {
    const hits = files
      .filter((file) => file.name !== RETIRED_LIST_FILE)
      .flatMap((file) =>
        RETIRED_OPENROUTER_MODEL_IDS
          .filter((id) => quotedIds(file.source, id))
          .filter((id) => !(RETIRED_ID_ALLOWLIST[file.name] ?? []).includes(id))
          .map((id) => `${file.name}: ${id}`),
      );
    expect(hits).toEqual([]);
  });

  it('each allowlist entry is still necessary', () => {
    for (const [name, ids] of Object.entries(RETIRED_ID_ALLOWLIST)) {
      const file = files.find((f) => f.name === name);
      expect(file, name).toBeDefined();
      for (const id of ids) {
        expect(quotedIds(file!.source, id), `${name} no longer has ${id}. Delete the allowlist entry.`).toBe(true);
      }
    }
  });
});
