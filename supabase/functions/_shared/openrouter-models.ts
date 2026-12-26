// OpenRouter model ids and helpers for the `models` fallback array.
// Pure TypeScript. No Deno globals, so Vitest can import this file.

// OpenRouter refuses a `models` array with more than 3 items.
export const OPENROUTER_MAX_MODELS_PER_REQUEST = 3;

// Model ids that OpenRouter retired. No list in this codebase may use them.
export const RETIRED_OPENROUTER_MODEL_IDS: readonly string[] = [
  'google/gemini-2.5-flash',
  'google/gemini-flash-1.5',
  'anthropic/claude-3-haiku',
];

// Model id lists. The live check examines every list.
export const DOCUMENT_OCR_MODEL_IDS = [
  'google/gemini-3.5-flash-lite',
  'meta-llama/llama-4-maverick',
  'google/gemma-3-27b-it',
  'openai/gpt-4.1-nano',
] as const;

export const BANK_STATEMENT_MODEL_IDS = [
  'google/gemini-3.5-flash-lite',
  'meta-llama/llama-4-maverick',
  'google/gemma-3-27b-it',
] as const;

export interface ModelRequestGroup {
  models: string[];
  maxTokens: number;
}

// Split an ordered list into request groups. A group has at most 3 ids, and
// all ids in a group have the same clamped max_tokens. Keep order. Delete duplicates.
// OpenRouter skips a model when max_tokens is above its cap, so a group never mixes caps.
export function groupModelsForRequests(
  ids: readonly string[],
  requested: number,
  limits: Record<string, number>,
  defaultMax: number,
): ModelRequestGroup[] {
  const groups: ModelRequestGroup[] = [];
  const seen = new Set<string>();
  for (const id of ids) {
    if (seen.has(id)) continue;
    seen.add(id);
    const maxTokens = Math.min(requested, limits[id] ?? defaultMax);
    const last = groups[groups.length - 1];
    if (
      last &&
      last.maxTokens === maxTokens &&
      last.models.length < OPENROUTER_MAX_MODELS_PER_REQUEST
    ) {
      last.models.push(id);
    } else {
      groups.push({ models: [id], maxTokens });
    }
  }
  return groups;
}

// The ids still to try after a request. servedId = null means every id in
// the group failed (HTTP error). Otherwise start after the served id.
// An unknown served id drops the whole group.
export function nextModelQueue(
  queue: readonly string[],
  groupSize: number,
  servedId: string | null,
): string[] {
  const group = queue.slice(0, groupSize);
  const index = servedId === null ? -1 : group.indexOf(servedId);
  const dropCount = index === -1 ? group.length : index + 1;
  return queue.slice(dropCount);
}

// The request-body fields for a group: { models: [...] }. Never `model`.
export function fallbackModelFields(models: readonly string[]): { models: string[] } {
  if (models.length === 0) {
    throw new Error('fallbackModelFields: the models list is empty');
  }
  if (models.length > OPENROUTER_MAX_MODELS_PER_REQUEST) {
    throw new Error(
      `fallbackModelFields: ${models.length} models, max is ${OPENROUTER_MAX_MODELS_PER_REQUEST}`,
    );
  }
  return { models: [...models] };
}

// The served model id in a parsed OpenRouter body or SSE chunk, or null when
// the payload has no non-empty string `model` field.
export function servedModelFromChunk(payload: unknown): string | null {
  if (typeof payload === 'object' && payload !== null) {
    const model = (payload as { model?: unknown }).model;
    if (typeof model === 'string' && model.length > 0) return model;
  }
  return null;
}

// Read the served model id from a parsed OpenRouter body or SSE chunk.
export function readServedModel(payload: unknown, fallback: string): string {
  return servedModelFromChunk(payload) ?? fallback;
}

// A log label for a request group, for example "[a, b]".
export function formatModelGroup(models: readonly string[]): string {
  return `[${models.join(', ')}]`;
}
