// Live check for retired OpenRouter model ids (design 5.5).
// This file calls the public OpenRouter API. It needs no key.
// It runs only when OPENROUTER_LIVE_CHECK=1, so `npm run test` stays offline.
// Run it with: npm run check:openrouter-models
import { describe, it, expect, beforeAll } from 'vitest';
import {
  DOCUMENT_OCR_MODEL_IDS,
  BANK_STATEMENT_MODEL_IDS,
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

interface EndpointsResponse {
  data?: { endpoints?: unknown[] } | null;
}

const RETRY_DELAY_MS = 2_000;

// One GET with one retry. A network error or an HTTP 5xx gets a second request,
// so one short OpenRouter outage does not fail the weekly check.
// A 4xx does not get a retry: a retired slug can return 404.
async function getJson(path: string): Promise<unknown> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const res = await fetch(`${API}${path}`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (res.ok) return res.json();
      lastError = new Error(`GET ${path} returned HTTP ${res.status}`);
      if (res.status < 500) throw lastError;
    } catch (error) {
      if (error === lastError) throw error;
      lastError = error;
    }
    if (attempt === 1) await new Promise((r) => setTimeout(r, RETRY_DELAY_MS));
  }
  throw lastError;
}

// The number of provider endpoints that serve the model. A retired id has 0.
async function endpointCount(id: string): Promise<number> {
  const body = (await getJson(`/models/${id}/endpoints`)) as EndpointsResponse;
  return body.data?.endpoints?.length ?? 0;
}

const routerIds = ROUTER_MODELS.map((m) => m.id);
// The bank statement function also sends images, so check both lists.
const imageIds = [...new Set([...DOCUMENT_OCR_MODEL_IDS, ...BANK_STATEMENT_MODEL_IDS])];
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
  }, 2 * TIMEOUT_MS + RETRY_DELAY_MS + 5_000);

  it.each(allIds)('%s has at least one live endpoint', async (id) => {
    expect(await endpointCount(id)).toBeGreaterThan(0);
  }, 2 * TIMEOUT_MS + RETRY_DELAY_MS + 5_000);

  it.each(routerIds)('router model %s lists tools in supported_parameters', (id) => {
    expect(listed.get(id)?.supported_parameters ?? []).toContain('tools');
  });

  it.each(imageIds)('OCR model %s accepts image input', (id) => {
    expect(listed.get(id)?.architecture?.input_modalities ?? []).toContain('image');
  });

  // No retired-id control here. A 404 and an empty endpoint list both look like
  // "retired", so the control could not fail. tests/unit/openrouter-chat-functions.test.ts
  // checks offline that no edge function sends a retired id.
});
