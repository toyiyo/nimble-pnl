import { describe, expect, it, vi } from 'vitest';
import {
  ASSET_MODEL_GROUPS,
  BANK_MODEL_GROUPS,
  RECEIPT_MODEL_GROUPS,
  OpenRouterStreamError,
  buildOcrRequestBody,
  callModelGroup,
  ocrFailureLog,
  ocrLogMetadata,
  readOpenRouterStream,
  retryDelayMs,
  runModelGroups,
  type GroupFailureEvent,
} from '../../supabase/functions/_shared/openrouter-ocr';
import type { ModelRequestGroup } from '../../supabase/functions/_shared/openrouter-models';

const GROUP: ModelRequestGroup = {
  models: ['google/gemma-3-27b-it', 'openai/gpt-4.1-nano'],
  maxTokens: 16384,
};

function sseResponse(lines: string[]): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const line of lines) controller.enqueue(encoder.encode(line));
      controller.close();
    },
  });
  return new Response(stream, { status: 200 });
}

function chunk(payload: Record<string, unknown>): string {
  return `data: ${JSON.stringify(payload)}\n\n`;
}

const noSleep = () => Promise.resolve();

describe('production model groups', () => {
  it('receipt groups keep each cap apart', () => {
    expect(RECEIPT_MODEL_GROUPS).toEqual([
      { models: ['google/gemini-3.5-flash-lite'], maxTokens: 32000 },
      { models: ['meta-llama/llama-4-maverick'], maxTokens: 8192 },
      { models: ['google/gemma-3-27b-it', 'openai/gpt-4.1-nano'], maxTokens: 16384 },
    ]);
  });

  it('asset groups clamp to the 16000 request', () => {
    expect(ASSET_MODEL_GROUPS).toEqual([
      { models: ['google/gemini-3.5-flash-lite'], maxTokens: 16000 },
      { models: ['meta-llama/llama-4-maverick'], maxTokens: 8192 },
      { models: ['google/gemma-3-27b-it', 'openai/gpt-4.1-nano'], maxTokens: 16000 },
    ]);
  });

  it('bank groups use the bank caps', () => {
    expect(BANK_MODEL_GROUPS).toEqual([
      { models: ['google/gemini-3.5-flash-lite'], maxTokens: 8000 },
      { models: ['meta-llama/llama-4-maverick', 'google/gemma-3-27b-it'], maxTokens: 4096 },
    ]);
  });

  it('no group has more than 3 ids', () => {
    for (const group of [...RECEIPT_MODEL_GROUPS, ...ASSET_MODEL_GROUPS, ...BANK_MODEL_GROUPS]) {
      expect(group.models.length).toBeGreaterThan(0);
      expect(group.models.length).toBeLessThanOrEqual(3);
    }
  });
});

describe('buildOcrRequestBody', () => {
  it('sends models, never model, with the group cap', () => {
    const body = buildOcrRequestBody({ group: GROUP, systemPrompt: 'sys', userText: 'read this' });
    expect(body.models).toEqual(GROUP.models);
    expect(body).not.toHaveProperty('model');
    expect(body.max_tokens).toBe(16384);
    expect(body.stream).toBe(true);
    expect(body.temperature).toBe(0.1);
  });

  it('sends plain text with no plugin when there is no attachment', () => {
    const body = buildOcrRequestBody({ group: GROUP, systemPrompt: 'sys', userText: 'csv rows' });
    expect(body.messages).toEqual([
      { role: 'system', content: 'sys' },
      { role: 'user', content: 'csv rows' },
    ]);
    expect(body).not.toHaveProperty('plugins');
  });

  it('adds the file part and the mistral-ocr plugin for a PDF', () => {
    const body = buildOcrRequestBody({
      group: GROUP,
      systemPrompt: 'sys',
      userText: 'prompt',
      attachment: { kind: 'pdf', data: 'data:application/pdf;base64,AAA', filename: 'receipt.pdf' },
    });
    const messages = body.messages as Array<{ content: unknown }>;
    expect(messages[1].content).toEqual([
      { type: 'text', text: 'prompt' },
      { type: 'file', file: { file_data: 'data:application/pdf;base64,AAA', filename: 'receipt.pdf' } },
    ]);
    expect(body.plugins).toEqual([{ id: 'file-parser', pdf: { engine: 'mistral-ocr' } }]);
  });

  it('adds an image_url part and no plugin for an image', () => {
    const body = buildOcrRequestBody({
      group: GROUP,
      systemPrompt: 'sys',
      userText: 'prompt',
      attachment: { kind: 'image', url: 'https://example.test/r.jpg' },
    });
    const messages = body.messages as Array<{ content: unknown }>;
    expect(messages[1].content).toEqual([
      { type: 'text', text: 'prompt' },
      { type: 'image_url', image_url: { url: 'https://example.test/r.jpg' } },
    ]);
    expect(body).not.toHaveProperty('plugins');
  });
});

describe('readOpenRouterStream', () => {
  it('joins the content and reads the served model', async () => {
    const result = await readOpenRouterStream(
      sseResponse([
        chunk({ model: 'openai/gpt-4.1-nano', choices: [{ delta: { content: '{"a":' } }] }),
        chunk({ model: 'openai/gpt-4.1-nano', choices: [{ delta: { content: '1}' } }] }),
        'data: [DONE]\n\n',
      ]),
    );
    expect(result).toEqual({ content: '{"a":1}', servedModel: 'openai/gpt-4.1-nano', truncated: false });
  });

  it('reads the served model from a later chunk when the first chunk has none', async () => {
    const result = await readOpenRouterStream(
      sseResponse([
        ': OPENROUTER PROCESSING\n\n',
        chunk({ choices: [{ delta: { role: 'assistant' } }] }),
        chunk({ model: '', choices: [{ delta: { content: 'a' } }] }),
        chunk({ model: 'google/gemma-3-27b-it', choices: [{ delta: { content: 'b' } }] }),
        'data: [DONE]\n\n',
      ]),
    );
    expect(result.servedModel).toBe('google/gemma-3-27b-it');
    expect(result.content).toBe('ab');
  });

  it('returns a null served model when no chunk names one', async () => {
    const result = await readOpenRouterStream(
      sseResponse([chunk({ choices: [{ delta: { content: 'x' } }] }), 'data: [DONE]\n\n']),
    );
    expect(result.servedModel).toBeNull();
  });

  it('joins an SSE line that spans two network chunks', async () => {
    const line = chunk({ model: 'm/x', choices: [{ delta: { content: 'split' } }] });
    const result = await readOpenRouterStream(sseResponse([line.slice(0, 20), line.slice(20), 'data: [DONE]\n\n']));
    expect(result.content).toBe('split');
  });

  it('skips a line that is not JSON', async () => {
    const result = await readOpenRouterStream(
      sseResponse(['data: {not json\n\n', chunk({ choices: [{ delta: { content: 'ok' } }] }), 'data: [DONE]\n\n']),
    );
    expect(result.content).toBe('ok');
  });

  it('throws a stream error with the served model', async () => {
    const reading = readOpenRouterStream(
      sseResponse([
        chunk({ model: 'meta-llama/llama-4-maverick', choices: [{ delta: { content: 'a' } }] }),
        chunk({ error: { message: 'upstream died' } }),
      ]),
    );
    await expect(reading).rejects.toBeInstanceOf(OpenRouterStreamError);
    await expect(
      readOpenRouterStream(
        sseResponse([
          chunk({ model: 'meta-llama/llama-4-maverick', choices: [{ delta: { content: 'a' } }] }),
          chunk({ error: { message: 'upstream died' } }),
        ]),
      ),
    ).rejects.toMatchObject({ message: 'Stream error: upstream died', servedModel: 'meta-llama/llama-4-maverick' });
  });

  it('throws on finish_reason error', async () => {
    await expect(
      readOpenRouterStream(sseResponse([chunk({ choices: [{ delta: {}, finish_reason: 'error' }] })])),
    ).rejects.toMatchObject({ message: 'Stream terminated with error', servedModel: null });
  });

  it('stops at maxContentLength and marks the result truncated', async () => {
    const result = await readOpenRouterStream(
      sseResponse([
        chunk({ choices: [{ delta: { content: '12345' } }] }),
        chunk({ choices: [{ delta: { content: '67890' } }] }),
        'data: [DONE]\n\n',
      ]),
      { maxContentLength: 8 },
    );
    expect(result).toMatchObject({ content: '12345', truncated: true });
  });

  it('throws when the body is not readable', async () => {
    await expect(readOpenRouterStream(new Response(null, { status: 200 }))).rejects.toBeInstanceOf(
      OpenRouterStreamError,
    );
  });
});

describe('callModelGroup', () => {
  function run(fetchImpl: typeof fetch, events: GroupFailureEvent[], sleep = vi.fn(noSleep)) {
    return callModelGroup({
      group: GROUP,
      body: { models: GROUP.models },
      headers: { 'Content-Type': 'application/json' },
      fetchImpl,
      sleep,
      onFailure: (event) => events.push(event),
    });
  }

  it('retries a 429 once, then returns the 200 response with attempt 2', async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('slow down', { status: 429 }))
      .mockResolvedValueOnce(new Response('ok', { status: 200 }));
    const events: GroupFailureEvent[] = [];
    const sleep = vi.fn(noSleep);

    const result = await run(fetchImpl, events, sleep);

    expect(result?.attempt).toBe(2);
    expect(result?.group).toBe(GROUP);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledWith(2000);
    expect(events).toEqual([
      { kind: 'rate_limit', group: GROUP, attempt: 1, status: 429, error: 'Rate limited' },
    ]);
  });

  it('retries a network error once', async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new TypeError('connection reset'))
      .mockResolvedValueOnce(new Response('ok', { status: 200 }));
    const events: GroupFailureEvent[] = [];

    const result = await run(fetchImpl, events);

    expect(result?.attempt).toBe(2);
    expect(events).toEqual([
      { kind: 'transport_error', group: GROUP, attempt: 1, error: 'connection reset' },
    ]);
  });

  it('stops at once on a 500 and reports the body', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(new Response('boom', { status: 500 }));
    const events: GroupFailureEvent[] = [];

    const result = await run(fetchImpl, events);

    expect(result).toBeNull();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(events).toEqual([{ kind: 'http_error', group: GROUP, attempt: 1, status: 500, error: 'boom' }]);
  });

  it('reports a second 429 as an http_error and returns null', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(new Response('slow', { status: 429 }));
    const events: GroupFailureEvent[] = [];

    const result = await run(fetchImpl, events);

    expect(result).toBeNull();
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(events.map((e) => e.kind)).toEqual(['rate_limit', 'http_error']);
  });

  it('returns null after two network errors', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockRejectedValue(new Error('offline'));
    const events: GroupFailureEvent[] = [];

    expect(await run(fetchImpl, events)).toBeNull();
    expect(events.map((e) => [e.kind, e.attempt])).toEqual([
      ['transport_error', 1],
      ['transport_error', 2],
    ]);
  });

  it('sends one POST with the JSON body and the headers', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(new Response('ok', { status: 200 }));
    await run(fetchImpl, []);
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe('https://openrouter.ai/api/v1/chat/completions');
    expect(init).toMatchObject({
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ models: GROUP.models }),
    });
  });

  it('doubles the delay for each attempt', () => {
    expect(retryDelayMs(1)).toBe(2000);
    expect(retryDelayMs(2)).toBe(4000);
  });
});

describe('runModelGroups', () => {
  const groups: ModelRequestGroup[] = [
    { models: ['a'], maxTokens: 1 },
    { models: ['b', 'c'], maxTokens: 2 },
  ];

  it('returns the first group that connects', async () => {
    const response = new Response('ok');
    const callGroup = vi
      .fn()
      .mockResolvedValueOnce(null)
      .mockImplementationOnce(async (group: ModelRequestGroup) => ({ group, response, attempt: 1 }));

    const result = await runModelGroups(groups, callGroup);

    expect(result?.group).toBe(groups[1]);
    expect(callGroup).toHaveBeenCalledTimes(2);
  });

  it('returns null when every group fails', async () => {
    const callGroup = vi.fn().mockResolvedValue(null);
    expect(await runModelGroups(groups, callGroup)).toBeNull();
    expect(callGroup).toHaveBeenCalledTimes(2);
  });
});

describe('OCR log metadata', () => {
  const group = { models: ['m/a', 'm/b'], maxTokens: 4096 };

  it('uses the served id and the real attempt', () => {
    const metadata = ocrLogMetadata({ group, attempt: 2 }, 'm/b', { edgeFunction: 'process-receipt', restaurantId: 'r1' });
    expect(metadata).toEqual({
      model: 'm/b',
      provider: 'openrouter',
      restaurant_id: 'r1',
      edge_function: 'process-receipt',
      temperature: 0.1,
      max_tokens: 4096,
      stream: true,
      attempt: 2,
      success: false,
    });
  });

  it('uses the group primary when the served id is not known', () => {
    expect(ocrLogMetadata({ group, attempt: 1 }, null, { edgeFunction: 'x' }).model).toBe('m/a');
  });

  it('names a rate-limit span and an error span', () => {
    const context = { edgeFunction: 'process-asset-document' };
    const rateLimit = ocrFailureLog({ kind: 'rate_limit', group, attempt: 1, status: 429, error: 'Rate limited' }, context);
    expect(rateLimit.spanName).toBe('process-asset-document:rate_limit');
    expect(rateLimit.metadata).toMatchObject({ model: 'm/a', attempt: 1, status_code: 429, error: 'Rate limited' });

    expect(ocrFailureLog({ kind: 'http_error', group, attempt: 2, status: 500, error: 'boom' }, context).spanName).toBe(
      'process-asset-document:error',
    );
    expect(ocrFailureLog({ kind: 'transport_error', group, attempt: 1, error: 'dns' }, context).spanName).toBe(
      'process-asset-document:error',
    );
  });
});
