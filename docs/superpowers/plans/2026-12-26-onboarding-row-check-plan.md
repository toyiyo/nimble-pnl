# Plan: check for one row instead of an exact count

Design: `docs/superpowers/specs/2026-12-26-onboarding-row-check-design.md`.

1. RED: change the mock in `tests/unit/useOnboardingStatus.test.tsx` to return
   rows. Add tests for the count option, the limits, the single `invitations`
   request, and the two rights.
2. GREEN: change `src/hooks/useOnboardingStatus.ts`.
3. Add `tests/e2e/onboarding-status.spec.ts`.
4. Measure the requests on 80,000 rows as an owner and as a chef.
5. Add `count_bank_transactions_for_review` with pgTAP tests, and use it on the
   dashboard.
6. Run the unit tests, the typecheck, the lint, the build, pgTAP and E2E.
7. Run QA on the local stack.
