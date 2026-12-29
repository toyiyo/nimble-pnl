# Keep a hand edit on the tip review screen — design

> **Note (2026-12-26):** PR #929 fixed the same bug on main with a different
> design (`syncReviewShares` and a message when a change drops the edit). The
> merge of main into PR #918 keeps the #929 component. PR #918 now adds only
> tests and the E2E change. The `valueKey` design below is not in the code.

Date: 2026-12-15
Status: approved by the user in chat ("yes, fix the tip bug in a separate PR").
Phase 2.5 review: the findings and decisions are in section 8.

## 1. Problem

A manager can change one tip amount by hand on the "Today's Tip Split"
screen. A background reload of the page data can delete that edit. The
screen then shows the calculated amount again, and no message tells the
manager. If the manager clicks Approve, the split saves the calculated
amounts, not the edited amounts.

The E2E test `tests/e2e/tip-auto-include.spec.ts:143` fails sometimes
because of this bug. The Verify step of PR #917 saw it fail in local runs
on that branch and on `main` 18d952b. The PR #917 body lists it under
"Known pre-existing flake".

## 2. Root cause (current code)

`TipReviewScreen` copies `initialShares` into its local `shares` state
each time the array identity changes
(`src/components/tips/TipReviewScreen.tsx:56-58`). This deletes the hand
edit that `handleAmountChange` wrote
(`src/components/tips/TipReviewScreen.tsx:67-75`).

The parent passes `previewShares` as `initialShares`
(`src/pages/Tips.tsx:1208`). `previewShares` is `guaranteedResult.shares`
(`src/pages/Tips.tsx:630`). Many page events make a new array with equal
values:

1. The refresh effect (`src/pages/Tips.tsx:420-456`) calls
   `setHoursByEmployee(prev => mergeManualHours(...))`
   (`src/pages/Tips.tsx:453-455`). `mergeManualHours` always returns a new
   object (`src/utils/tipHours.ts:25`).
2. The punch effect always returns a new hours object
   (`src/pages/Tips.tsx:399-410`). It runs on each new `punches` reference
   (`src/pages/Tips.tsx:418`).
3. When the settings have no `enabled_employee_ids`, an effect always sets
   a new `Set` of employee ids (`src/pages/Tips.tsx:420-422`). A new
   restaurant, as in the E2E test, has this case.
4. When the previous-split query loads, `previousSplitEmployeeIds` and
   `isPreviousLoading` change (`src/pages/Tips.tsx:537-539`).

Each event makes a new `resolvedParticipants` or `numericHours`, then a new
`participants` (`src/pages/Tips.tsx:542-545`), `guaranteedParticipants`
(`src/pages/Tips.tsx:609-623`), `guaranteedResult`
(`src/pages/Tips.tsx:625-628`) and `previewShares`. So a fix in one parent
path does not stop the bug. The fix must be in the screen.

The percentage model passes `percentageResult.splitItems`
(`src/pages/Tips.tsx:1208`). That state changes only on a "Calculate"
click (`src/pages/Tips.tsx:1483`) and after a save (`src/pages/Tips.tsx:917`,
`src/pages/Tips.tsx:950`), so it has no background trigger. A resumed draft
in percentage mode uses `previewShares`. The screen fix covers both.

"Add them" does not use this path. It changes `shareResetKey`
(`src/pages/Tips.tsx:316-318`), which is the `key` of the review screen
(`src/pages/Tips.tsx:1206`). The screen mounts again and drops the hand
edit on purpose. The fix must keep this behavior.

An earlier change fixed a related bug. Lesson `[2026-06-04]` in
`memory/lessons.md:609` protects typed hours. It does not protect a hand
edit of an amount on the review screen.

## 3. Fix

Change only `src/components/tips/TipReviewScreen.tsx`. Reset the local
shares only when the share VALUES change:

```ts
const valueKey = JSON.stringify(initialShares);
const [syncedKey, setSyncedKey] = useState(valueKey);
if (valueKey !== syncedKey) {
  setSyncedKey(valueKey);
  setShares(initialShares);
}
```

- Delete the `useEffect` at `src/components/tips/TipReviewScreen.tsx:56-58`.
- `syncedKey` starts from the mount value, so a `key` remount ("Add them")
  starts from the new `initialShares`.
- React 18 allows a guarded `setState` of the component's own state
  during render. React renders again one time, and the guard stops a loop.
  The repo's `eslint-plugin-react-hooks` 5.2.0 has no rule against it.
- Do not keep the key in a ref that changes during render. React can
  discard a render.
- Do not use `useResetOnChange` (`src/hooks/useResetOnChange.ts:15-19`).
  It compares with `Object.is` and resets in an effect, so it has the same
  identity bug.
- A real change of the calculated values still resets the shares, as the
  comment at `src/components/tips/TipReviewScreen.tsx:55` intends (for
  example, after the manager changes hours).

## 4. Decided trade-offs

- **A real change still resets a hand edit.** If a new punch changes the
  calculated amounts while the review screen is open, the screen shows
  the new amounts and drops the hand edit. This is the current intended
  behavior. An `aria-live` notice for this case is a separate change.
- **No parent change.** A change to `mergeManualHours` and the effects
  would save some renders, but it does not fix the bug alone. It stays
  out of this PR to keep it small.
- **JSON key cost.** A split has fewer than 100 rows. `JSON.stringify` of
  that array per render costs less than 1 ms. `TipShare` comes from one
  allocator, so the key order is stable.

## 5. Tests

- `tests/unit/TipReviewScreen.handEdit.test.tsx` (new):
  - A hand edit stays after a rerender with a new array of equal values.
  - Approve after that rerender sends the edited amounts to `onApprove`.
  - A rerender with different amounts resets the shares.
  - Sequence: a real change resets; a new hand edit; a rerender with an
    equal array; the new hand edit stays. This proves that `syncedKey`
    updates.
  - A new `key` resets the shares (the "Add them" path).
- Page test, in the harness of `tests/unit/Tips.reviewParticipants.test.tsx`
  (mocked hooks with module-level arrays, lines 25-47): open the review,
  make a hand edit, make the mocked `useTimePunches` return a new array
  with equal values, rerender, and check that the edit stays. This test
  must fail without the fix.
- E2E `tests/e2e/tip-auto-include.spec.ts:143`:
  - Before the hand edit (line 149), wait until Bob's button shows
    `$50.00`. This makes sure that the shares are final before the edit.
  - Run the spec with `--repeat-each=20`. Pass rule: 0 failures.

## 6. TLA+

Not applicable. The bug is a render order in one browser tab. No two
actors write shared database state. The unit tests check the order.

## 7. Out of scope

- The "Draft saved" toast flake in `tests/e2e/tips-complete-flow.spec.ts:91`
  (`TOAST_LIMIT = 1` in `src/hooks/use-toast.ts:5`). It is a test problem,
  not a data problem.
- Any database change.

## 8. Phase 2.5 review findings

| Severity | Finding | Decision |
|---|---|---|
| critical | The `mergeManualHours` change alone does not stop the bug; other paths make new arrays | Fixed: the parent change is deleted; section 2 lists all paths |
| major | The E2E edit does not wait for the final shares; no repeat rule | Fixed: wait for `$50.00`; `--repeat-each=20`, 0 failures |
| major | No test of the page chain | Fixed: page test added |
| minor | The percentage path has no background trigger | Fixed: section 2 says this |
| minor | `handleAmountChange` line range | Fixed: 67-75 |
| minor | Uncited failure rate | Fixed: the rate is deleted; cites PR #917 |
| minor | The initial value of the synced key | Fixed: exact pattern in section 3 |
| minor | Assert `onApprove` and a sequence test | Fixed: section 5 |
