# Design: Replace retired OpenRouter models and use the `models` fallback array

Date: 2026-12-12
Status: Draft for approval
Writing: STE-aligned (docs/STE100_STYLE.md)

## 1. Problem

OpenRouter retired `google/gemini-2.5-flash`. On 2026-12-11,
`GET /api/v1/models/google/gemini-2.5-flash/endpoints` returned
`"endpoints":[]`, and the id is not in `GET /api/v1/models`.

Every request to this id fails. The code then falls through to the next model
in a client-side loop. Each failure adds latency, and a weaker backup model
does the work.

A live check on 2026-12-12 found two more retired ids in the shared router:
`google/gemini-flash-1.5` and `anthropic/claude-3-haiku`. Both are missing from
`GET /api/v1/models`.

## 2. Current state (cited)

| File | Retired ids | Fallback rule |
|---|---|---|
| `supabase/functions/_shared/model-router.ts:32,41,57` | `gemini-flash-1.5`, `gemini-2.5-flash`, `claude-3-haiku` | Used by `ai-chat-stream` and `ai-execute-tool` |
| `supabase/functions/process-receipt/index.ts:307,321` | `gemini-2.5-flash` (primary + token map) | HTTP error only (`index.ts:557-593`, loop `index.ts:703-714`) |
| `supabase/functions/process-bank-statement/index.ts:221,240` | `gemini-2.5-flash` (primary + token map) | HTTP error only (loop `index.ts:606-617`) |
| `supabase/functions/process-asset-document/index.ts:195,221` | `gemini-2.5-flash` (primary + token map) | HTTP error only (loop `index.ts:592-608`) |
| `supabase/functions/_shared/schedule-preference-llm.ts:72` | `gemini-2.5-flash` (primary) | HTTP error, timeout, AND bad JSON content (`schedule-preference-llm.ts:136-169`) |

Other call-site facts:

- `ai-chat-stream` tries one model per request in a connection loop
  (`ai-chat-stream/index.ts:727-786`). It falls back on any thrown HTTP error.
  A second layer retries single models on `MALFORMED_FUNCTION_CALL` or an empty
  tool call (`ai-chat-stream/index.ts:373-399`).
- `ai-execute-tool` `get_ai_insights` loops over `MODELS`
  (`ai-execute-tool/index.ts:1601`). It falls back on HTTP error AND when the
  response has no tool call (`ai-execute-tool/index.ts:1711-1740`).
- `process-expense-invoice` also lists the retired id. It is out of scope. A
  separate change fixes it.

## 3. Evidence about the OpenRouter `models` array (live, 2026-12-12)

1. `POST /chat/completions` with
   `models: ["google/gemini-2.5-flash", "google/gemini-3.5-flash-lite"]`
   returned 200. The body had `"model":"google/gemini-3.5-flash-lite"`. So the
   retired id fails over inside one request.
2. A `models` array with 4 items returned
   `{"error":{"message":"'models' array must have 3 items or fewer.","code":400}}`.
   **The limit is 3 models for each request.**
3. A streamed request returned `"model":"<served id>"` on every SSE chunk.
4. `max_tokens: 60000` to `google/gemma-3-27b-it` alone returned 200.
5. **Over-cap `max_tokens` inside an array skips the model.** With
   `models: ["google/gemini-2.5-flash", "meta-llama/llama-4-maverick", "google/gemma-3-27b-it"]`:
   `max_tokens: 32000` was served by `google/gemma-3-27b-it` (Llama skipped).
   `max_tokens: 16000` and `8192` were served by `meta-llama/llama-4-maverick`.
   So all models in one request must get a `max_tokens` value that each accepts.
6. Docs (`/docs/guides/routing/model-fallbacks.md`): any error triggers the
   fallback (context length, moderation, rate limit, downtime). Billing uses
   the model that answers.

The array does not help when a model answers with HTTP 200 and bad content.

## 4. Decisions (approved by the user)

- **D1. New primary model:** `google/gemini-3.5-flash-lite`. It has the same
  price as the old model ($0.30 in / $2.50 out for each 1M tokens). It is the
  same family. It accepts image, file and `response_format`.
- **D2. Router clean-up:** delete `google/gemini-flash-1.5`. Replace
  `anthropic/claude-3-haiku` with `anthropic/claude-haiku-5.5`.
- **D3. Scope includes** `_shared/schedule-preference-llm.ts`.
- **D4. Use the `models` array in this change.**

## 5. Design

### 5.1 New shared module `supabase/functions/_shared/openrouter-models.ts`

Pure TypeScript. No Deno globals, so Vitest can import it.

```ts
export const OPENROUTER_MAX_MODELS_PER_REQUEST = 3;

// Model id lists. Every list is checked by the live check (5.5).
export const DOCUMENT_OCR_MODEL_IDS = [
  'google/gemini-3.5-flash-lite',
  'meta-llama/llama-4-maverick',
  'google/gemma-3-27b-it',
  'openai/gpt-4.1-nano',
] as const;
export const BANK_STATEMENT_MODEL_IDS = [
  'google/gemini-3.5-flash-lite',
  'meta-llama/llama-4-maverick',
  'google/gemma-3-27b-it',
] as const;

export interface ModelRequestGroup { models: string[]; maxTokens: number }

// Split an ordered list into request groups. A group has at most 3 ids, and
// all ids in a group have the same clamped max_tokens. Keep order. Delete duplicates.
export function groupModelsForRequests(ids: readonly string[], requested: number,
  limits: Record<string, number>, defaultMax: number): ModelRequestGroup[];

// The ids still to try after a request. servedId = null means every id in
// the group failed (HTTP error). Otherwise start after the served id.
export function nextModelQueue(queue: readonly string[], groupSize: number,
  servedId: string | null): string[];

// The request-body fields for a group: { models: [...] }. Never `model`.
export function fallbackModelFields(models: readonly string[]): { models: string[] };

// Read the served model id from a parsed OpenRouter body or SSE chunk.
export function readServedModel(payload: unknown, fallback: string): string;
```

Each model keeps its own `max_tokens` value, as today. Evidence 3.5 shows that
one over-cap value makes OpenRouter skip a model. So a group never mixes caps.
With the current maps the groups are:

- Receipt (requested 32000): `[gemini-3.5-flash-lite]` 32000,
  `[llama-4-maverick]` 8192, `[gemma-3-27b-it, gpt-4.1-nano]` 16384.
- Asset (requested 16000): `[gemini-3.5-flash-lite]` 16000,
  `[llama-4-maverick]` 8192, `[gemma-3-27b-it, gpt-4.1-nano]` 16000.
- Bank (requested 8000): `[gemini-3.5-flash-lite]` 8000,
  `[llama-4-maverick, gemma-3-27b-it]` 4096.
- Router callers send no per-model cap, so they get groups of 3.

### 5.2 Document OCR functions (receipt, bank statement, asset document)

These three fall back on HTTP error only. The array replaces the client loop
one-for-one.

- Replace `MODELS` (one entry for each model) with request groups from
  `groupModelsForRequests` (5.1).
- `buildRequestBody` sends `fallbackModelFields(group.models)` and
  `max_tokens: group.maxTokens`.
- The 429 back-off retry stays, now for each group, with 2 attempts.
  The old loop gave the last model (`gpt-4.1-nano`) 1 attempt. Now it is in
  the last group, so it gets 2 attempts, as every other group does.
- The request body, the stream reader, the group loop, the token maps, and
  the groups are in `_shared/openrouter-ocr.ts`. The three functions import
  them. `tests/unit/openrouter-ocr.test.ts` tests them.
- The token maps keep their per-function values. Change the key
  `google/gemini-2.5-flash` to `google/gemini-3.5-flash-lite`. Values do not
  change (receipt 32768, bank 8192, asset 32768).
- Logs: the request log gets `models: group`. The stream reader reads the
  served id with `servedModelFromChunk`. The first chunk that names a model
  sets it. A chunk with no `model` field does not set it.
  The success and token logs record that served id, because billing uses it.
  The error and rate-limit logs record the group as `[a, b]` and the real
  attempt number.
- The system prompt is the same for every model today, so it becomes one
  constant for each function.

### 5.3 Shared router and its callers

`_shared/model-router.ts` new `MODELS` order (all live, all support tools):

1. `google/gemini-2.5-flash-lite` (primary, no change)
2. `google/gemini-3.5-flash-lite` (replaces `gemini-2.5-flash`: `supportsTools`,
   `reliableTools`, `malformedFallback: true`, `cost: 2`)
3. `google/gemini-3-flash-preview` (no change)
4. `anthropic/claude-haiku-5.5` (replaces `claude-3-haiku`: `supportsTools`,
   `reliableTools`, `malformedFallback: true`, `cost: 3`)
5. `openai/gpt-4o-mini` (no change)
6. `meta-llama/llama-4-maverick`, 7. `google/gemma-3-27b-it` (no change)

`routingKey: 'narrative'` finds the first id with `claude`. It now selects
`anthropic/claude-haiku-5.5`.

Both callers use `runModelQueue` from `_shared/openrouter-queue.ts`. It sends
groups of 3. A network error (no HTTP response) sends the same group one more
time. An HTTP error moves to the next group. A bad body from a served model
moves to the ids after that served id. `tests/unit/openrouter-queue.test.ts`
tests these steps.

**`ai-chat-stream`:** `callOpenRouter` takes `models: string[]` and sends the
`models` field. The connection loop uses `runModelQueue`, with the selected
model first. The SSE stream starts with the first id of the group that
connected.
`processStream` reads `chunk.model` with `readServedModel`, sets
`currentModel` to the served id, and pushes that id into `triedModels`. A
`MALFORMED_FUNCTION_CALL` error names the served model of its chunk, and that
id also goes into `triedModels`. So the MALFORMED layer does not send the
served model again. The
`MALFORMED_FUNCTION_CALL` layer does not change: it sends one model in each
request, because the array cannot detect bad content.

**`ai-execute-tool` `get_ai_insights`:** `runModelQueue` over the tool model
ids. On a missing tool call or bad tool arguments, it continues after the
served id, so the ids after the served id are still tried. This keeps the per-model content fallback of today. `model_used`
becomes the display name for `data.model` (fallback: the served id).

### 5.4 `_shared/schedule-preference-llm.ts`

This loop also falls back on bad JSON and on a 25 s timeout for each model
(`schedule-preference-llm.ts:136-169`). A `models` array with one timeout would
lose the timeout fallback. So the client loop stays. Only the id changes:
`google/gemini-2.5-flash` → `google/gemini-3.5-flash-lite`. The list stays at
2 models.

### 5.5 Live check for retired models

- `tests/unit/openrouter-models.test.ts` (always runs, offline): tests
  `groupModelsForRequests`, `nextModelQueue`, `fallbackModelFields`,
  `readServedModel`. It also checks that no
  list contains a known retired id, and that every list is non-empty.
- `tests/live/openrouter-live-models.test.ts` (runs only when
  `OPENROUTER_LIVE_CHECK=1`, with `vitest.live.config.ts`; the main Vitest
  config does not collect `tests/live`): for each id in `DOCUMENT_OCR_MODEL_IDS`,
  `BANK_STATEMENT_MODEL_IDS`, router `MODELS`, and `PREFERENCE_MODELS`, call
  `GET https://openrouter.ai/api/v1/models/<id>/endpoints` and expect at least
  one endpoint. It also reads `GET /api/v1/models` once. Router ids must list
  `tools` in `supported_parameters`. OCR and bank ids must accept `image`
  input. These endpoints are public. They need no key. Each request gets one
  retry after a network error or an HTTP 5xx.
- `tests/unit/openrouter-chat-functions.test.ts` (offline) reads every file in
  `supabase/functions` and fails on a quoted retired id. The allowlist has one
  entry, `process-expense-invoice`, with a TODO (section 6).
- `package.json`: `"check:openrouter-models": "OPENROUTER_LIVE_CHECK=1 vitest run --config vitest.live.config.ts"`.
- `.github/workflows/openrouter-models.yml`: weekly cron and
  `workflow_dispatch`. It runs the npm script. If the run fails, the job waits
  60 seconds and runs it one more time. A retired id makes the job fail.
  GitHub sends the failure e-mail for a scheduled workflow to the user who last
  changed the cron line. That is the alert channel.

The default `npm run test` stays offline, so CI does not depend on OpenRouter.

## 6. Out of scope

- `process-expense-invoice` (separate change).
- `google/gemini-2.5-flash-lite` call sites. That id is live.
- A change to which model is primary in the router.

## 7. Risks

- **Prompt or output change:** `gemini-3.5-flash-lite` can format JSON in a
  different way. The JSON repair and parse code stays. The old primary failed
  on every call, so production already uses the backup models today.
- **Log field change:** success and token logs record the served model in
  all five functions. Error logs record the group as `[a, b]`, because no
  model served the request.
- **Three-item limit:** `groupModelsForRequests` enforces it. A unit test covers it.
- **No request timeout in `ai-chat-stream`:** this is not new
  (`ai-chat-stream/index.ts:756-761`). A group can wait on up to 3 slow
  models. Accepted. A separate change can add a signal.

## 8. Test plan

- Unit: the new module (5.5). `tests/unit/schedule-preference-llm.test.ts`
  updates its ids.
- `npm run test`, `npm run typecheck`, `npm run lint`, `npm run build`.
- `npm run check:openrouter-models` once by hand, output in the PR.
- E2E: justified exception. The change is inside edge functions that call a
  paid third-party API. CI has no OpenRouter key, and E2E tests do not call
  these functions. The live check plus one manual request for each new
  request shape gives the seam evidence.

## 9. TLA+ check

No trigger in `.claude/skills/run-tla/SKILL.md` matches. There is no
concurrent writer, cursor, lock, or state machine. The retry loop is
sequential and stateless.
