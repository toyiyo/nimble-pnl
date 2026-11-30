# Plan: keep the `get_schedule_overview` result below the size limit

Design: `docs/superpowers/specs/2026-11-28-schedule-overview-size-design.md`

## Task 1: Write the failing tests

- Add a `describe('fitOverviewToLimit')` block to
  `tests/unit/scheduleOverview.test.ts`.
- Add the 4 tests from the design. The 300-shift test uses a limit of
  38 000 (the value of `OVERVIEW_TEXT_LIMIT`).
- Run `npx vitest run tests/unit/scheduleOverview.test.ts`. The tests fail.

## Task 2: Add `fitOverviewToLimit`

- Add the function to `supabase/functions/_shared/scheduleOverview.ts`.
- Run the tests. They pass.

## Task 3: Use the function in the edge function

- In `supabase/functions/ai-execute-tool/index.ts`, call
  `fitOverviewToLimit` in place of `compactConflictsToFit`.
- Import `OVERVIEW_TEXT_LIMIT` from `scheduleOverview.ts`, so the test and the
  edge function use one value.
- Delete the `compactConflictsToFit` import if nothing else uses it.

## Task 4: Change the tool description

- Add one sentence to the `get_schedule_overview` description in
  `supabase/functions/_shared/tools-registry.ts`.
- Run the tools-registry and MCP tests.

## Task 5: Verify

- `npm run test`, `npm run typecheck`, `npm run lint`, `npm run build`.
- Deno check of `ai-execute-tool` if `deno` is available.
