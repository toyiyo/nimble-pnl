// The group queue for the chat functions: ai-chat-stream and ai-execute-tool.
// Pure TypeScript. No Deno globals, so Vitest can import this file.

import { OPENROUTER_MAX_MODELS_PER_REQUEST, nextModelQueue, readServedModel } from './openrouter-models.ts';

// fetch rejected: no HTTP response came back. OpenRouter tried no model, so the
// queue sends the same group again before it continues.
export class OpenRouterTransportError extends Error {
  constructor(message: string, public readonly originalError?: unknown) {
    super(message);
    this.name = 'OpenRouterTransportError';
  }
}

// An error after OpenRouter served one id of the group. The queue continues
// with the ids after servedModel.
export class OpenRouterServedModelError extends Error {
  constructor(message: string, public readonly servedModel: string) {
    super(message);
    this.name = 'OpenRouterServedModelError';
  }
}

// A non-2xx response. OpenRouter tried every id in the group.
export class OpenRouterHttpError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly isModeration: boolean,
  ) {
    super(message);
    this.name = 'OpenRouterHttpError';
  }
}

// A DOMException is not an Error instance in every runtime. Read the name only.
function isAbortError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { name?: unknown }).name === 'AbortError';
}

// Wrap fetch so that a rejected request becomes an OpenRouterTransportError.
// An abort stays an AbortError, so the caller can stop.
export async function fetchOpenRouter(
  url: string,
  init: RequestInit,
  fetchImpl: typeof fetch = fetch,
): Promise<Response> {
  try {
    return await fetchImpl(url, init);
  } catch (error) {
    if (isAbortError(error)) throw error;
    const message = error instanceof Error ? error.message : String(error);
    throw new OpenRouterTransportError(`OpenRouter request failed: ${message}`, error);
  }
}

const MAX_ERROR_DETAIL_LENGTH = 2000;

// Make the error for a non-2xx response. A 403 is a moderation error.
export async function openRouterHttpError(response: Response, groupLabel: string): Promise<OpenRouterHttpError> {
  let text = '';
  try {
    text = await response.text();
  } catch {
    // The body is not readable. The status is enough.
  }

  let detail = text.slice(0, MAX_ERROR_DETAIL_LENGTH);
  let code: unknown;
  try {
    const parsed = JSON.parse(text);
    if (typeof parsed?.error?.message === 'string') detail = parsed.error.message;
    code = parsed?.error?.code;
  } catch {
    // The body is not JSON. Keep the raw text.
  }

  const isModeration = response.status === 403 || code === 403;
  const prefix = isModeration ? 'MODERATION_ERROR: ' : '';
  return new OpenRouterHttpError(
    `${prefix}Models ${groupLabel} failed (${response.status}): ${detail || 'Unknown error'}`,
    response.status,
    isModeration,
  );
}

export interface ToolCallResult {
  servedModel: string;
  toolCall: { function: { name: string; arguments: string } };
}

// The fields of a non-stream response that readFirstToolCall uses.
interface ToolCallBody {
  choices?: Array<{ message?: { tool_calls?: ToolCallResult['toolCall'][] } }>;
}

// The first tool call of a non-stream response. No tool call: throw an
// OpenRouterServedModelError, so the queue continues after the served id.
export function readFirstToolCall(data: unknown, fallbackModel: string): ToolCallResult {
  const payload = (typeof data === 'object' && data !== null ? data : {}) as ToolCallBody;
  const servedModel = readServedModel(payload, fallbackModel);
  const toolCall = payload.choices?.[0]?.message?.tool_calls?.[0];
  if (!toolCall?.function) {
    throw new OpenRouterServedModelError(`No tool call in response from ${servedModel}`, servedModel);
  }
  return { servedModel, toolCall };
}

export interface QueueAttempt {
  group: string[];
  // Counts every request of the queue, retries included. Starts at 1.
  attempt: number;
}

export interface RunModelQueueOptions<T> {
  models: readonly string[];
  run: (request: QueueAttempt) => Promise<T>;
  groupSize?: number;
  maxTransportRetries?: number;
  sleep?: (ms: number) => Promise<void>;
  onGroupError?: (request: QueueAttempt, error: unknown, willRetry: boolean) => void;
}

export type RunModelQueueResult<T> =
  | { ok: true; value: T; group: string[]; attempt: number; sentModels: string[] }
  | { ok: false; lastError: unknown; sentModels: string[] };

const TRANSPORT_RETRY_DELAY_MS = 1000;

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Send the models in groups of up to 3, in order.
// - OpenRouterTransportError: send the same group again, up to maxTransportRetries times.
// - OpenRouterServedModelError: continue with the ids after the served id.
// - Any other error: every id in the group failed. Continue with the next group.
// - AbortError: stop at once and throw it.
// sentModels lists each id that was in a request, once.
export async function runModelQueue<T>(options: RunModelQueueOptions<T>): Promise<RunModelQueueResult<T>> {
  const {
    models,
    run,
    groupSize = OPENROUTER_MAX_MODELS_PER_REQUEST,
    maxTransportRetries = 1,
    sleep = defaultSleep,
    onGroupError,
  } = options;

  let queue = [...models];
  const sentModels: string[] = [];
  let lastError: unknown = null;
  let attempt = 0;

  while (queue.length > 0) {
    const group = queue.slice(0, groupSize);
    for (const id of group) {
      if (!sentModels.includes(id)) sentModels.push(id);
    }

    for (let retry = 0; ; retry++) {
      attempt += 1;
      const request: QueueAttempt = { group, attempt };
      try {
        const value = await run(request);
        return { ok: true, value, group, attempt, sentModels };
      } catch (error) {
        if (isAbortError(error)) throw error;
        lastError = error;
        const willRetry = error instanceof OpenRouterTransportError && retry < maxTransportRetries;
        onGroupError?.(request, error, willRetry);
        if (willRetry) {
          await sleep(TRANSPORT_RETRY_DELAY_MS);
          continue;
        }
        const servedModel = error instanceof OpenRouterServedModelError ? error.servedModel : null;
        queue = nextModelQueue(queue, group.length, servedModel);
        break;
      }
    }
  }

  return { ok: false, lastError, sentModels };
}
