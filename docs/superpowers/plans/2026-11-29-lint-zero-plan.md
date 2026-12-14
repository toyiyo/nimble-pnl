# Plan: lint to zero with a ratchet

Design: `docs/superpowers/specs/2026-11-29-lint-zero-design.md`
Branches: `chore/lint-any-ratchet` (PR 1), `chore/lint-any-<slice>` (slices),
`chore/lint-any-final` (last PR).

STE-aligned. Stage explicit paths only. Never stage `progress.md`.

## Part A: PR 1, the ratchet (`chore/lint-any-ratchet`)

Rebase the branch on the latest `origin/main` before task A5.

### Task A1: Type-only compare (RED, then GREEN)

- Test first: `tests/unit/checkTypeOnlyDiff.test.ts`. Import
  `compareSources` from `../../dev-tools/check-type-only-diff.mjs`.
- Cases:
  1. `any` to a real type, `import` to `import type`, a new `interface`: `same`.
  2. A changed literal or a new call: `DIFF`.
  3. `.tsx`: a type change and a deleted JSX comment child: `same`.
  4. A new file of types only: `added-types-only`.
  5. A new file with a runtime statement: `added-with-code`.
  6. `import { X }` changed to `import { type X }` from a new path:
     `graph-changed`.
  7. `vi.mocked(fn)` added: `DIFF`.
  8. A syntax error: `parse-error`.
- Run the test. It fails (no module).
- Write `dev-tools/check-type-only-diff.mjs`: `compareSources` plus the CLI
  from the design (merge base, untracked files, allowlist, Oxc and SWC).
- Run the test. It passes. Run the CLI on the branch.
- Commit.

### Task A2: Suppressions guard (RED, then GREEN)

- Test first: `tests/unit/checkLintSuppressions.test.ts`. Import
  `compareSuppressions` from `../../dev-tools/check-lint-suppressions.mjs`.
- Cases:
  1. A count goes down: pass.
  2. A count goes up: fail.
  3. A new key: fail.
  4. A rename with the same count: pass.
  5. A second rule: fail.
  6. No base file: pass.
  7. No head file: pass.
- Write the tool and its CLI (`--base <ref>`, default the merge base with
  `origin/main`). Run the test. It passes.
- Commit.

### Task A3: Diagnostics diff (RED, then GREEN)

- Test first: `tests/unit/typeDiagnosticsDiff.test.ts`. Import
  `parseOutput` and `diffDiagnostics` from
  `../../dev-tools/type-diagnostics-diff.mjs`. `parseOutput(text).diagnostics`
  holds the parsed diagnostics.
- Cases:
  1. `tsc` lines (`file(1,2): error TS2339: ...`).
  2. `deno check` blocks (`TS2345 [ERROR]: ...` and
     `at file:///...:3957:67`, with color codes).
  3. A moved line is not new.
  4. A new diagnostic fails.
  5. A fixed diagnostic does not hide a new one.
- Write the tool and its CLI (`<base.txt> <head.txt>`). Run the test. It
  passes.
- Commit.

### Task A4: Ratchet state (RED, then GREEN)

- Test first: `tests/unit/eslintSuppressions.test.ts` (see the design, PR 1
  item 9). Run it. It fails.
- Add the 4 global ignores to `eslint.config.js:59`.
- Make `eslint-suppressions.json` on the rebased branch:
  `npx eslint . --suppress-rule @typescript-eslint/no-explicit-any`.
- Change `package.json:17` to `"lint": "eslint . --pass-on-unpruned-suppressions"`.
- Run `npm run lint` (exit 0) and the test (pass). Commit.

### Task A5: CI job

- File: `.github/workflows/lint.yml`. See the design, PR 1 item 5.
- Check: `python3 -c "import sys,yaml; yaml.safe_load(open(sys.argv[1]))" .github/workflows/lint.yml`.
  Run the job commands locally. Commit.

### Task A6: Docs

- `docs/LINT.md` (see the design, PR 1 item 8).
- `CLAUDE.md`: one line after `npm run lint` in "Development Commands".
- Commit.

### Task A7: Review and check

- Phase 6 simplify on the 3 tools. Phase 7a: all 5 reviewers. Fold findings.
- Phase 8: `npm run lint`, `npm run typecheck`, `npm run typecheck:types`,
  `npm run test`, `npm run build`.

### Task A8: Prove the gate in CI

1. Push and open the PR. The `ESLint` job passes.
2. Push a test commit that adds `const x: any = 1` to a new file. The job
   fails.
3. Revert the test commit. The job passes.

## Part B: the slice PRs

### Slices

The counts come from `99e7a2a`. Compute them again on the base commit of each
slice.

| # | Branch suffix | Errors | Files | First file .. last file |
|---|---|---|---|---|
| 1 | `tests-e2e-1` | 143 | 16 | `tests/helpers/e2e-supabase.ts`, `tests/e2e/a*` .. `overnight-shift-hours.spec.ts` |
| 2 | `tests-e2e-2` | 106 | 11 | `tests/e2e/planner-allocation-overlay.spec.ts` .. `scheduling-conflicts.spec.ts` |
| 3 | `tests-e2e-3` | 93 | 11 | `tests/e2e/sensitive-data-flags.spec.ts` .. `tips-flow.spec.ts` |
| 4 | `tests-unit-1` | 143 | 30 | `tests/unit/AssetDialog.test.tsx` .. `usePayroll.test.ts` |
| 5 | `tests-unit-2` | 131 | 10 | `tests/unit/useRevenueBreakdown.passThrough.test.ts` .. `useUnifiedSales.keepPreviousData.test.ts` |
| 6 | `src-hooks-1` | 138 | 37 | `src/hooks/adapters/*` .. `src/hooks/usePrepRecipes.tsx` |
| 7 | `src-hooks-2` | 118 | 26 | `src/hooks/useProductSuppliers.tsx` .. `useUnifiedSales.tsx` |
| 8 | `src-components` | 92 | 46 | `src/components/**`, `src/contexts/**` |
| 9 | `src-other` | 66 | 29 | `src/lib`, `pages`, `services`, `types`, `utils`, `trigger-bulk-pnl-recalc.ts` |
| 10 | `functions-shared` | 89 | 15 | `supabase/functions/_shared/**` |
| 11 | `functions-1` | 102 | 24 | `supabase/functions/accept-invitation` .. `shift4-webhooks` |
| 12 | `functions-2` | 101 | 32 | `supabase/functions/sling-test-connection` .. `validate-invitation` |
| 13 | `functions-ai-execute-tool` | 151 | 1 | `supabase/functions/ai-execute-tool/index.ts` |

Files held for the final PR (an open PR changes them on 2026-11-29):
`src/components/ShiftDialog.tsx` (1), `src/hooks/useOnboardingStatus.ts` (2),
`src/types/scheduling.ts` (2), `supabase/functions/ai-chat-stream/index.ts` (3).
Slice 13 waits until PRs 888, 889, 891 and 892 merge or close.

Total: 1473 in slices, 8 held, 1481.

### Order and open PR limit

- Maximum 3 slice PRs open at the same time.
- Start order: 8, 11, 4, then 9, 1, 6, then 12, 2, 7, then 5, 3, 10, then 13.
- Each group of 3 holds blocks that are not adjacent in `eslint-suppressions.json`.
- Start a new slice when one open slice merges.

### The procedure for each slice

1. `git fetch origin main`. Create the worktree
   `.claude/worktrees/lint-any-<slice>` on a new branch from `origin/main`.
   Run `npm ci`.
2. Get the file list of each open PR
   (`gh api repos/toyiyo/nimble-pnl/pulls/<n>/files`). Delete from the slice
   each file that an open PR changes. Add it to the held list.
3. Record the base: `git merge-base origin/main HEAD` (the `<base>` of
   `docs/LINT.md`).
4. Split the files among at most 3 sub-agents. Each sub-agent gets a
   disjoint file list and the rules from `docs/LINT.md`.
5. Fix the `any` uses. Obey the rules and the type-preference order for the
   area.
6. Run each step in `docs/LINT.md`, "Checks for a lint slice". Step 1 there
   is the prune. Fix each failure.
7. Commit with explicit paths:
   `refactor(types): replace any in <area> (lint slice N/13)`.
8. Review (see "Workflow adaptations"). Fold the findings. Commit.
9. Push. Open the PR with `gh api` (REST). Subscribe to PR activity.
10. Fix the CI failures. Reply to each review comment (Phase 9d rules).
11. For a `supabase/` slice: after the merge, check the "Deploy Supabase" run.

## Part C: the final PR (`chore/lint-any-final`)

1. Fix the held files and each `any` that came in during the work. Use the
   same gates.
2. Delete `eslint-suppressions.json`.
3. Change `package.json` `lint` back to `"eslint ."`.
4. Update `docs/LINT.md`. The test from A4 covers both states.
5. `npm run lint` exits 0. The `ESLint` CI job passes.

## Workflow adaptations (the user approves these with the plan)

The skill gives the full contract. These changes apply here, and each PR body
says so.

1. **Phase 4–9 runner.** The phases run in this session with sub-agents.
   This session does not use the `dev-build-and-ship` workflow. Reason: its
   Ship, CI and Triage phases call `gh pr create` and `gh pr checks --watch`.
   This cloud session lets `gh api` (REST) run, but not the `gh pr` commands.
   PR work uses `gh api` and `subscribe_pr_activity`.
2. **Phase 4 (TDD).** PR 1 follows TDD (tasks A1–A4). A slice adds no new
   test. A type-only change has no runtime effect to test. The type-only check,
   the diagnostics diff and the existing tests are the gates.
3. **Phase 5 (UI review).** Skip. No PR changes UI.
4. **Phase 6 (Simplify).** Run for PR 1. Skip for the slices, because a
   simplify pass changes runtime code, which is out of scope.
5. **Phase 7a.** PR 1 and the final PR: all 5 reviewers. A slice: 3 reviewers
   (`maintainability-reviewer`, `sound-logic-reviewer`, `ocr-rules-reviewer`).
   `security-reviewer` and `performance-reviewer` have no runtime change to
   review in a slice.
6. **Phase 7c (CodeRabbit CLI) and Codex.** This container does not have
   either CLI. The skill lets the phase skip them. The CodeRabbit GitHub bot reviews each
   PR, and Phase 9d triages its comments.
7. **Phase 8 (Verify).** Lint, typecheck, unit tests, and build run locally.
   pgTAP and E2E run in CI only. No PR changes SQL. The slices give the same
   transpiler output.
8. **Phase 8.5 (QA).** Justified exception for each PR. A slice gives the same
   transpiler output, and PR 1 changes no runtime code. A browser pass cannot
   find a defect in the same emitted code. The skill says that a change under
   `src/` or `supabase/` is never an exception. This item needs your explicit
   approval.
9. **Step 9a.1 (Auto-fix).** The `mcp__ccd_pr__*` tools are not in this
   session. `subscribe_pr_activity` sends CI and comment events here instead.
   I never turn on auto-merge. You merge each PR.
