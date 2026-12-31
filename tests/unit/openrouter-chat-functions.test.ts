import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { RETIRED_OPENROUTER_MODEL_IDS } from '../../supabase/functions/_shared/openrouter-models';

// Source checks for ai-execute-tool and the model ids. The functions run in Deno, so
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
// Files that may still send a retired id. Keep this empty. Add an entry only
// with a TODO that names the change that deletes it.
const RETIRED_ID_ALLOWLIST: Record<string, string[]> = {};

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
