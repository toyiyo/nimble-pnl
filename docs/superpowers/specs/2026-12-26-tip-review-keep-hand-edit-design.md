# Design: Keep a hand edit on the tip review screen

Date: 2026-12-26

## Problem

A manager changes a tip amount on the review screen. A slow read then ends. The screen deletes the edit and shows no message.

## Current behavior

- `TipReviewScreen` copies `initialShares` over its own state each time the reference changes (`src/components/tips/TipReviewScreen.tsx:56-58`).
- The badge data `previousSplitEmployeeIds` is an input of `resolvedParticipants` (`src/pages/Tips.tsx:529-540`). A late read makes a new object.
- The new object goes through `participants` (`Tips.tsx:542`), `guaranteedParticipants` (`Tips.tsx:609`) and `guaranteedResult` (`Tips.tsx:625`) to `previewShares` (`Tips.tsx:630`). The amounts are equal, but the reference is new.
- "Add them" increases `shareResetKey` and shows a toast: "The shares are calculated again. Review them, then save." (`Tips.tsx:785-794`). The screen mounts again and drops the edit (`Tips.tsx:1206`).
- "Exclude anyway" compares the hours and the people with the values from when the prompt opened. If they changed, it calculates the shares again and shows a toast with the same description (`Tips.tsx:807-820`).
- A save stores `share.hours` in `hours_worked` (`src/hooks/useTipSplits.tsx:105`).
- "Put back" also increases `shareResetKey`, but shows no toast (`Tips.tsx:832-836`). It drops an edit with no message.

The present pattern is: compare the values, calculate again only on a real change, and tell the manager with a toast.

## Decision

Add one pure function, `syncReviewShares`, in `src/utils/tipReviewShares.ts`. `TipReviewScreen` calls it when `initialShares` or `totalTipsCents` changes. An edit exists when the shares on the screen differ from the last calculated shares (people or amounts).

| Case | Result | Toast |
|---|---|---|
| No edit | Use the new shares | No |
| Edit, same people, amounts and total | Keep the edited amounts. Take the other fields (name, hours, role) from the new shares, so a save stores the correct hours | No |
| Edit, and the new shares equal the edited shares | Use the new shares. Nothing is lost | No |
| Edit, same total, people with $0 on the screen leave, and the people who stay have the same hours | Keep the edited amounts of the other people | No |
| Edit, any other change | Use the new shares and close the open amount field | Yes |

The fourth case is "Exclude anyway" (`Tips.tsx:797-833`). The page excludes the person with $0 and saves the edited shares. A toast about a lost edit is wrong there.

Toast text:

- Title: `The tip shares changed`
- Description: `Your edit does not fit the new data. The shares are calculated again. Review them, then save.`

"Put back" no longer increases `shareResetKey`. The person joins the split, so the last row of the table applies.

## Alternatives

1. **Make `resolvedParticipants` stable in `Tips.tsx`.** This fixes one read only. Other reads also make new references. Rejected.
2. **Ask with a dialog (keep the edit, or use the new shares).** The manager can type a new total or new hours on the same page. A dialog takes the focus after the first key. An edit for an old total also cannot be approved, because the remaining amount is not $0. Rejected. The toast is the present pattern.

## Decided trade-offs

- One toast shows for each lost edit. After it, no edit exists, so more keys in the total field show no more toasts.
- Out of scope: an empty total field closes the review (`Tips.tsx:994`), and the edit goes with it. This fault is not new, and it needs a different fix.
- TLA+: not applicable (no concurrent writers).
- No database, RLS or edge function change.

## Tests

- Unit: `tests/unit/tipReviewShares.test.ts` for each row of the table. `tests/unit/TipReviewScreen.handEdit.test.tsx` for the component and the toast.
- E2E: three new tests in `tests/e2e/tip-auto-include.spec.ts`, which has the seed. The first test holds the `tip_splits` request with `split_date=lt` until the edit is complete. The second test changes the total after an edit and expects the toast. The third test does the same with "Put back".
