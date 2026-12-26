# Tip review hand edit: implementation plan

Spec: `docs/superpowers/specs/2026-12-26-tip-review-keep-hand-edit-design.md`

**Goal:** Keep a hand edit when fresh data has equal values. Show a toast when a real change drops the edit.

**Tech stack:** React 18, TypeScript, Vitest, Playwright.

- [ ] **Task 1: E2E test first.** Write `tests/e2e/tip-review-hand-edit.spec.ts` with the held read. Move the shared seed of `tip-auto-include.spec.ts` to `tests/helpers/tip-review.ts`. Do not change the assertions of the present tests. Run the new tests and see them fail.
- [ ] **Task 2: Component and unit tests first.** Write `tests/unit/tipReviewShares.test.ts` and `tests/unit/TipReviewScreen.handEdit.test.tsx`. See them fail.
- [ ] **Task 3: Fix.** Add `src/utils/tipReviewShares.ts`. Call it from the effect in `src/components/tips/TipReviewScreen.tsx`. See all tests pass.
- [ ] **Task 4: Check.** Run the unit suite, typecheck, lint, build and the tip E2E specs. Do QA in Chromium.
- [ ] **Task 5: Ship.** Open a pull request. Do not merge it.
