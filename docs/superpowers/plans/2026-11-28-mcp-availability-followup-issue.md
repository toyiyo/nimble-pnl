# Follow-up issue: the UI reads some availability exceptions one hour off

Copy the text below into a new GitHub issue.

---

**Title:** Availability exceptions show one hour off on a time change day

## Problem

The app reads an availability exception one hour off when the window is in
the evening on the day of a time change. The stored data is correct. Only the
read is wrong.

`availability_exceptions` stores `start_time` and `end_time` as UTC clocks.
The UI reader `utcTimeToLocalTime(stored, tz, date)` in
`src/lib/availabilityTimeUtils.ts` anchors the UTC clock to the exception
date. For an evening window, the real UTC instant is on the next UTC date. The
two dates have different offsets only on a time change day.

Proof with `date-fns-tz` 3, `America/Chicago`:

| Exception | Stored UTC | UI shows | Correct |
|---|---|---|---|
| 2027-03-14, 20:00 | 01:00:00 | 19:00 | 20:00 |
| 2027-11-07, 20:00 | 02:00:00 | 21:00 | 20:00 |
| 2027-03-20, 20:00 | 01:00:00 | 20:00 | 20:00 |

## Where the bug is

- `src/lib/availabilityTimeUtils.ts`: `utcTimeToLocalTime`.
- `src/components/AvailabilityDialog.tsx`,
  `src/components/scheduling/TeamAvailabilityGrid.tsx` and
  `src/components/scheduling/DeleteAvailabilityDialog.tsx` call it.
- `public.check_availability_conflict` in
  `supabase/migrations/20261105120100_availability_conflict_local_time.sql`
  uses the same anchor rule for exceptions.

## Fix

Use the canonical reader of the MCP tool `get_availability`
(`supabase/functions/_shared/mcpAvailabilityTools.ts`):

1. Try the UTC dates D-1, D and D+1 with the stored start clock.
2. Keep the instant whose local date is D. If two match (the 25-hour fall
   day), keep the earliest.
3. The end is the first instant after the start with the stored end clock.

Do not change the storage format.

## Tests

- Add unit tests for the 3 rows above in `tests/unit/`.
- Add pgTAP tests for `check_availability_conflict` on 2027-03-14 and
  2027-11-07.
- The TLA+ counterfactual `specs/tla/availability-writes/AvailabilityWrites_UiReader.cfg` finds the bug. After
  the fix, the UI reader model must pass.

## How to see the problem now

`get_availability` returns `ui_shows` and `display_mismatch: true` for each
exception that the app shows at a different time.

## Source

Design `docs/superpowers/specs/2026-11-28-mcp-availability-tools-design.md`,
section 3.
