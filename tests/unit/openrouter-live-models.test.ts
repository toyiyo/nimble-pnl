// Live check for retired OpenRouter model ids (design 5.5).
// This file calls the public OpenRouter API. It needs no key.
// It runs only when OPENROUTER_LIVE_CHECK=1, so `npm run test` stays offline.
// Run it with: npm run check:openrouter-models
import { describe, it, expect, beforeAll } from 'vitest';
import {
  DOCUMENT_OCR_MODEL_IDS,
  BANK_STATEMENT_MODEL_IDS,
  RETIRED_OPENROUTER_MODEL_IDS,
} from '../../supabase/functions/_shared/openrouter-models';
import { MODELS as ROUTER_MODELS } from '../../supabase/functions/_shared/model-router';
import { PREFERENCE_MODELS } from '../../supabase/functions/_shared/schedule-preference-llm';

const LIVE = process.env.OPENROUTER_LIVE_CHECK === '1';
const API = 'https://openrouter.ai/api/v1';
const TIMEOUT_MS = 20_000;

interface ListedModel {
  id: string;
  supported_parameters?: string[];
  architecture?: { input_modalities?: string[] };
}

async function getJson(path: string): Promise<unknown> {
  const res = await fetch(`${API}${path}`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!res.ok) throw new Error(`GET ${path} returned HTTP ${res.status}`);
  return res.json();
}

// The number of provider endpoints that serve the model. A retired id has 0.
async function endpointCount(id: string): Promise<number> {
  const body = (await getJson(`/models/${id}/endpoints`)) as {
    data?: { endpoints?: unknown[] } | null;
  };
  return body.data?.endpoints?.length ?? 0;
}

// For the retired-id control only. OpenRouter can delete a slug fully and return 404.
// A deleted slug has no live endpoint, so count 404 as 0 and do not fail the job.
async function retiredEndpointCount(id: string): Promise<number> {
  const res = await fetch(`${API}/models/${id}/endpoints`, {
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (res.status === 404) return 0;
  if (!res.ok) throw new Error(`GET /models/${id}/endpoints returned HTTP ${res.status}`);
  const body = (await res.json()) as { data?: { endpoints?: unknown[] } | null };
  return body.data?.endpoints?.length ?? 0;
}

const routerIds = ROUTER_MODELS.map((m) => m.id);
const preferenceIds = PREFERENCE_MODELS.map((m) => m.id);
const allIds = [
  ...new Set([
    ...DOCUMENT_OCR_MODEL_IDS,
    ...BANK_STATEMENT_MODEL_IDS,
    ...routerIds,
    ...preferenceIds,
  ]),
];

describe.skipIf(!LIVE)('OpenRouter live model check', () => {
  let listed: Map<string, ListedModel>;

  beforeAll(async () => {
    const body = (await getJson('/models')) as { data: ListedModel[] };
    listed = new Map(body.data.map((m) => [m.id, m]));
  }, TIMEOUT_MS + 5_000);

  it.each(allIds)('%s has at least one live endpoint', async (id) => {
    expect(await endpointCount(id)).toBeGreaterThan(0);
  }, TIMEOUT_MS + 5_000);

  it.each(routerIds)('router model %s lists tools in supported_parameters', (id) => {
    expect(listed.get(id)?.supported_parameters ?? []).toContain('tools');
  });

  it.each([...DOCUMENT_OCR_MODEL_IDS])('OCR model %s accepts image input', (id) => {
    expect(listed.get(id)?.architecture?.input_modalities ?? []).toContain('image');
  });

  // This control proves that the check can see a retired id.
  it.each([...RETIRED_OPENROUTER_MODEL_IDS])('retired id %s has no live endpoint', async (id) => {
    expect(await retiredEndpointCount(id)).toBe(0);
  }, TIMEOUT_MS + 5_000);
});
