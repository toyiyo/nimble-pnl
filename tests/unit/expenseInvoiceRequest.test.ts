import { describe, expect, it } from 'vitest';
import {
  buildRequestBody,
  modelsAfter,
  OCR_MODELS,
} from '../../supabase/functions/_shared/expenseInvoiceRequest';

const PROMPT = 'Extract the invoice fields.';

describe('OCR_MODELS', () => {
  it('lists the approved models in fallback order', () => {
    expect(OCR_MODELS).toEqual([
      'google/gemini-3.1-flash-lite',
      'anthropic/claude-haiku-5.5',
      'google/gemini-3.5-flash-lite',
    ]);
  });

  it('does not include openai/gpt-6-luna', () => {
    expect(OCR_MODELS).not.toContain('openai/gpt-6-luna');
  });
});

describe('buildRequestBody', () => {
  it('sends the OpenRouter models array and no single model key', () => {
    const body = buildRequestBody('system', PROMPT, false, 'data:image/png;base64,AAA');
    expect(body.models).toEqual([...OCR_MODELS]);
    expect(body).not.toHaveProperty('model');
  });

  it('sends a PDF as a native file part with no plugins key', () => {
    const body = buildRequestBody('system', PROMPT, true, 'data:application/pdf;base64,AAA');
    expect(body).not.toHaveProperty('plugins');
    const userContent = body.messages[1].content;
    expect(Array.isArray(userContent)).toBe(true);
    expect(userContent).toContainEqual({
      type: 'file',
      file: { file_data: 'data:application/pdf;base64,AAA', filename: 'invoice.pdf' },
    });
  });

  it('sends an image as an image_url part with no plugins key', () => {
    const body = buildRequestBody('system', PROMPT, false, 'data:image/png;base64,AAA');
    expect(body).not.toHaveProperty('plugins');
    expect(body.messages[1].content).toContainEqual({
      type: 'image_url',
      image_url: { url: 'data:image/png;base64,AAA' },
    });
  });

  it('puts the system prompt first and the user prompt text in the user message', () => {
    const body = buildRequestBody('system', PROMPT, false, 'data:image/png;base64,AAA');
    expect(body.messages[0]).toEqual({ role: 'system', content: 'system' });
    expect(body.messages[1].role).toBe('user');
    expect(body.messages[1].content).toContainEqual({ type: 'text', text: PROMPT });
  });

  it('keeps a low temperature and a bounded max_tokens', () => {
    const body = buildRequestBody('system', PROMPT, true, 'data:application/pdf;base64,AAA');
    expect(body.temperature).toBe(0.1);
    expect(body.max_tokens).toBe(4000);
  });
});

describe('buildRequestBody with empty strings', () => {
  it('passes an empty system prompt, user prompt and image data through as is', () => {
    const body = buildRequestBody('', '', false, '');
    expect(body.messages[0]).toEqual({ role: 'system', content: '' });
    expect(body.messages[1].content).toEqual([
      { type: 'text', text: '' },
      { type: 'image_url', image_url: { url: '' } },
    ]);
  });

  it('passes empty PDF data through as a file part', () => {
    const body = buildRequestBody('', '', true, '');
    expect(body.messages[1].content).toContainEqual({
      type: 'file',
      file: { file_data: '', filename: 'invoice.pdf' },
    });
  });
});

describe('modelsAfter', () => {
  it('returns the models after the model that answered', () => {
    expect(modelsAfter(OCR_MODELS, OCR_MODELS[0])).toEqual([OCR_MODELS[1], OCR_MODELS[2]]);
    expect(modelsAfter(OCR_MODELS, OCR_MODELS[1])).toEqual([OCR_MODELS[2]]);
  });

  it('returns an empty list when the last model answered', () => {
    expect(modelsAfter(OCR_MODELS, OCR_MODELS[2])).toEqual([]);
  });

  it('drops the first model for an unknown, empty or missing model name', () => {
    const rest = [OCR_MODELS[1], OCR_MODELS[2]];
    expect(modelsAfter(OCR_MODELS, 'other/model')).toEqual(rest);
    expect(modelsAfter(OCR_MODELS, '')).toEqual(rest);
    expect(modelsAfter(OCR_MODELS, undefined)).toEqual(rest);
    expect(modelsAfter(OCR_MODELS, null)).toEqual(rest);
  });

  it('returns an empty list for an empty model list', () => {
    expect(modelsAfter([], 'any')).toEqual([]);
  });
});
