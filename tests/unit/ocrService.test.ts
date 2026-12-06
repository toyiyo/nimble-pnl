import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const { mockCreateWorker, worker } = vi.hoisted(() => ({
  mockCreateWorker: vi.fn(),
  worker: {
    setParameters: vi.fn(),
    recognize: vi.fn(),
    terminate: vi.fn(),
  },
}));

vi.mock('tesseract.js', () => ({ createWorker: mockCreateWorker }));

type InvokeResult = { data: { text?: string; confidence?: number } | null; error: { message: string } | null };

const { mockInvoke } = vi.hoisted(() => ({
  mockInvoke: vi.fn<(name: string, options: { body: { imageData: string } }) => Promise<InvokeResult>>(),
}));

// The enhanced OCR step imports the client with a dynamic import. This mock also applies to that import.
vi.mock('@/integrations/supabase/client', () => ({
  supabase: { functions: { invoke: mockInvoke } },
}));

import { ocrService } from '@/services/ocrService';

/** jsdom never loads images. This stand-in fires onload as soon as `src` is set. */
class FakeImage {
  width = 2;
  height = 2;
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  set src(_value: string) {
    queueMicrotask(() => this.onload?.());
  }
}

/** A white canvas: the preprocessing keeps every pixel white. */
function makeContext() {
  return {
    filter: 'none',
    drawImage: vi.fn(),
    getImageData: vi.fn((_x: number, _y: number, w: number, h: number) => ({
      data: new Uint8ClampedArray(w * h * 4).fill(255),
      width: w,
      height: h,
    })),
    putImageData: vi.fn(),
  };
}

const PROCESSED = new Blob(['processed'], { type: 'image/png' });
const INPUT = new Blob(['raw'], { type: 'image/jpeg' });

const BBOX_ACME = { x0: 1, y0: 2, x1: 30, y1: 12 };
const BBOX_KETCHUP = { x0: 34, y0: 2, x1: 90, y1: 12 };

describe('ocrService.extractText', () => {
  let ctx: ReturnType<typeof makeContext>;

  beforeEach(() => {
    mockCreateWorker.mockReset().mockResolvedValue(worker);
    worker.setParameters.mockReset().mockResolvedValue(undefined);
    worker.recognize.mockReset();
    worker.terminate.mockReset().mockResolvedValue(undefined);

    ctx = makeContext();
    vi.stubGlobal('Image', FakeImage);
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock');
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
      ctx as unknown as CanvasRenderingContext2D,
    );
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((callback: BlobCallback) => {
      callback(PROCESSED);
    });
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(async () => {
    await ocrService.terminate();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('maps each recognized word to text, confidence and bbox (the result shape before tesseract.js 6)', async () => {
    // tesseract.js 6 returns no `words` in `data`, so production always gets `[]`.
    // This case keeps the map for a result that has `words`.
    worker.recognize.mockResolvedValue({
      data: {
        text: 'ACME KETCHUP',
        confidence: 91,
        words: [
          { text: 'ACME', confidence: 95, bbox: BBOX_ACME, baseline: { x0: 0 }, symbols: [] },
          { text: 'KETCHUP', confidence: 88, bbox: BBOX_KETCHUP, baseline: { x0: 0 }, symbols: [] },
        ],
      },
    });

    const result = await ocrService.extractText(INPUT);

    expect(result).toEqual({
      text: 'ACME KETCHUP',
      confidence: 0.91,
      words: [
        { text: 'ACME', confidence: 95, bbox: BBOX_ACME },
        { text: 'KETCHUP', confidence: 88, bbox: BBOX_KETCHUP },
      ],
    });
    // The worker gets the preprocessed PNG, not the raw input.
    expect(worker.recognize).toHaveBeenCalledWith(PROCESSED);
    // The maximum scale is 3, so the 2x2 image becomes 6x6.
    expect(ctx.drawImage).toHaveBeenCalledWith(expect.any(FakeImage), 0, 0, 6, 6);
  });

  it('returns an empty word list when Tesseract returns no words', async () => {
    // This is the shape that tesseract.js 6 returns.
    worker.recognize.mockResolvedValue({ data: { text: 'ACME', confidence: 80 } });

    const result = await ocrService.extractText(INPUT);

    expect(result).toEqual({ text: 'ACME', confidence: 0.8, words: [] });
  });

  it('creates the worker once and creates a new one after terminate', async () => {
    worker.recognize.mockResolvedValue({ data: { text: 'ACME', confidence: 80, words: [] } });

    await ocrService.extractText(INPUT);
    await ocrService.extractText(INPUT);

    expect(mockCreateWorker).toHaveBeenCalledTimes(1);
    expect(mockCreateWorker).toHaveBeenCalledWith('eng', 1, expect.objectContaining({ logger: expect.any(Function) }));
    expect(worker.setParameters).toHaveBeenCalledWith(expect.objectContaining({ tessedit_pageseg_mode: '11' }));

    await ocrService.terminate();
    expect(worker.terminate).toHaveBeenCalledTimes(1);

    await ocrService.extractText(INPUT);
    expect(mockCreateWorker).toHaveBeenCalledTimes(2);
  });

  // The code tries the enhanced OCR step when the confidence is below 0.6 or the text is blank.
  describe('enhanced OCR fallback', () => {
    const DATA_URL = 'data:image/png;base64,AAAA';

    beforeEach(() => {
      mockInvoke.mockReset();
      vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue(DATA_URL);
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      vi.spyOn(console, 'error').mockImplementation(() => {});
    });

    it('returns the enhanced result when Tesseract gives blank text with high confidence', async () => {
      worker.recognize.mockResolvedValue({ data: { text: '   ', confidence: 95 } });
      mockInvoke.mockResolvedValue({ data: { text: 'ACME KETCHUP', confidence: 0.9 }, error: null });

      const result = await ocrService.extractText(INPUT);

      expect(result).toEqual({ text: 'ACME KETCHUP', confidence: 0.9, words: [] });
      expect(mockInvoke).toHaveBeenCalledWith('grok-ocr', { body: { imageData: DATA_URL } });
    });

    it('returns the enhanced result when Tesseract gives text with zero confidence', async () => {
      worker.recognize.mockResolvedValue({ data: { text: 'ACM3 KETCHUP', confidence: 0 } });
      // The enhanced result has no confidence, so the code uses 0.8.
      mockInvoke.mockResolvedValue({ data: { text: 'ACME KETCHUP' }, error: null });

      const result = await ocrService.extractText(INPUT);

      expect(result).toEqual({ text: 'ACME KETCHUP', confidence: 0.8, words: [] });
      expect(mockInvoke).toHaveBeenCalledWith('grok-ocr', { body: { imageData: DATA_URL } });
    });

    it('returns the Tesseract result when the enhanced OCR step fails', async () => {
      worker.recognize.mockResolvedValue({ data: { text: 'ACM3', confidence: 0 } });
      mockInvoke.mockResolvedValue({ data: null, error: { message: 'boom' } });

      const result = await ocrService.extractText(INPUT);

      expect(result).toEqual({ text: 'ACM3', confidence: 0, words: [] });
      expect(mockInvoke).toHaveBeenCalledWith('grok-ocr', { body: { imageData: DATA_URL } });
      expect(console.warn).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ message: 'boom' }));
    });

    it('returns the Tesseract result when the enhanced result has blank text', async () => {
      worker.recognize.mockResolvedValue({ data: { text: 'ACM3', confidence: 40 } });
      mockInvoke.mockResolvedValue({ data: { text: '  ', confidence: 0.9 }, error: null });

      const result = await ocrService.extractText(INPUT);

      expect(result).toEqual({ text: 'ACM3', confidence: 0.4, words: [] });
      expect(mockInvoke).toHaveBeenCalledWith('grok-ocr', { body: { imageData: DATA_URL } });
    });
  });
});
