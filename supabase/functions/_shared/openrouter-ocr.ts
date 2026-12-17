// Shared OpenRouter code for the OCR edge functions: process-receipt,
// process-asset-document and process-bank-statement.
// Pure TypeScript. No Deno globals, so Vitest can import this file.
// The edge functions write the AI logs through the onFailure callback.

import {
  BANK_STATEMENT_MODEL_IDS,
  DOCUMENT_OCR_MODEL_IDS,
  fallbackModelFields,
  groupModelsForRequests,
  servedModelFromChunk,
  type ModelRequestGroup,
} from './openrouter-models.ts';

export const OPENROUTER_CHAT_COMPLETIONS_URL = 'https://openrouter.ai/api/v1/chat/completions';

// Each group gets 2 attempts. An HTTP 429 or a network error causes the second attempt.
export const OCR_MAX_ATTEMPTS_PER_GROUP = 2;

// The max_tokens cap of each model. OpenRouter skips a model when max_tokens is above its cap.
export const DOCUMENT_MODEL_TOKEN_LIMITS: Readonly<Record<string, number>> = {
  'google/gemini-3.5-flash-lite': 32768,
  'meta-llama/llama-4-maverick': 8192,
  'google/gemma-3-27b-it': 16384,
  'openai/gpt-4.1-nano': 16384,
};

// The bank statement caps are lower, because a statement is long and the output is a list.
export const BANK_MODEL_TOKEN_LIMITS: Readonly<Record<string, number>> = {
  'google/gemini-3.5-flash-lite': 8192,
  'meta-llama/llama-4-maverick': 4096,
  'google/gemma-3-27b-it': 4096,
};

export const RECEIPT_REQUESTED_MAX_TOKENS = 32000;
export const RECEIPT_DEFAULT_MAX_TOKENS = 8192;
export const ASSET_REQUESTED_MAX_TOKENS = 16000;
export const ASSET_DEFAULT_MAX_TOKENS = 8192;
export const BANK_REQUESTED_MAX_TOKENS = 8000;
export const BANK_DEFAULT_MAX_TOKENS = 4096;

export const RECEIPT_MODEL_GROUPS: readonly ModelRequestGroup[] = groupModelsForRequests(
  DOCUMENT_OCR_MODEL_IDS,
  RECEIPT_REQUESTED_MAX_TOKENS,
  DOCUMENT_MODEL_TOKEN_LIMITS,
  RECEIPT_DEFAULT_MAX_TOKENS,
);

export const ASSET_MODEL_GROUPS: readonly ModelRequestGroup[] = groupModelsForRequests(
  DOCUMENT_OCR_MODEL_IDS,
  ASSET_REQUESTED_MAX_TOKENS,
  DOCUMENT_MODEL_TOKEN_LIMITS,
  ASSET_DEFAULT_MAX_TOKENS,
);

export const BANK_MODEL_GROUPS: readonly ModelRequestGroup[] = groupModelsForRequests(
  BANK_STATEMENT_MODEL_IDS,
  BANK_REQUESTED_MAX_TOKENS,
  BANK_MODEL_TOKEN_LIMITS,
  BANK_DEFAULT_MAX_TOKENS,
);

export type OcrAttachment =
  | { kind: 'pdf'; data: string; filename: string }
  | { kind: 'image'; url: string };

export interface OcrRequestInput {
  group: ModelRequestGroup;
  systemPrompt: string;
  userText: string;
  // No attachment: the user message is plain text.
  attachment?: OcrAttachment;
  temperature?: number;
}

// The request body for one group. It has `models`, never `model`.
// A PDF attachment adds the mistral-ocr file-parser plugin.
export function buildOcrRequestBody(input: OcrRequestInput): Record<string, unknown> {
  const { group, systemPrompt, userText, attachment, temperature = 0.1 } = input;

  let userContent: unknown = userText;
  if (attachment?.kind === 'pdf') {
    userContent = [
      { type: 'text', text: userText },
      { type: 'file', file: { file_data: attachment.data, filename: attachment.filename } },
    ];
  } else if (attachment?.kind === 'image') {
    userContent = [
      { type: 'text', text: userText },
      { type: 'image_url', image_url: { url: attachment.url } },
    ];
  }

  const body: Record<string, unknown> = {
    ...fallbackModelFields(group.models),
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userContent },
    ],
    max_tokens: group.maxTokens,
    temperature,
    stream: true,
  };
  if (attachment?.kind === 'pdf') {
    body.plugins = [{ id: 'file-parser', pdf: { engine: 'mistral-ocr' } }];
  }
  return body;
}

export function openRouterHeaders(apiKey: string, title: string): Record<string, string> {
  return {
    Authorization: `Bearer ${apiKey}`,
    'HTTP-Referer': 'https://app.easyshifthq.com',
    'X-Title': title,
    'Content-Type': 'application/json',
  };
}

// A stream that fails after HTTP 200. servedModel is null when no chunk named a model.
// The fields of one SSE choice that the stream reader uses.
interface StreamChoice {
  delta?: { content?: unknown };
  finish_reason?: string | null;
}

export class OpenRouterStreamError extends Error {
  constructor(message: string, public readonly servedModel: string | null) {
    super(message);
    this.name = 'OpenRouterStreamError';
  }
}

export interface StreamReadResult {
  content: string;
  // null when no chunk had a non-empty `model` field.
  servedModel: string | null;
  // true when the content reached maxContentLength and the reader stopped.
  truncated: boolean;
}

export interface StreamReadOptions {
  maxContentLength?: number;
}

// A partial SSE line above this size is dropped, to keep memory bounded.
const MAX_PENDING_LINE_LENGTH = 100_000;

function parseJsonOrNull(data: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(data);
    return typeof parsed === 'object' && parsed !== null ? parsed : null;
  } catch {
    return null;
  }
}

// Read an OpenRouter SSE stream to its end. The served model comes from the
// first chunk that has a non-empty `model` field, not only from the first chunk.
export async function readOpenRouterStream(
  response: Response,
  options: StreamReadOptions = {},
): Promise<StreamReadResult> {
  const reader = response.body?.getReader();
  if (!reader) {
    throw new OpenRouterStreamError('Response body is not readable', null);
  }

  const maxContentLength = options.maxContentLength ?? Number.POSITIVE_INFINITY;
  const decoder = new TextDecoder();
  let buffer = '';
  let content = '';
  let servedModel: string | null = null;
  let truncated = false;
  let finished = false;

  try {
    while (!finished) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      let lineEnd = buffer.indexOf('\n');
      while (lineEnd !== -1 && !finished) {
        const line = buffer.slice(0, lineEnd).trim();
        buffer = buffer.slice(lineEnd + 1);
        lineEnd = buffer.indexOf('\n');

        if (!line.startsWith('data: ')) continue;
        const data = line.slice(6);
        if (data === '[DONE]') {
          finished = true;
          break;
        }

        const parsed = parseJsonOrNull(data);
        if (parsed === null) continue;

        if (servedModel === null) {
          servedModel = servedModelFromChunk(parsed);
        }

        const error = parsed.error as { message?: string } | undefined;
        if (error) {
          throw new OpenRouterStreamError(
            `Stream error: ${error.message || 'Unknown error'}`,
            servedModel,
          );
        }

        const choice = (parsed.choices as StreamChoice[] | undefined)?.[0];
        const delta = choice?.delta?.content;
        if (typeof delta === 'string' && delta.length > 0) {
          if (content.length + delta.length > maxContentLength) {
            truncated = true;
            finished = true;
            break;
          }
          content += delta;
        }

        if (choice?.finish_reason === 'error') {
          throw new OpenRouterStreamError('Stream terminated with error', servedModel);
        }
      }

      if (buffer.length > MAX_PENDING_LINE_LENGTH) {
        buffer = '';
      }
    }
  } finally {
    try {
      await reader.cancel();
    } catch {
      // The stream is closed already.
    }
  }

  return { content, servedModel, truncated };
}

export type GroupFailureKind = 'rate_limit' | 'http_error' | 'transport_error';

export interface GroupFailureEvent {
  kind: GroupFailureKind;
  group: ModelRequestGroup;
  attempt: number;
  status?: number;
  error: string;
}

export interface ModelGroupResponse {
  group: ModelRequestGroup;
  response: Response;
  // 1 for the first attempt, 2 for the retry.
  attempt: number;
}

export interface CallModelGroupOptions {
  group: ModelRequestGroup;
  body: unknown;
  headers: Record<string, string>;
  url?: string;
  maxAttempts?: number;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  onFailure?: (event: GroupFailureEvent) => void;
}

const MAX_ERROR_TEXT_LENGTH = 2000;

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// 2 s after the first attempt, 4 s after the second.
export function retryDelayMs(attempt: number): number {
  return 1000 * Math.pow(2, attempt);
}

async function readErrorText(response: Response): Promise<string> {
  try {
    const text = await response.text();
    return text.length > MAX_ERROR_TEXT_LENGTH ? `${text.slice(0, MAX_ERROR_TEXT_LENGTH)}...` : text;
  } catch {
    return `HTTP ${response.status}`;
  }
}

// Send one group to OpenRouter. A 429 or a network error gets one more attempt.
// Another HTTP error stops the group at once. Returns null when the group fails.
export async function callModelGroup(options: CallModelGroupOptions): Promise<ModelGroupResponse | null> {
  const {
    group,
    body,
    headers,
    url = OPENROUTER_CHAT_COMPLETIONS_URL,
    maxAttempts = OCR_MAX_ATTEMPTS_PER_GROUP,
    fetchImpl = fetch,
    sleep = defaultSleep,
    onFailure,
  } = options;
  const payload = JSON.stringify(body);

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const hasNextAttempt = attempt < maxAttempts;

    let response: Response;
    try {
      response = await fetchImpl(url, { method: 'POST', headers, body: payload });
    } catch (error) {
      onFailure?.({
        kind: 'transport_error',
        group,
        attempt,
        error: error instanceof Error ? error.message : String(error),
      });
      if (hasNextAttempt) await sleep(retryDelayMs(attempt));
      continue;
    }

    if (response.ok) {
      return { group, response, attempt };
    }

    if (response.status === 429 && hasNextAttempt) {
      await readErrorText(response);
      onFailure?.({ kind: 'rate_limit', group, attempt, status: 429, error: 'Rate limited' });
      await sleep(retryDelayMs(attempt));
      continue;
    }

    onFailure?.({
      kind: 'http_error',
      group,
      attempt,
      status: response.status,
      error: await readErrorText(response),
    });
    return null;
  }

  return null;
}

// Try each group in order. Returns the first group that connects, or null.
export async function runModelGroups(
  groups: readonly ModelRequestGroup[],
  callGroup: (group: ModelRequestGroup) => Promise<ModelGroupResponse | null>,
): Promise<ModelGroupResponse | null> {
  for (const group of groups) {
    const result = await callGroup(group);
    if (result) return result;
  }
  return null;
}

// The fields of AICallMetadata in _shared/braintrust.ts. This module does not
// import braintrust.ts, so that Vitest can load it.
export interface OcrLogMetadata {
  model: string;
  provider: 'openrouter';
  restaurant_id?: string;
  edge_function: string;
  temperature: number;
  max_tokens: number;
  stream: true;
  attempt: number;
  success: boolean;
  status_code?: number;
  error?: string;
}

export interface OcrLogContext {
  edgeFunction: string;
  restaurantId?: string;
  temperature?: number;
}

// Log fields for one request. The model is the served id when it is known,
// else the group primary.
export function ocrLogMetadata(
  request: { group: ModelRequestGroup; attempt: number },
  servedModel: string | null,
  context: OcrLogContext,
): OcrLogMetadata {
  return {
    model: servedModel ?? request.group.models[0],
    provider: 'openrouter',
    restaurant_id: context.restaurantId,
    edge_function: context.edgeFunction,
    temperature: context.temperature ?? 0.1,
    max_tokens: request.group.maxTokens,
    stream: true,
    attempt: request.attempt,
    success: false,
  };
}

// The span name and the log fields for a failed attempt.
export function ocrFailureLog(
  event: GroupFailureEvent,
  context: OcrLogContext,
): { spanName: string; metadata: OcrLogMetadata } {
  const suffix = event.kind === 'rate_limit' ? 'rate_limit' : 'error';
  return {
    spanName: `${context.edgeFunction}:${suffix}`,
    metadata: {
      ...ocrLogMetadata(event, null, context),
      status_code: event.status,
      error: event.error,
    },
  };
}
