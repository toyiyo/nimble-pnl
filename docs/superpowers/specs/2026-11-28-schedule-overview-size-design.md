# Design: keep the `get_schedule_overview` result below the size limit

Date: 2026-11-28
Status: Draft

## Problem

The MCP tool `get_schedule_overview` can return text that is not valid JSON.

Facts about the current code:

- `executeGetScheduleOverview` builds `shifts_by_date` with one row for each
  shift (`supabase/functions/ai-execute-tool/index.ts:2347`,
  `supabase/functions/_shared/scheduleOverview.ts:38-59`).
- The only size step is `compactConflictsToFit`
  (`supabase/functions/ai-execute-tool/index.ts:2351`). It deletes the
  conflict messages and nothing else
  (`supabase/functions/_shared/shiftConflictFlags.ts:122-136`).
- The data limit is `OVERVIEW_TEXT_LIMIT = MAX_TOOL_TEXT_CHARS - 2000`
  (`supabase/functions/ai-execute-tool/index.ts:2267`).
  `MAX_TOOL_TEXT_CHARS` is 40 000 (`supabase/functions/_shared/mcpHandler.ts:40`).
- The MCP handler sends only `body.data` as text
  (`supabase/functions/_shared/mcpHandler.ts:366`).
- `capText` cuts any text above `MAX_TOOL_TEXT_CHARS` and adds a marker
  (`supabase/functions/_shared/mcpHandler.ts:276-279`). The JSON is then
  not valid.

A row is about 200 characters. The open branch `claude/great-pasteur-39dxrh`
adds about 90 characters to each row. A month with 200 or more shifts then
goes over the limit.

## Goal

- The `data` object is always valid JSON below `OVERVIEW_TEXT_LIMIT`.
- When rows are cut, the result tells the reader.
- No change to the result when it fits.

## Prior art

`fitToLimit` in `supabase/functions/_shared/schedulingContext.ts:514-553`
cuts lists until the JSON fits. It sets `truncated: true` and
`omitted_sections`.

## Approaches

1. **Cut rows from the end of the period (recommended).** Keep the earliest
   shifts in date order. Delete the later rows until the JSON fits. Tell the
   reader the count of rows not shown and the last date shown. The reader can
   ask again with `start_date` after that date.
2. **Show a per-day summary instead of rows.** Each day gets counts only. This
   loses the employee names and conflicts. It changes the contract for all
   callers, also for results that fit.
3. **Raise the limit.** This does not fix the problem. A large restaurant
   still goes over any fixed limit.

## Design (approach 1)

Add a pure function `fitOverviewToLimit(data, limit)` in
`supabase/functions/_shared/scheduleOverview.ts`.

Steps:

1. If `JSON.stringify(data).length < limit`, return `data` without change.
2. Call `compactConflictsToFit(data, limit)`. This deletes the conflict
   messages. If the result fits, return it.
3. Put all rows in one list, in date order (sorted date keys, then the
   order in each day).
4. Do a binary search for the largest count `k` of rows that fits. The JSON
   size grows with `k`, so the search is correct.
5. Return the data with the first `k` rows, grouped by date again, and
   these fields:
   - `truncated: true`
   - `shifts_shown: k`
   - `shifts_omitted: n - k`
   - `shown_through_date`: the date of the last row shown, or `null` if
     `k` is 0.
   - `truncation_hint`: "Some shifts are not shown. Ask again with
     start_date after shown_through_date, or ask for a shorter period."

The size test in step 4 includes the new fields, so the final JSON is below
the limit.

`total_shifts`, `conflicted_shift_count` and `projected_labor_costs` stay
for the full period. `projected_labor_costs` is small and has a fixed shape
(`supabase/functions/_shared/laborCalculations.ts:621-642`).

`executeGetScheduleOverview` calls `fitOverviewToLimit` in place of
`compactConflictsToFit`.

The tool description in
`supabase/functions/_shared/tools-registry.ts:283` gets one sentence: a long
period can return `truncated: true`.

## Cost

Each size test is one `JSON.stringify` of at most about 40 KB. A binary
search over 300 rows needs about 9 tests. This is small against the edge
function CPU limit.

## Tests

`tests/unit/scheduleOverview.test.ts`:

- 300 shifts with rows of about 290 characters. The result is valid JSON
  below the limit, `truncated` is true, and
  `shifts_shown + shifts_omitted === 300`. The rows shown are the first rows
  in date order.
- Data that fits comes back without change (same object).
- Data that fits after the conflict messages are deleted has no `truncated`
  field.
- A limit too small for any row gives `shifts_shown: 0` and valid JSON.

## Out of scope

- No database change, no RLS change, no UI change.
- `capText` stays as the last guard for other tools.
