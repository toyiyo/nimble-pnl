import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

import { productLookupService } from '@/services/productLookupService';
import type { OCRResult } from '@/services/ocrService';
import type { Product } from '@/hooks/useProducts';

type CatalogLookup = Parameters<typeof productLookupService.lookupProduct>[1];
type OcrServiceArg = Parameters<typeof productLookupService.identifyFromImage>[1];

function jsonResponse(body: unknown, status = 200, statusText = 'OK'): Response {
  return new Response(JSON.stringify(body), {
    status,
    statusText,
    headers: { 'Content-Type': 'application/json' },
  });
}

/** A fake OCR service that returns one fixed result. */
function makeOcr(result: OCRResult) {
  const extractText = vi.fn<(blob: Blob) => Promise<OCRResult>>().mockResolvedValue(result);
  const service: OcrServiceArg = { extractText };
  return { extractText, service };
}

const fetchMock = vi.fn<(input: string, init?: RequestInit) => Promise<Response>>();
const IMAGE = new Blob(['img'], { type: 'image/png' });
/** A UPCItemDB answer with HTTP 200 and no product. */
const UPC_NO_ITEMS = { code: 'OK', total: 0, items: [] as unknown[] };

beforeEach(() => {
  // The singleton also keeps an in-memory cache, so each test uses its own GTIN.
  // An in-memory hit also needs the localStorage entry, so this clear stops a hit from an earlier test.
  localStorage.clear();
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('productLookupService.lookupProduct', () => {
  it('fetches UPCItemDB as JSON and returns the parsed product', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        code: 'OK',
        total: 1,
        items: [
          { title: 'Heinz Ketchup', brand: 'Heinz', size: '32 oz', category: 'Condiments', images: ['https://img.example/k.png'] },
        ],
      }),
    );

    const result = await productLookupService.lookupProduct('0001112223');

    expect(result).toEqual({
      gtin: '0001112223',
      gtin14: '0001112223',
      product_name: 'Heinz Ketchup',
      brand: 'Heinz',
      package_size: '32 oz',
      package_size_value: 32,
      package_size_unit: 'oz',
      category: 'Condiments',
      image_url: 'https://img.example/k.png',
      source: 'upcitemdb',
      confidence_score: 0.95,
      resolution: 'external',
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.upcitemdb.com/prod/trial/lookup?upc=0001112223');
    expect(init?.headers).toEqual({ Accept: 'application/json', 'User-Agent': 'InventoryApp/1.0' });
    expect(init?.signal).toBeDefined();
  });

  it('falls back to Open Food Facts when UPCItemDB answers with an HTTP error', async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({}, 503, 'Service Unavailable'))
      .mockResolvedValueOnce(
        jsonResponse({
          status: 1,
          product: {
            product_name: 'Tomato Ketchup',
            brands: 'Heinz, Kraft',
            quantity: '500 g',
            categories: 'Sauces, Condiments',
            image_front_url: 'https://off.example/k.png',
          },
        }),
      );

    const result = await productLookupService.lookupProduct('0004445556');

    expect(result).toMatchObject({
      gtin: '0004445556',
      product_name: 'Tomato Ketchup',
      brand: 'Heinz',
      package_size_value: 500,
      package_size_unit: 'g',
      category: 'Sauces',
      source: 'openfoodfacts',
      resolution: 'external',
    });
    expect(fetchMock.mock.calls[1][0]).toBe('https://world.openfoodfacts.org/api/v2/product/0004445556.json');
    expect(console.error).toHaveBeenCalledWith(
      '❌ UPCItemDB lookup failed:',
      expect.objectContaining({ message: 'HTTP 503: Service Unavailable' }),
    );
  });

  it('falls back to Open Food Facts when UPCItemDB answers OK with no items', async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse(UPC_NO_ITEMS))
      .mockResolvedValueOnce(
        jsonResponse({
          status: 1,
          product: {
            product_name: 'Peanut Butter',
            brands: 'Acme',
            quantity: '16 oz',
            categories: 'Spreads, Nut butters',
            image_front_url: 'https://off.example/pb.png',
          },
        }),
      );

    const result = await productLookupService.lookupProduct('0002223334');

    expect(result).toEqual({
      gtin: '0002223334',
      gtin14: '0002223334',
      product_name: 'Peanut Butter',
      brand: 'Acme',
      package_size: '16 oz',
      package_size_value: 16,
      package_size_unit: 'oz',
      category: 'Spreads',
      image_url: 'https://off.example/pb.png',
      source: 'openfoodfacts',
      confidence_score: 0.85,
      resolution: 'external',
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1][0]).toBe('https://world.openfoodfacts.org/api/v2/product/0002223334.json');
    // An empty answer is not a failure, so the code logs no error.
    expect(console.error).not.toHaveBeenCalled();
  });

  it('maps an Open Food Facts product that has no optional fields', async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse(UPC_NO_ITEMS))
      .mockResolvedValueOnce(jsonResponse({ status: 1, product: { product_name: 'Plain Crackers' } }));

    const result = await productLookupService.lookupProduct('0003334445');

    // toStrictEqual also checks the keys: the mapper keeps each optional key with the value undefined.
    expect(result).toStrictEqual({
      gtin: '0003334445',
      gtin14: '0003334445',
      product_name: 'Plain Crackers',
      brand: undefined,
      package_size: undefined,
      package_size_value: undefined,
      package_size_unit: undefined,
      category: undefined,
      image_url: undefined,
      source: 'openfoodfacts',
      confidence_score: 0.85,
      resolution: 'external',
    });
  });

  it('returns the local catalog match and does not call the network', async () => {
    const lookup = vi.fn<NonNullable<CatalogLookup>>().mockResolvedValue({ name: 'House Ketchup', brand: 'House' } as Product);

    const result = await productLookupService.lookupProduct('0007778889', lookup);

    expect(lookup).toHaveBeenCalledWith('0007778889');
    expect(result).toMatchObject({
      gtin: '0007778889',
      product_name: 'House Ketchup',
      brand: 'House',
      source: 'local',
      resolution: 'catalog',
      confidence_score: 1,
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('productLookupService.identifyFromImage', () => {
  it('parses the brand, name, size and count from the OCR text', async () => {
    const ocr = makeOcr({
      text: 'ACME\nOrganic Tomato Sauce\n24 oz\n12 ct',
      confidence: 0.82,
      words: [],
    });

    const result = await productLookupService.identifyFromImage(IMAGE, ocr.service);

    expect(ocr.extractText).toHaveBeenCalledWith(IMAGE);
    expect(result).toEqual({
      gtin: '',
      gtin14: '',
      product_name: 'Organic Tomato Sauce',
      brand: 'ACME',
      package_size: '24 oz',
      package_size_value: 24,
      package_size_unit: 'oz',
      package_qty: 12,
      source: 'ocr',
      resolution: 'unknown',
      confidence_score: 0.82,
    });
  });

  it('returns null when the OCR text is blank', async () => {
    const ocr = makeOcr({ text: '   ', confidence: 0.9, words: [] });

    await expect(productLookupService.identifyFromImage(IMAGE, ocr.service)).resolves.toBeNull();
  });

  it('returns null when no OCR service is given', async () => {
    await expect(productLookupService.identifyFromImage(IMAGE)).resolves.toBeNull();
  });
});
