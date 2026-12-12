import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const { mockGetSession } = vi.hoisted(() => ({ mockGetSession: vi.fn() }));

vi.mock('@/integrations/supabase/client', () => ({
  supabase: { auth: { getSession: mockGetSession } },
}));

import { ProductEnhancementService } from '@/services/productEnhancementService';
import type { Product } from '@/hooks/useProducts';

const PRODUCT: Product = {
  id: 'p1',
  restaurant_id: 'rest-1',
  sku: 'SKU-1',
  name: 'Smoked Ham',
  brand: 'Acme',
  category: 'Meat',
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

const fetchMock = vi.fn<(input: string, init?: RequestInit) => Promise<Response>>();

/** Read the JSON body that the code sent with a fetch call. */
function sentBody(callIndex: number): Record<string, unknown> {
  const init = fetchMock.mock.calls[callIndex][1];
  return JSON.parse(String(init?.body)) as Record<string, unknown>;
}

describe('ProductEnhancementService.enhanceProduct', () => {
  beforeEach(() => {
    ProductEnhancementService.clearCache();
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
    mockGetSession.mockResolvedValue({ data: { session: { access_token: 'user-token' } } });
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('maps the web search results and sends their text to the AI step', async () => {
    const enhanced = { description: 'Hickory smoked ham', brand: 'Acme' };
    fetchMock
      .mockResolvedValueOnce(
        jsonResponse({
          results: [
            { title: 'Acme Ham', content: 'Smoked over hickory', url: 'https://a.example' },
            { snippet: 'Ready to slice', link: 'https://b.example' },
          ],
        }),
      )
      .mockResolvedValueOnce(jsonResponse({ enhancedData: enhanced }));

    const result = await ProductEnhancementService.enhanceProduct(PRODUCT);

    expect(result).toEqual(enhanced);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0][0]).toContain('/functions/v1/web-search');
    expect(sentBody(0)).toEqual({
      query: '"Acme" "Smoked Ham" meat product information ingredients nutrition',
      numResults: 5,
    });
    expect(fetchMock.mock.calls[1][0]).toContain('/functions/v1/enhance-product-ai');
    // The snippet falls back to `content`, and a missing title becomes ''.
    expect(sentBody(1)).toMatchObject({
      searchText: 'Acme Ham Smoked over hickory  Ready to slice',
      productName: 'Smoked Ham',
    });
  });

  it('returns null and skips the AI step when the search has no result list', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ results: null }));

    const result = await ProductEnhancementService.enhanceProduct(PRODUCT);

    expect(result).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('returns null and skips the AI step when the search returns an empty result list', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ results: [] }));

    const result = await ProductEnhancementService.enhanceProduct(PRODUCT);

    expect(result).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('sends no "undefined" text to the AI step when a result has no title, snippet or content', async () => {
    const enhanced = { brand: 'Acme' };
    fetchMock
      .mockResolvedValueOnce(
        jsonResponse({
          results: [{ title: 'Acme Ham', snippet: 'Sliced' }, { url: 'https://c.example' }],
        }),
      )
      .mockResolvedValueOnce(jsonResponse({ enhancedData: enhanced }));

    const result = await ProductEnhancementService.enhanceProduct(PRODUCT);

    expect(result).toEqual(enhanced);
    const { searchText } = sentBody(1);
    // The result with no text gives one space (empty title, space, empty snippet). The join adds one more space.
    expect(searchText).toBe('Acme Ham Sliced  ');
    expect(searchText).not.toContain('undefined');
  });
});
