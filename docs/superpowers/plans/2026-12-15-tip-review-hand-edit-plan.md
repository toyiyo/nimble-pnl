# Keep a hand edit on the tip review screen — plan

Design: `docs/superpowers/specs/2026-12-15-tip-review-hand-edit-design.md`
Branch: `claude/tip-review-hand-edit-1797311721` (from `origin/main` 18d952b)
Worktree: `.claude/worktrees/tip-review-hand-edit`

## Rules

- Use TDD: write the failing test first, see it fail, then write the code.
- Stage explicit paths only. Never stage `supabase/config.toml`, `.env.local`,
  `package-lock.json` or `progress.md`.
- Change no file outside the list in each task.
- No database change. No migration. Do not change `src/pages/Tips.tsx` or
  `src/utils/tipHours.ts` (design section 4).

## Task 1 — `TipReviewScreen` resets only when the share values change

Files: `src/components/tips/TipReviewScreen.tsx`,
`tests/unit/TipReviewScreen.handEdit.test.tsx` (new).

1. RED: write `tests/unit/TipReviewScreen.handEdit.test.tsx` with
   `@testing-library/react` and `@testing-library/user-event`. Copy the
   setup of `tests/unit/TipReviewScreen.saveState.test.tsx`. Use two
   shares, total 10000 cents, 5000 each.
   - Hand edit: click "Edit tip amount for <name>", type `0` into the
     input, press Enter. Rerender with a NEW array with equal values. The
     button still shows `$0.00`.
   - After the same steps, click "Approve tips". `onApprove` gets the
     edited amounts (0 and 10000).
   - After a hand edit, rerender with different amounts. The buttons show
     the new amounts.
   - Sequence: rerender with different amounts; make a new hand edit;
     rerender with a new array equal to the second amounts; the new hand
     edit stays.
   - After a hand edit, rerender with a new `key` and equal values. The
     buttons show the original amounts.
2. Run `npx vitest run tests/unit/TipReviewScreen.handEdit.test.tsx`. The
   equal-values tests and the Approve test fail. The others pass.
3. GREEN: in `TipReviewScreen.tsx`, use the exact pattern of design
   section 3:
   ```ts
   const valueKey = JSON.stringify(initialShares);
   const [syncedKey, setSyncedKey] = useState(valueKey);
   if (valueKey !== syncedKey) {
     setSyncedKey(valueKey);
     setShares(initialShares);
   }
   ```
   - Delete the `useEffect` that calls `setShares(initialShares)`.
   - Delete `useEffect` from the import if nothing else uses it.
   - Change the comment above the block to say why the key holds values
     and not the array identity.
4. Run the new test file and all `tests/unit/TipReviewScreen*.test.tsx`
   files. All pass.
5. Run `npx eslint` on the two files. No new error.
6. Commit: `fix(tips): keep a hand edit when the review shares do not change`.

## Task 2 — page test of the reload chain

Files: `tests/unit/Tips.reviewHandEdit.test.tsx` (new). Do not change
`tests/unit/Tips.reviewParticipants.test.tsx`.

1. Copy the mock harness of `tests/unit/Tips.reviewParticipants.test.tsx`.
   Make the `useTimePunches` mock read its array from a mutable variable,
   so the test can give a new array with equal values.
2. Open the review screen as that test does. Make a hand edit of one
   amount. Set the punch variable to a new empty array (`[]`, a new
   reference), and rerender the page.
3. Check that the edited amount stays.
4. Prove RED: stash the Task 1 change in a temporary WIP commit or with
   `git stash push -m tip-red-<ts>` on the one file, run the test, and see
   it fail. Restore the change (apply by SHA, then drop the entry). If the
   page test cannot fail without the fix, record the reason in
   `progress.md` and pick a trigger that does (for example a new
   `useEmployees` array with equal values).
5. Run the new file and `tests/unit/Tips.reviewParticipants.test.tsx`.
   Both pass.
6. Commit: `test(tips): pin the hand edit across a page reload`.

## Task 3 — E2E: wait for the final shares

Files: `tests/e2e/tip-auto-include.spec.ts`.

1. In the test at line 143, before the click on "Edit tip amount for Bob
   Newhire", add:
   `await expect(page.getByRole('button', { name: 'Edit tip amount for Bob Newhire' })).toHaveText('$50.00');`
2. Start the app on local Supabase. Run
   `npx playwright test tests/e2e/tip-auto-include.spec.ts --repeat-each=20 --trace off --reporter=line`.
   Pass rule: 0 failures.
3. Run `npx playwright test tests/e2e/tips-flow.spec.ts tests/e2e/tip-sharing.spec.ts tests/e2e/tip-split-reopen.spec.ts --trace off --reporter=line`.
   All pass.
4. Stop every server that you start.
5. Commit: `test(tips): wait for the final shares before the hand edit`.

## E2E gate

Covered by `tests/e2e/tip-auto-include.spec.ts:143`. It edits Bob to $0,
clicks Approve, and expects the "Add them" dialog. The unit and page tests
check the rerender order, which Playwright cannot force at one exact moment.
