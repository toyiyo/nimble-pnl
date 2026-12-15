# Keep a hand edit on the tip review screen — plan

Design: `docs/superpowers/specs/2026-12-15-tip-review-hand-edit-design.md`
Branch: `claude/tip-review-hand-edit-1797311721` (from `origin/main` 18d952b)
Worktree: `.claude/worktrees/tip-review-hand-edit`

## Rules

- Use TDD: write the failing test first, see it fail, then write the code.
- Stage explicit paths only. Never stage `supabase/config.toml`, `.env.local`
  or `progress.md`.
- Change no file outside the list in each task.
- No database change. No migration.

## Task 1 — `mergeManualHours` keeps the old object when no value changes

Files: `src/utils/tipHours.ts`, `tests/unit/tipHours.test.ts`.

1. RED: add tests to `tests/unit/tipHours.test.ts`:
   - The result is the same reference as `prev` (`toBe(prev)`) when the
     merged keys and values equal `prev`. Use a manual entry and an auto
     entry.
   - The result is a new object when a punch value changes.
   - The result is a new object when `punchDerived` adds a key.
   - The result is a new object when `prev` has a key that the merge does
     not keep.
2. Run `npx vitest run tests/unit/tipHours.test.ts`. The first test fails.
3. GREEN: after the merge loop in `mergeManualHours`, compare key counts
   and each value with `prev`. Return `prev` when all are equal.
4. Run the test file again. All tests pass.
5. Change the function doc comment to say that it returns `prev` when no
   value changes, so React skips the render.
6. Commit: `fix(tips): keep the hours object when no hour changes`.

## Task 2 — `TipReviewScreen` resets only when the share values change

Files: `src/components/tips/TipReviewScreen.tsx`,
`tests/unit/TipReviewScreen.handEdit.test.tsx` (new).

1. RED: write `tests/unit/TipReviewScreen.handEdit.test.tsx` with
   `@testing-library/react` (copy the setup of
   `tests/unit/TipReviewScreen.saveState.test.tsx`). Two shares, total
   10000 cents, 5000 each.
   - Click "Edit tip amount for <name>", type `0` into the input, press
     Enter. Rerender with a NEW array that has equal values. The button
     still shows `$0.00`.
   - After the same edit, rerender with different amounts. The button
     shows the new amount.
   - After the same edit, rerender with a new `key`. The button shows the
     original amount.
   - Click Approve after the equal-values rerender. `onApprove` gets the
     edited shares.
2. Run the test file. The equal-values tests fail.
3. GREEN: in `TipReviewScreen.tsx`:
   - Compute `const sharesKey = JSON.stringify(initialShares);`.
   - Add `const [syncedSharesKey, setSyncedSharesKey] = useState(sharesKey);`.
   - In the render body: if `sharesKey !== syncedSharesKey`, call
     `setSyncedSharesKey(sharesKey)` and `setShares(initialShares)`.
   - Delete the `useEffect` that calls `setShares(initialShares)`. Delete
     the `useEffect` import if nothing else uses it.
   - Change the comment to say why the key is a value key.
4. Run the new test file and the other `tests/unit/TipReviewScreen*.test.tsx`
   files. All pass.
5. Run `npx eslint` on the two changed files. No new error.
6. Commit: `fix(tips): keep a hand edit when the review shares do not change`.

## Task 3 — E2E check

Files: none changed.

1. Run `npx playwright test tests/e2e/tip-auto-include.spec.ts --repeat-each=5 --trace off --reporter=line`.
2. Run `npx playwright test tests/e2e/tips-flow.spec.ts tests/e2e/tip-sharing.spec.ts --trace off --reporter=line`
   if the files exist.
3. Record the results in `progress.md`. If a run fails, read the error
   before you change any test.

## E2E gate

Covered by `tests/e2e/tip-auto-include.spec.ts:143`, which edits Bob to
$0, clicks Approve, and expects the "Add them" dialog. The unit tests pin
the rerender order, which Playwright cannot force at one exact moment.
