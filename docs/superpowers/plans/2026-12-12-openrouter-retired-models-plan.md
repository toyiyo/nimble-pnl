# Plan: Replace retired OpenRouter models and use the `models` fallback array

Design: `docs/superpowers/specs/2026-12-12-openrouter-retired-models-design.md`
Branch: `claude/nifty-maxwell-pjzjht`
Writing: STE-aligned

## Task 1 — Shared module (TDD)

1. Write `tests/unit/openrouter-models.test.ts`. Test:
   - `groupModelsForRequests`: max 3 ids for each group; same clamped cap in a
     group; order kept; duplicates deleted; the receipt, asset and bank groups
     from design 5.1; an unknown id uses `defaultMax`.
   - `nextModelQueue`: `servedId = null` drops the group; a served id drops
     the ids up to and with it; an unknown served id drops the group.
   - `fallbackModelFields`: returns `{ models }` and no `model` key; throws on
     an empty list or more than 3 ids.
   - `readServedModel`: string `model` → it; other input → fallback.
   - The id lists: non-empty, and no id from `RETIRED_OPENROUTER_MODEL_IDS`.
2. Write `supabase/functions/_shared/openrouter-models.ts` to make the tests pass.
3. Commit.

## Task 2 — Router ids

1. Add a test in `tests/unit/openrouter-models.test.ts`: router `MODELS` and
   `PREFERENCE_MODELS` contain no retired id; `getMalformedFallbackModels()`
   contains `anthropic/claude-haiku-5.5`; `getModel({ routingKey: 'narrative' })`
   selects `anthropic/claude-haiku-5.5`.
2. Change `_shared/model-router.ts` (design 5.3) and
   `_shared/schedule-preference-llm.ts:72`.
3. Change ids in `tests/unit/schedule-preference-llm.test.ts`.
4. Commit.

## Task 3 — Document OCR functions

For `process-receipt`, `process-bank-statement`, `process-asset-document`:

1. Import the id list and helpers. Build groups with `groupModelsForRequests`.
2. `buildRequestBody` takes a group. It sends `fallbackModelFields` and
   `max_tokens: group.maxTokens`.
3. The loop iterates over groups. Keep the 429 back-off (2 attempts).
4. Change the token map key to `google/gemini-3.5-flash-lite`.
5. The stream parser reads the served model with `readServedModel`. Success
   logs record it.
6. Run `deno check` if Deno is present. Else rely on the typecheck and a
   careful read.
7. Commit one function at a time.

## Task 4 — `ai-chat-stream` and `ai-execute-tool`

1. `ai-chat-stream`: `callOpenRouter(models: string[], …)` sends
   `fallbackModelFields`. The connection loop uses a queue and
   `nextModelQueue`. `processStream` sets `currentModel` from
   `readServedModel` and pushes it into `triedModels`. MALFORMED fallback
   calls send one id.
2. `ai-execute-tool` `get_ai_insights`: queue loop with `nextModelQueue`;
   `model_used` from `data.model`.
3. Commit.

## Task 5 — Live check

1. Write `tests/unit/openrouter-live-models.test.ts`, skipped unless
   `OPENROUTER_LIVE_CHECK=1` (design 5.5).
2. Add `check:openrouter-models` to `package.json`.
3. Add `.github/workflows/openrouter-models.yml` (weekly cron +
   `workflow_dispatch`).
4. Run `npm run check:openrouter-models`. Keep the output for the PR.
5. Commit.

## Task 6 — Live request shape check (manual, no commit)

Send one small request for each new body shape (OCR group of 1, group of 2,
router group of 3 with `tools`). Check HTTP 200 and the `model` field.

## Verify

`npm run test`, `npm run typecheck`, `npm run lint`, `npm run build`.
E2E: justified exception (design 8). QA: no UI; edge functions only; local
Supabase is not available in this container.
