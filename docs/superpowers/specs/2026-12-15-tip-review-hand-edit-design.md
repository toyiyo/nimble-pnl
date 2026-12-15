# Keep a hand edit on the tip review screen — design

Date: 2026-12-15
Status: approved by the user in chat ("yes, fix the tip bug in a separate PR").

## 1. Problem

A manager can change one tip amount by hand on the "Today's Tip Split"
screen. A background reload of the page data can delete that edit. The
screen then shows the calculated amount again, and no message tells the
manager. If the manager clicks Approve, the split saves the calculated
amounts, not the edited amounts.

The E2E test `tests/e2e/tip-auto-include.spec.ts:143` fails in about 1 of
5 runs on `main` because of this bug. PR #917 found it.

## 2. Root cause (current code)

1. The refresh effect in `src/pages/Tips.tsx:420-456` runs when
   `eligibleEmployees`, `settings`, `punches`, `isResumingDraft`,
   `todayStart` or `todayEnd` changes (dependency list at
   `src/pages/Tips.tsx:456`).
2. The effect calls
   `setHoursByEmployee(prev => mergeManualHours(punchDerived, prev, ...))`
   (`src/pages/Tips.tsx:453-455`).
3. `mergeManualHours` always returns a new object, also when every value
   is equal to `prev` (`src/utils/tipHours.ts:20-32`, line 25 makes the
   new object).
4. The new `hoursByEmployee` object makes a new `numericHours`
   (`src/pages/Tips.tsx:470-476`), a new `guaranteedParticipants`
   (`src/pages/Tips.tsx:609-623`), a new `guaranteedResult`
   (`src/pages/Tips.tsx:625-628`), and so a new `previewShares` array
   (`src/pages/Tips.tsx:630`).
5. That array goes to the review screen as `initialShares`
   (`src/pages/Tips.tsx:1208`).
6. `TipReviewScreen` copies `initialShares` into its local `shares` state
   each time the array identity changes
   (`src/components/tips/TipReviewScreen.tsx:56-58`). This deletes the
   hand edit that `handleAmountChange` wrote
   (`src/components/tips/TipReviewScreen.tsx:66-74`).

The percentage model passes `percentageResult.splitItems`
(`src/pages/Tips.tsx:1208`). That value is React state
(`src/pages/Tips.tsx:321`), so each new result also gives a new array.

"Add them" does not use this path. It changes `shareResetKey`
(`src/pages/Tips.tsx:316-318`), which is the `key` of the review screen
(`src/pages/Tips.tsx:1206`). The screen mounts again and drops the hand
edit on purpose. The fix must keep this behavior.

A related bug is fixed before. Lesson `[2026-06-04]` in `memory/lessons.md:609`
(the `mergeManualHours` entry) protects typed hours. It does not protect
a hand edit of an amount on the review screen.

## 3. Fix

Two changes. Each one alone stops the reported bug. Both together also
stop wasted renders.

### 3.1 `mergeManualHours` keeps the old object when no value changes

- If the merged result has the same keys and the same values as `prev`,
  return `prev`.
- Else return the new object, as now.
- React does not re-render when a state setter gets the same reference.
  So the chain in section 2 does not start.
- The function stays pure. Its other behavior does not change.

### 3.2 `TipReviewScreen` resets only when the share values change

- Make a value key of `initialShares`: `JSON.stringify(initialShares)`.
- Keep the last synced key in state. When the key changes, set `shares`
  to `initialShares` during render (the React "adjust state when a prop
  changes" pattern). Delete the `useEffect` at
  `src/components/tips/TipReviewScreen.tsx:56-58`.
- A new array with equal values keeps the hand edit.
- A real change of the calculated values still resets the shares, as the
  comment at `src/components/tips/TipReviewScreen.tsx:55` intends (for
  example, after the manager changes hours).
- The `key` remount from "Add them" still resets the screen.

## 4. Decided trade-offs

- **A real change still resets a hand edit.** If a new punch changes the
  calculated amounts while the review screen is open, the screen shows
  the new amounts and drops the hand edit. This is the current intended
  behavior. A notice for this case is a separate change.
- **JSON key cost.** A split has fewer than 100 rows. `JSON.stringify` of
  that array per render costs less than 1 ms.

## 5. Tests

- `tests/unit/tipHours.test.ts`: `mergeManualHours` returns the same
  reference when no value changes. It returns a new object when a value
  changes, when a key is added, and when a key is deleted.
- `tests/unit/TipReviewScreen.handEdit.test.tsx`:
  - A hand edit stays after a rerender with a new, equal `initialShares`
    array.
  - A rerender with different amounts resets the shares.
  - A new `key` resets the shares (the "Add them" path).
- E2E: `tests/e2e/tip-auto-include.spec.ts:143` already drives the flow.
  Run it with `--repeat-each` to show that it is stable. A test that
  forces a background reload at one exact moment is not deterministic in
  Playwright, so the unit tests pin the seam.

## 6. TLA+

Not applicable. The bug is a render order in one browser tab. No two
actors write shared database state. The unit tests check the order.

## 7. Out of scope

- The "Draft saved" toast flake in `tests/e2e/tips-complete-flow.spec.ts:91`
  (`TOAST_LIMIT = 1` in `src/hooks/use-toast.ts:5`). It is a test problem,
  not a data problem.
- Any database change.
