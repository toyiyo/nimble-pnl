import { describe, expect, it } from 'vitest';
import {
  buildRequestBody,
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
