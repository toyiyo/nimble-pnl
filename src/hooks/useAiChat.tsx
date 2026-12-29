import { useState, useCallback, useRef, useEffect, useMemo } from 'react';
import { supabase, SUPABASE_URL } from '@/integrations/supabase/client';
import { ChatMessage, PendingWrite, SSEEvent, ToolCall } from '@/types/ai-chat';
import { anySignal } from '@/lib/anySignal';
import { stripControlKeys } from '@/lib/aiWriteControlKeys';
import { writeToolTitle } from '@/lib/aiWriteToolTitle';
import { writeArgumentSummary } from '@/lib/aiWritePreviewRows';
import { isWriteTool } from '../../supabase/functions/_shared/aiWriteTools';

export interface UseAiChatOptions {
  restaurantId: string;
}

export interface UseAiChatReturn {
  messages: ChatMessage[];
  isStreaming: boolean;
  error: string | null;
  sendMessage: (content: string) => Promise<void>;
  clearMessages: () => void;
  abortStream: () => void;
  setMessages: React.Dispatch<React.SetStateAction<ChatMessage[]>>;
  /** Write previews of the last turn that the user did not approve or cancel. */
  pendingWrites: readonly PendingWrite[];
  /** Approves one previewed write and sends "Approve: <tool title> (<arguments>)". */
  approveWrite: (key: string) => Promise<void>;
  /** Hides one preview card and sends "Cancel: <tool title> (<arguments>)". */
  cancelWrite: (key: string) => Promise<void>;
}

/** Maximum number of stream requests in one turn. Round 1 counts. */
export const MAX_TOOL_ROUNDS = 4;
/**
 * A round fails when it receives no data for this time. The server can work
 * for a long time with no event, for example when it tries the next model or
 * streams tool arguments.
 */
export const ROUND_IDLE_TIMEOUT_MS = 90_000;
/** Retries of one round. The hook retries only before the first event. */
export const MAX_ROUND_RETRIES = 2;
/** A tool call fails with TOOL_ERROR when it gives no result in this time. */
export const TOOL_TIMEOUT_MS = 60_000;

export const CONFIRMATION_MESSAGE =
  'Ask the user to click Approve on the preview card. A typed reply does not approve a write.';

const CONFIRMATION_REQUIRED_RESULT = {
  ok: false,
  error: { code: 'CONFIRMATION_REQUIRED', message: CONFIRMATION_MESSAGE },
} as const;

const STEP_LIMIT_RESULT = {
  ok: false,
  error: { code: 'STEP_LIMIT', message: 'The turn has no more steps. The tool did not run.' },
} as const;

const TOOL_TIMEOUT_MESSAGE = `The tool gave no result in ${TOOL_TIMEOUT_MS / 1000} seconds.`;

export const TOO_MANY_STEPS_ERROR = 'The assistant needed too many steps. Ask a more specific question.';
export const TIMEOUT_ERROR = 'The assistant stopped responding. Try again.';
const NETWORK_ERROR = 'The connection to the assistant failed. Try again.';
const EMPTY_RESPONSE_ERROR = 'The assistant sent an empty response. Try again.';

/** A round failure. `retryable` is true only when the round can run again safely. */
class RoundError extends Error {
  constructor(message: string, readonly retryable: boolean) {
    super(message);
    this.name = 'RoundError';
  }
}

interface RoundResult {
  assistant: ChatMessage;
  toolMessages: ChatMessage[];
}

type Stamp = () => string;

/**
 * Returns a clock that gives strictly increasing ISO timestamps. The first
 * stamp is later than `after`, so a new turn sorts after the history.
 */
function createStamp(after: number): Stamp {
  let last = after;
  return () => {
    last = Math.max(Date.now(), last + 1);
    return new Date(last).toISOString();
  };
}

function toRequestMessage(m: ChatMessage) {
  return {
    role: m.role,
    content: m.content,
    ...(m.name && { name: m.name }),
    ...(m.tool_call_id && { tool_call_id: m.tool_call_id }),
    ...(m.tool_calls && m.tool_calls.length > 0 && { tool_calls: m.tool_calls }),
  };
}

function abortError(signal: AbortSignal): unknown {
  return signal.reason ?? new DOMException('Aborted', 'AbortError');
}

/** Waits for `ms`. Rejects when the signal aborts. */
function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(abortError(signal));
      return;
    }
    const onAbort = () => {
      clearTimeout(id);
      reject(abortError(signal));
    };
    const id = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/** Waits for a promise. Rejects when the signal aborts first. */
function withAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(abortError(signal));
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(abortError(signal));
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      }
    );
  });
}

/** Reads one chunk. Rejects and cancels the reader when the signal aborts. */
function readWithAbort(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  signal: AbortSignal
): Promise<ReadableStreamReadResult<Uint8Array>> {
  if (signal.aborted) return Promise.reject(abortError(signal));
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      reader.cancel().catch(() => undefined);
      reject(abortError(signal));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    reader.read().then(
      (result) => {
        signal.removeEventListener('abort', onAbort);
        resolve(result);
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      }
    );
  });
}

async function readHttpError(response: Response): Promise<string> {
  const fallback = `The assistant request failed (HTTP ${response.status}).`;
  try {
    const body = await response.json();
    const err = body?.error;
    if (typeof err === 'string' && err) return err;
    if (err && typeof err.message === 'string' && err.message) return err.message;
    return fallback;
  } catch {
    return fallback;
  }
}

function parseSSELine(line: string): SSEEvent | null {
  if (!line.startsWith('data: ')) return null;
  try {
    return JSON.parse(line.slice(6)) as SSEEvent;
  } catch (e) {
    console.error('[AI Chat] Failed to parse SSE event:', e);
    return null;
  }
}

/**
 * Reads SSE events from a byte stream. It decodes the bytes, splits them into
 * lines, and parses each `data:` line. It parses a last line with no newline.
 * It calls `onChunk` after each read, also when the chunk has no full event.
 * A read error or an abort rejects the iteration.
 */
export async function* readSseEvents(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  signal: AbortSignal,
  onChunk?: () => void
): AsyncGenerator<SSEEvent> {
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  while (true) {
    const chunk = await readWithAbort(reader, signal);
    onChunk?.();
    if (chunk.done) {
      buffer += decoder.decode();
      break;
    }
    buffer += decoder.decode(chunk.value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      const event = parseSSELine(line);
      if (event) yield event;
    }
  }
  for (const line of buffer.split('\n')) {
    const event = parseSSELine(line);
    if (event) yield event;
  }
}

function parseToolArguments(json: string): Record<string, unknown> | null {
  try {
    const args = JSON.parse(json);
    return args && typeof args === 'object' ? (args as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * Gives a key for the arguments of a write call, with preview, confirmed,
 * and preview_token left out. Only the confirm carries preview_token.
 * Object keys and arrays of plain values are sorted, so the same request in
 * another order gives the same key.
 */
export function writePayloadKey(args: Record<string, unknown>): string {
  const canonical = (value: unknown): unknown => {
    if (Array.isArray(value)) {
      const items = value.map(canonical);
      return items.every((v) => typeof v !== 'object' || v === null)
        ? [...items].sort((a, b) => (JSON.stringify(a) ?? '').localeCompare(JSON.stringify(b) ?? ''))
        : items;
    }
    if (value && typeof value === 'object') {
      return Object.fromEntries(
        Object.keys(value as Record<string, unknown>)
          .sort((a, b) => a.localeCompare(b))
          .map((k) => [k, canonical((value as Record<string, unknown>)[k])])
      );
    }
    return value;
  };
  return JSON.stringify(canonical(stripControlKeys(args)));
}

/** Gives the parsed result of a tool message when the result has ok: true. */
function successfulResult(message: ChatMessage | undefined): PendingWrite['result'] | null {
  if (!message || message.role !== 'tool') return null;
  try {
    const parsed = JSON.parse(String(message.content)) as { ok?: unknown; data?: unknown } | null;
    return parsed?.ok === true ? { ok: true, data: parsed.data } : null;
  } catch {
    return null;
  }
}

/** True when a tool result is a write preview: the server sets preview: true. */
function isPreviewData(data: unknown): boolean {
  return Boolean(data) && typeof data === 'object' && (data as { preview?: unknown }).preview === true;
}

/**
 * Gives the successful write previews of the last assistant turn. The last
 * assistant turn is the rows after the last typed user row. A user row in
 * `answerIds` (a click on Approve or Cancel) does not end the turn, so the
 * other cards stay. A turn can have more than one assistant row, one for each
 * round. Only calls in `liveCallIds` count: previews loaded from an older
 * session get no card.
 */
export function lastTurnWritePreviews(
  history: ChatMessage[],
  liveCallIds: ReadonlySet<string>,
  answerIds: ReadonlySet<string> = new Set()
): PendingWrite[] {
  let lastUser = -1;
  history.forEach((m, i) => {
    if (m.role === 'user' && !answerIds.has(m.id)) lastUser = i;
  });
  const turn = history.slice(lastUser + 1);
  const previews: PendingWrite[] = [];
  turn.forEach((m, i) => {
    if (m.role !== 'assistant') return;
    for (const call of m.tool_calls ?? []) {
      const name = call.function?.name;
      if (!name || !isWriteTool(name) || !liveCallIds.has(call.id)) continue;
      const args = parseToolArguments(call.function.arguments);
      if (!args) continue;
      // The result of this call is the first tool row with its id after this
      // assistant row. A later response can use the same id again.
      const result = successfulResult(turn.slice(i + 1).find((t) => t.role === 'tool' && t.tool_call_id === call.id));
      // The server gives a preview for a write call with no confirm, also when
      // the call has no preview flag. The result then has preview: true.
      // A call with a confirm can also get a preview back. Only the server
      // marker shows it, because the preview flag does not stop every write.
      const isPreview = isPreviewData(result?.data) || (args.preview && !args.confirmed);
      if (!result || !isPreview) continue;
      previews.push({ key: `${m.id}:${call.id}`, callId: call.id, toolName: name, args: stripControlKeys(args), result });
    }
  });
  return previews;
}

/** The answer of the user on a preview card. It is also the start of the message. */
type WriteAnswer = 'Approve' | 'Cancel';

/** A stable empty list for pendingWrites while a turn streams. */
const NO_PENDING_WRITES: readonly PendingWrite[] = [];

/** A typed message ends the turn. A card answer does not end the turn. */
type TurnKind = 'typed' | 'cardAnswer';

/** The facts that the write guard needs for one tool call. */
interface ToolCallContext {
  round: number;
  signal: AbortSignal;
  /** Previews that the user approved with a click: tool name to payload keys. */
  approvedPreviews: Map<string, Set<string>>;
  /** Write tools that this round previewed before this call. */
  roundPreviews: Set<string>;
}

/** Returns the time of the last message, or 0 when no message has a time. */
function lastCreatedAt(messages: ChatMessage[]): number {
  let last = 0;
  for (const m of messages) {
    const t = m.created_at ? Date.parse(m.created_at) : NaN;
    if (Number.isFinite(t) && t > last) last = t;
  }
  return last;
}

export function useAiChat({ restaurantId }: UseAiChatOptions): UseAiChatReturn {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [isStreaming, setIsStreaming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const isStreamingRef = useRef(false);
  const messagesRef = useRef<ChatMessage[]>(messages);
  // Approvals from a click on Approve: tool name to payload keys. Only
  // approveWrite adds a key. sendMessage takes the approvals and clears them.
  const approvalsRef = useRef<Map<string, Set<string>>>(new Map());
  // Tool call ids that a turn of this hook made. Previews loaded from the
  // database are not in this set, so they get no card.
  const liveCallIdsRef = useRef<Set<string>>(new Set());
  // Ids of the user rows that a click on Approve or Cancel sent.
  const answerIdsRef = useRef<Set<string>>(new Set());
  // Preview cards that the user approved or cancelled.
  const [handledWriteIds, setHandledWriteIds] = useState<ReadonlySet<string>>(() => new Set());

  useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);

  // Stop the turn when the restaurant changes or the component unmounts.
  // The rows of a stopped turn must not go into another restaurant or session.
  useEffect(
    () => () =>
      abortControllerRef.current?.abort(new DOMException('The restaurant changed.', 'AbortError')),
    [restaurantId]
  );

  const executeTool = useCallback(
    async (toolName: string, args: Record<string, unknown>, signal: AbortSignal): Promise<unknown> => {
      // The tool timeout gives a TOOL_ERROR result. It does not stop the turn.
      const timeout = new AbortController();
      let timeoutId: ReturnType<typeof setTimeout> | undefined;
      let cleanupSignal: (() => void) | undefined;
      try {
        timeoutId = setTimeout(
          () => timeout.abort(new DOMException(TOOL_TIMEOUT_MESSAGE, 'TimeoutError')),
          TOOL_TIMEOUT_MS
        );
        const combined = anySignal([signal, timeout.signal]);
        cleanupSignal = combined.cleanup;
        const toolSignal = combined.signal;
        // getSession can wait for a token refresh. The tool timeout and the user abort cover it too.
        const { data: { session } } = await withAbort(supabase.auth.getSession(), toolSignal);
        if (!session) throw new Error('Not authenticated');

        const response = await fetch(`${SUPABASE_URL}/functions/v1/ai-execute-tool`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${session.access_token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ tool_name: toolName, arguments: args, restaurant_id: restaurantId }),
          signal: toolSignal,
        });

        let body: unknown = null;
        try {
          body = await response.json();
        } catch {
          body = null;
        }

        // The model must see in-band errors such as TOOL_PERMISSION_DENIED, for any status.
        if (body && typeof body === 'object' && (body as { ok?: unknown }).ok === false) {
          return body;
        }
        if (!response.ok) {
          throw new Error(`Tool execution failed (HTTP ${response.status})`);
        }
        return body;
      } catch (err) {
        if (signal.aborted) throw abortError(signal);
        console.error('Tool execution error:', err);
        const message = timeout.signal.aborted
          ? TOOL_TIMEOUT_MESSAGE
          : (err instanceof Error && err.message) || 'Failed to execute tool';
        return { ok: false, error: { code: 'TOOL_ERROR', message } };
      } finally {
        clearTimeout(timeoutId);
        cleanupSignal?.();
      }
    },
    [restaurantId]
  );

  /**
   * Gives the result of one tool call. Some calls do not go to the server:
   * - On the last round, no tool runs, because the model cannot answer after it.
   * - A write with a truthy `confirmed` runs only in round 1, and only when the
   *   user clicked Approve on a preview of the same tool with the same
   *   arguments. A typed reply does not approve. The server also accepts
   *   "true" and 1 as a confirm, so the guard checks for any truthy value.
   * - A confirm does not run after a preview of the same tool in the same
   *   round. The user did not see that preview.
   */
  const resolveToolCall = useCallback(
    async (name: string, args: Record<string, unknown>, context: ToolCallContext): Promise<unknown> => {
      const { round, signal, approvedPreviews, roundPreviews } = context;
      if (round >= MAX_TOOL_ROUNDS) return STEP_LIMIT_RESULT;
      if (isWriteTool(name)) {
        if (args?.confirmed) {
          const key = writePayloadKey(args);
          const keys = approvedPreviews.get(name);
          const approved = round === 1 && (keys?.has(key) ?? false) && !roundPreviews.has(name);
          if (!approved) return CONFIRMATION_REQUIRED_RESULT;
          // One preview approves one write.
          keys?.delete(key);
        } else {
          // A write call with no confirm gives a preview, also with no preview flag.
          roundPreviews.add(name);
        }
      }
      return executeTool(name, args, signal);
    },
    [executeTool]
  );

  /** One stream request, with no retry. */
  const attemptRound = useCallback(
    async (
      history: ChatMessage[],
      round: number,
      controller: AbortController,
      stamp: Stamp,
      approvedPreviews: Map<string, Set<string>>
    ): Promise<RoundResult> => {
      const { signal } = controller;
      const roundPreviews = new Set<string>();
      // After an abort, the turn adds and changes no rows. The panel can show another session.
      const updateIfLive: typeof setMessages = (update) => {
        if (!signal.aborted) setMessages(update);
      };
      let idleId: ReturnType<typeof setTimeout> | undefined;
      const clearIdle = () => clearTimeout(idleId);
      const armIdle = () => {
        clearIdle();
        idleId = setTimeout(
          () => controller.abort(new DOMException(TIMEOUT_ERROR, 'TimeoutError')),
          ROUND_IDLE_TIMEOUT_MS
        );
      };

      let assistantId: string | null = null;
      let assistantCreatedAt = '';
      let content = '';
      let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;

      try {
        // Stop and the idle timeout must also end a stalled token refresh.
        armIdle();
        const { data: { session } } = await withAbort(supabase.auth.getSession(), signal);
        if (!session) throw new RoundError('Not authenticated', false);

        let response: Response;
        try {
          response = await fetch(`${SUPABASE_URL}/functions/v1/ai-chat-stream`, {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${session.access_token}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ projectRef: restaurantId, messages: history.map(toRequestMessage) }),
            signal,
          });
        } catch (err) {
          if (signal.aborted) throw abortError(signal);
          console.error('[AI Chat] Network error:', err);
          throw new RoundError(NETWORK_ERROR, true);
        }

        if (!response.ok) {
          throw new RoundError(await readHttpError(response), response.status >= 500);
        }
        reader = response.body?.getReader();
        if (!reader) throw new RoundError(EMPTY_RESPONSE_ERROR, false);

        const toolCalls: ToolCall[] = [];
        const toolMessages: ChatMessage[] = [];
        let receivedEvent = false;

        const ensureAssistant = () => {
          if (assistantId) return;
          const id = crypto.randomUUID();
          assistantId = id;
          assistantCreatedAt = stamp();
          const row: ChatMessage = { id, role: 'assistant', content: '', created_at: assistantCreatedAt };
          updateIfLive((prev) => [...prev, row]);
        };

        const handleEvent = async (event: SSEEvent) => {
          switch (event.type) {
            case 'message_start':
              ensureAssistant();
              break;
            case 'message_delta':
              if (event.delta) {
                ensureAssistant();
                content += event.delta;
                const id = assistantId;
                const text = content;
                updateIfLive((prev) => prev.map((m) => (m.id === id ? { ...m, content: text } : m)));
              }
              break;
            case 'tool_call':
              if (event.tool) {
                ensureAssistant();
                const toolCall: ToolCall = {
                  id: event.id || crypto.randomUUID(),
                  type: 'function',
                  function: { name: event.tool.name, arguments: JSON.stringify(event.tool.arguments) },
                };
                toolCalls.push(toolCall);
                liveCallIdsRef.current.add(toolCall.id);
                // The idle timer covers the stream only, not the tool run.
                clearIdle();
                const result = await resolveToolCall(event.tool.name, event.tool.arguments, {
                  round,
                  signal,
                  approvedPreviews,
                  roundPreviews,
                });
                if (signal.aborted) throw abortError(signal);
                armIdle();
                toolMessages.push({
                  id: crypto.randomUUID(),
                  role: 'tool',
                  content: JSON.stringify(result),
                  name: event.tool.name,
                  tool_call_id: toolCall.id,
                  created_at: stamp(),
                });
              }
              break;
            case 'message_end':
              break;
            case 'error':
              throw new RoundError(event.error?.message || 'An error occurred', false);
          }
        };

        // Every chunk re-arms the idle timer, also a chunk with no full event.
        const events = readSseEvents(reader, signal, armIdle);
        while (true) {
          let next: IteratorResult<SSEEvent>;
          try {
            next = await events.next();
          } catch (err) {
            if (signal.aborted) throw abortError(signal);
            console.error('[AI Chat] Stream read error:', err);
            throw new RoundError(NETWORK_ERROR, !receivedEvent);
          }
          if (next.done) break;
          receivedEvent = true;
          await handleEvent(next.value);
        }

        if (!assistantId) throw new RoundError(EMPTY_RESPONSE_ERROR, false);

        const assistant: ChatMessage = {
          id: assistantId,
          role: 'assistant',
          content,
          created_at: assistantCreatedAt,
          ...(toolCalls.length > 0 && { tool_calls: toolCalls }),
        };
        return { assistant, toolMessages };
      } catch (err) {
        // A failed round deletes its empty assistant row.
        if (assistantId && !content) {
          const id = assistantId;
          setMessages((prev) => prev.filter((m) => m.id !== id));
        }
        throw err;
      } finally {
        clearIdle();
        // Close the stream also when an event handler throws.
        reader?.cancel().catch(() => undefined);
      }
    },
    [restaurantId, resolveToolCall]
  );

  /** One round, with a retry only before the first event. */
  const runRound = useCallback(
    async (
      history: ChatMessage[],
      round: number,
      controller: AbortController,
      stamp: Stamp,
      approvedPreviews: Map<string, Set<string>>
    ): Promise<RoundResult> => {
      for (let attempt = 0; ; attempt++) {
        try {
          return await attemptRound(history, round, controller, stamp, approvedPreviews);
        } catch (err) {
          const canRetry =
            !controller.signal.aborted &&
            err instanceof RoundError &&
            err.retryable &&
            attempt < MAX_ROUND_RETRIES;
          if (!canRetry) throw err;
          await sleep(1000 * 2 ** attempt, controller.signal);
        }
      }
    },
    [attemptRound]
  );

  const sendTurn = useCallback(
    async (text: string, kind: TurnKind) => {
      // Take the approvals first. Only the message that a click on Approve
      // sends carries them, and a message that does not start clears them.
      const approvedPreviews = approvalsRef.current;
      approvalsRef.current = new Map();
      if (!text.trim() || isStreamingRef.current) return;
      isStreamingRef.current = true;

      const controller = new AbortController();
      abortControllerRef.current = controller;
      const stamp = createStamp(lastCreatedAt(messagesRef.current));

      const userMessage: ChatMessage = {
        id: crypto.randomUUID(),
        role: 'user',
        content: text.trim(),
        created_at: stamp(),
      };
      if (kind === 'cardAnswer') answerIdsRef.current.add(userMessage.id);
      const turnHistory: ChatMessage[] = [...messagesRef.current, userMessage];

      setError(null);
      setMessages((prev) => [...prev, userMessage]);
      setIsStreaming(true);

      try {
        for (let round = 1; round <= MAX_TOOL_ROUNDS; round++) {
          const { assistant, toolMessages } = await runRound(turnHistory, round, controller, stamp, approvedPreviews);
          if (controller.signal.aborted) throw abortError(controller.signal);

          setMessages((prev) => [
            ...prev.map((m) => (m.id === assistant.id ? { ...m, tool_calls: assistant.tool_calls } : m)),
            ...toolMessages,
          ]);
          turnHistory.push(assistant, ...toolMessages);

          if (!assistant.tool_calls) return;
        }
        setError(TOO_MANY_STEPS_ERROR);
      } catch (err) {
        const { reason } = controller.signal;
        if (controller.signal.aborted && reason instanceof DOMException && reason.name === 'TimeoutError') {
          setError(TIMEOUT_ERROR);
        } else if (controller.signal.aborted) {
          // The user stopped the turn. This is not an error.
        } else if (err instanceof RoundError) {
          setError(err.message);
        } else {
          console.error('[AI Chat] Turn failed:', err);
          setError((err instanceof Error && err.message) || 'Failed to send message');
        }
      } finally {
        if (abortControllerRef.current === controller) abortControllerRef.current = null;
        isStreamingRef.current = false;
        setIsStreaming(false);
      }
    },
    [runRound]
  );

  const sendMessage = useCallback((text: string) => sendTurn(text, 'typed'), [sendTurn]);

  const clearMessages = useCallback(() => {
    setMessages([]);
    setError(null);
    approvalsRef.current = new Map();
    liveCallIdsRef.current = new Set();
    answerIdsRef.current = new Set();
    setHandledWriteIds(new Set());
  }, []);

  // liveCallIdsRef and answerIdsRef are not dependencies. A turn adds to the
  // refs before it adds the rows to messages, so a change of messages runs this again.
  // The panel shows no card while a turn streams, so skip the work then.
  const pendingWrites = useMemo(
    () =>
      isStreaming
        ? NO_PENDING_WRITES
        : lastTurnWritePreviews(messages, liveCallIdsRef.current, answerIdsRef.current).filter((w) => !handledWriteIds.has(w.key)),
    [messages, handledWriteIds, isStreaming]
  );

  // answerWrite reads the cards from this ref, so it uses the same list as the panel.
  const pendingWritesRef = useRef(pendingWrites);
  useEffect(() => {
    pendingWritesRef.current = pendingWrites;
  }, [pendingWrites]);

  /** Marks a preview card as handled and sends the answer of the user. */
  const answerWrite = useCallback(
    async (cardKey: string, answer: WriteAnswer) => {
      if (isStreamingRef.current) return;
      const write = pendingWritesRef.current.find((w) => w.key === cardKey);
      if (!write) return;
      setHandledWriteIds((prev) => new Set(prev).add(cardKey));
      const key = writePayloadKey(write.args);
      // One click approves one write: this key, for this tool.
      const approvals = new Map<string, Set<string>>(
        answer === 'Approve' ? [[write.toolName, new Set([key])]] : []
      );
      approvalsRef.current = approvals;
      // The argument summary tells the model which preview the user answered.
      const summary = writeArgumentSummary(write.args);
      await sendTurn(`${answer}: ${writeToolTitle(write.toolName)}${summary ? ` (${summary})` : ''}`, 'cardAnswer');
      // The guard deletes the key when the write runs. A key that stays means
      // that the turn did not run the write: the model confirmed late, the
      // turn failed, or the user stopped it. Show the card again, so that the
      // user can approve again.
      if (approvals.get(write.toolName)?.has(key)) {
        setHandledWriteIds((prev) => {
          const next = new Set(prev);
          next.delete(cardKey);
          return next;
        });
      }
    },
    [sendTurn]
  );

  const approveWrite = useCallback((key: string) => answerWrite(key, 'Approve'), [answerWrite]);
  const cancelWrite = useCallback((key: string) => answerWrite(key, 'Cancel'), [answerWrite]);

  const abortStream = useCallback(() => {
    abortControllerRef.current?.abort(new DOMException('The user stopped the response.', 'AbortError'));
  }, []);

  return {
    messages,
    isStreaming,
    error,
    sendMessage,
    clearMessages,
    abortStream,
    setMessages,
    pendingWrites,
    approveWrite,
    cancelWrite,
  };
}
