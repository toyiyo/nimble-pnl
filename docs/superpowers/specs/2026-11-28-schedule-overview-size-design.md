# Design: keep the `get_schedule_overview` result below the size limit

Date: 2026-11-28
Status: Draft

TLA+: not applicable. The change is a pure function over one in-memory
result. It has no concurrent writers, queue, lock, retry or state machine.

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

Row size, measured with `node -e` on a sample row in the shape of
`ScheduleShiftRow` (`supabase/functions/_shared/scheduleOverview.ts:24-32`):

- A row without conflicts is about 210 characters. A row with one conflict
  is 251 characters.
- The task request says that the open branch `claude/great-pasteur-39dxrh`
  adds `start_time_local`, `end_time_local`, `tz` and `position_mismatch`.
  The branch is not in this checkout. A sample of these 4 fields measures
  129 characters.
- So a row can be about 340 to 380 characters. 38 000 / 340 is about 110
  rows. A busy month goes over the limit.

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
3. Sort the date keys. Cut at a day boundary: do a binary search for the
   largest count of whole days that fits.
4. If not even the first day fits, keep part of the first day. Do a binary
   search for the largest count of its rows that fits.
5. Return the data with these fields:
   - `truncated: true`
   - `shifts_shown`: the count of rows shown.
   - `shifts_omitted`: the count of rows not shown.
   - `next_start_date`: the first day after the days shown that has rows.
     It is absent when no later day has rows.
   - `partial_day`: set only after step 4. It names the first day, which is
     partly shown. `next_start_date` is then the next day. A caller that
     follows the hint does not get the same partial day again.
   - `truncation_hint`: "Some shifts are not shown. Call again with period
     'custom', start_date = next_start_date and the same end_date." After
     step 4 the hint also says that `partial_day` shows only its first
     shifts.
6. If not one row fits, return no rows and no `next_start_date`. The same
   call would give the same result, so the hint asks for a shorter period.
7. If the other fields alone are over the limit, keep only `period`,
   `start_date`, `end_date`, `total_shifts`, `conflicted_shift_count`,
   `pay_hidden` and the truncation fields. `start_date` and `end_date` help
   the caller choose a shorter period. `omitted_fields` names each deleted
   field, for example `projected_labor_costs`. `pay_hidden` is deleted (and
   named) only if the result is still too large.

The hint names `period: 'custom'`. `scheduleOverviewDays` reads `start_date`
only for `custom` (`supabase/functions/_shared/scheduleOverview.ts:75-86`).

The size test in each search step includes the new fields, so the final
JSON is below the limit. The JSON size grows with the count of rows kept.
The digits of `shifts_shown` and `shifts_omitted` change by 1 character or
less, and a row adds about 200 characters. So the binary search is correct.

Step 7 makes the limit a hard guarantee. The other fields are small and
have a fixed shape, so step 7 does not occur with the real limit.

`OVERVIEW_TEXT_LIMIT` moves into `scheduleOverview.ts`, so the test and the
edge function use one value.

`total_shifts`, `conflicted_shift_count` and `projected_labor_costs` stay
for the full period. `projected_labor_costs` is small and has a fixed shape
(`supabase/functions/_shared/laborCalculations.ts:621-642`).

`executeGetScheduleOverview` calls `fitOverviewToLimit` in place of
`compactConflictsToFit`. When the result has `truncated: true`, it writes one
`console.warn` line with `restaurant_id`, `period`, the two counts and the cut
branch. The line has no shift rows.

Callers: the MCP handler (`supabase/functions/_shared/mcpHandler.ts:366`)
and the in-app AI chat. Both give the JSON to a model as text. Neither
reads `shifts_by_date` with code, so the new fields need no caller change.

The tool description in
`supabase/functions/_shared/tools-registry.ts:283` gets one sentence: a long
period can return `truncated: true`.

## Cost

The shift query has no `.limit`
(`supabase/functions/ai-execute-tool/index.ts:2296-2302`), so up to 1000 rows
(the PostgREST default) can arrive. The day search has at most about 31
days, so about 5 size tests. One test is one `JSON.stringify` of at most
about 380 KB. This is a few milliseconds, small against the CPU limit.

## Decided trade-offs

- Prefix sums of row lengths (reviewer suggestion) are faster but must
  copy the `JSON.stringify` overhead rules. The binary search uses the real
  size, so it cannot be wrong. The cost is small (see Cost).
- When days are cut, the days shown also lose their conflict messages,
  because step 3 starts from the compact data. The conflict types stay.
  This keeps more rows in the result.
- No row cursor for a partial day. One day with more than about 100 shifts
  does not occur in a restaurant. The result names `partial_day`, so the
  reader knows that rows of that day are not shown.
- `total_shifts` is wrong above 1000 rows because the query has no paging.
  This bug is in the code now and is out of scope. It is a separate task.

## Tests

`tests/unit/scheduleOverview.test.ts`:

- 300 shifts over 30 days with rows of about 340 characters. The result is
  valid JSON below the limit, `truncated` is true, and
  `shifts_shown + shifts_omitted === 300`. The days shown are the first
  days in date order, and each day shown is complete. `next_start_date` is
  the first day not shown.
- One day with too many rows: the result keeps part of that day.
- Data that fits comes back without change (same object).
- Data that fits after the conflict messages are deleted has no `truncated`
  field.
- A limit too small for any row gives `shifts_shown: 0` and valid JSON.

## Out of scope

- No database change, no RLS change, no UI change.
- `capText` stays as the last guard for other tools.
