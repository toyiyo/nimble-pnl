import { describe, expect, it, vi } from 'vitest';
import {
  OpenRouterHttpError,
  OpenRouterServedModelError,
  OpenRouterTransportError,
  fetchOpenRouter,
  openRouterHttpError,
  readFirstToolCall,
  runModelQueue,
  type QueueAttempt,
} from '../../supabase/functions/_shared/openrouter-queue';
import { formatModelGroup } from '../../supabase/functions/_shared/openrouter-models';

const MODELS = ['m/a', 'm/b', 'm/c', 'm/d', 'm/e'];
const URL = 'https://openrouter.ai/api/v1/chat/completions';
const noSleep = () => Promise.resolve();

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

function toolCallBody(model: string) {
  return {
    model,
    choices: [{ message: { tool_calls: [{ function: { name: 'provide_insights', arguments: '{"insights":[]}' } }] } }],
  };
}

// The same steps as get_ai_insights: POST the group, check the status, read the tool call.
function insightsRun(fetchImpl: typeof fetch) {
  return async ({ group }: QueueAttempt) => {
    const response = await fetchOpenRouter(URL, { method: 'POST', body: JSON.stringify({ models: group }) }, fetchImpl);
    if (!response.ok) throw await openRouterHttpError(response, formatModelGroup(group));
    return readFirstToolCall(await response.json(), group[0]);
  };
}

function sentGroups(fetchImpl: ReturnType<typeof vi.fn>): string[][] {
  return fetchImpl.mock.calls.map(([, init]) => JSON.parse((init as RequestInit).body as string).models);
}

describe('runModelQueue with the insights steps', () => {
  it('moves to the next group after a 429 and returns the 200 result', async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(json({ error: { message: 'rate limited' } }, 429))
      .mockResolvedValueOnce(json(toolCallBody('m/d')));

    const result = await runModelQueue({ models: MODELS, run: insightsRun(fetchImpl), sleep: noSleep });

    expect(result).toMatchObject({ ok: true, group: ['m/d', 'm/e'], attempt: 2 });
    expect(result.ok && result.value.servedModel).toBe('m/d');
    expect(sentGroups(fetchImpl)).toEqual([
      ['m/a', 'm/b', 'm/c'],
      ['m/d', 'm/e'],
    ]);
  });

  it('fails with the last HTTP error when every group returns 500', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockImplementation(async () => json({ error: { message: 'down' } }, 500));

    const result = await runModelQueue({ models: MODELS, run: insightsRun(fetchImpl), sleep: noSleep });

    expect(result.ok).toBe(false);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(result.sentModels).toEqual(MODELS);
    if (!result.ok) {
      expect(result.lastError).toBeInstanceOf(OpenRouterHttpError);
      expect((result.lastError as OpenRouterHttpError).status).toBe(500);
    }
  });

  it('continues after the served id when the served model sends no tool call', async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(json({ model: 'm/b', choices: [{ message: { content: 'no tools' } }] }))
      .mockResolvedValueOnce(json(toolCallBody('m/c')));

    const result = await runModelQueue({ models: MODELS, run: insightsRun(fetchImpl), sleep: noSleep });

    // m/a failed upstream and m/b answered. The next request starts at m/c.
    expect(sentGroups(fetchImpl)).toEqual([
      ['m/a', 'm/b', 'm/c'],
      ['m/c', 'm/d', 'm/e'],
    ]);
    expect(result.ok && result.value.servedModel).toBe('m/c');
  });

  it('sends the same group again after a network error', async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new TypeError('fetch failed'))
      .mockResolvedValueOnce(json(toolCallBody('m/a')));
    const sleep = vi.fn(noSleep);

    const result = await runModelQueue({ models: MODELS, run: insightsRun(fetchImpl), sleep });

    expect(sentGroups(fetchImpl)).toEqual([
      ['m/a', 'm/b', 'm/c'],
      ['m/a', 'm/b', 'm/c'],
    ]);
    expect(result).toMatchObject({ ok: true, group: ['m/a', 'm/b', 'm/c'], attempt: 2 });
    expect(sleep).toHaveBeenCalledTimes(1);
  });

  it('moves to the next group after the transport retry also fails', async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new TypeError('fetch failed'))
      .mockRejectedValueOnce(new TypeError('fetch failed'))
      .mockResolvedValueOnce(json(toolCallBody('m/d')));

    const result = await runModelQueue({ models: MODELS, run: insightsRun(fetchImpl), sleep: noSleep });

    expect(sentGroups(fetchImpl)).toEqual([
      ['m/a', 'm/b', 'm/c'],
      ['m/a', 'm/b', 'm/c'],
      ['m/d', 'm/e'],
    ]);
    expect(result).toMatchObject({ ok: true, attempt: 3 });
  });

  it('stops at once on an abort', async () => {
    const abort = new DOMException('aborted', 'AbortError');
    const fetchImpl = vi.fn<typeof fetch>().mockRejectedValue(abort);

    await expect(runModelQueue({ models: MODELS, run: insightsRun(fetchImpl), sleep: noSleep })).rejects.toBe(abort);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('lists each sent id once, in order', async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new TypeError('fetch failed'))
      .mockResolvedValueOnce(json({ model: 'm/a', choices: [] }))
      .mockResolvedValueOnce(json(toolCallBody('m/b')));

    const result = await runModelQueue({ models: MODELS, run: insightsRun(fetchImpl), sleep: noSleep });

    expect(result.sentModels).toEqual(['m/a', 'm/b', 'm/c', 'm/d']);
  });

  it('reports each group error and whether it retries', async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new TypeError('fetch failed'))
      .mockResolvedValueOnce(json({}, 500))
      .mockResolvedValueOnce(json(toolCallBody('m/d')));
    const seen: Array<[number, string, boolean]> = [];

    await runModelQueue({
      models: MODELS,
      run: insightsRun(fetchImpl),
      sleep: noSleep,
      onGroupError: (request, error, willRetry) => seen.push([request.attempt, (error as Error).name, willRetry]),
    });

    expect(seen).toEqual([
      [1, 'OpenRouterTransportError', true],
      [2, 'OpenRouterHttpError', false],
    ]);
  });
});

describe('openRouterHttpError', () => {
  it('reads the provider message and the status', async () => {
    const error = await openRouterHttpError(json({ error: { message: 'No endpoints found' } }, 404), '[m/a]');
    expect(error.message).toBe('Models [m/a] failed (404): No endpoints found');
    expect(error.status).toBe(404);
    expect(error.isModeration).toBe(false);
  });

  it('marks a 403 as a moderation error', async () => {
    const error = await openRouterHttpError(json({ error: { message: 'flagged' } }, 403), '[m/a]');
    expect(error.isModeration).toBe(true);
    expect(error.message.startsWith('MODERATION_ERROR: ')).toBe(true);
  });

  it('marks an error code 403 in the body as a moderation error', async () => {
    const error = await openRouterHttpError(json({ error: { code: 403, message: 'flagged' } }, 400), '[m/a]');
    expect(error.isModeration).toBe(true);
  });

  it('keeps raw text that is not JSON', async () => {
    const error = await openRouterHttpError(new Response('Bad gateway', { status: 502 }), '[m/a]');
    expect(error.message).toBe('Models [m/a] failed (502): Bad gateway');
  });
});

describe('fetchOpenRouter', () => {
  it('wraps a rejected fetch in OpenRouterTransportError', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockRejectedValue(new TypeError('dns'));
    await expect(fetchOpenRouter(URL, {}, fetchImpl)).rejects.toBeInstanceOf(OpenRouterTransportError);
  });

  it('returns a non-2xx response as is', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(new Response('x', { status: 500 }));
    expect((await fetchOpenRouter(URL, {}, fetchImpl)).status).toBe(500);
  });
});

describe('readFirstToolCall', () => {
  it('returns the served id and the tool call', () => {
    const result = readFirstToolCall(toolCallBody('m/b'), 'm/a');
    expect(result.servedModel).toBe('m/b');
    expect(result.toolCall.function.name).toBe('provide_insights');
  });

  it('uses the fallback id when the body has no model', () => {
    const body = { choices: [{ message: { tool_calls: [{ function: { name: 'x', arguments: '{}' } }] } }] };
    expect(readFirstToolCall(body, 'm/a').servedModel).toBe('m/a');
  });

  it('throws OpenRouterServedModelError with the served id when there is no tool call', () => {
    expect(() => readFirstToolCall({ model: 'm/b', choices: [] }, 'm/a')).toThrow(OpenRouterServedModelError);
    try {
      readFirstToolCall({ model: 'm/b', choices: [] }, 'm/a');
    } catch (error) {
      expect((error as OpenRouterServedModelError).servedModel).toBe('m/b');
      expect((error as Error).message).toBe('No tool call in response from m/b');
    }
  });

  it('throws for a null body', () => {
    expect(() => readFirstToolCall(null, 'm/a')).toThrow('No tool call in response from m/a');
  });
});
