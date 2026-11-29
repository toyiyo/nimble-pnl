# Plan: lint to zero with a ratchet

Design: `docs/superpowers/specs/2026-11-29-lint-zero-design.md`
Branches: `chore/lint-any-ratchet` (PR 1), `chore/lint-any-<slice>` (slices),
`chore/lint-any-final` (last PR).

STE-aligned. Stage explicit paths only. Never stage `progress.md`.

## Part A: PR 1, the ratchet (`chore/lint-any-ratchet`)

### Task A1: Test the type-only compare (RED)

- File: `tests/unit/checkTypeOnlyDiff.test.ts`.
- Import `compareSources` from `../../dev-tools/check-type-only-diff.mjs`.
- Cases:
  1. `any` to a real type, `import` to `import type`, a new `interface`: `same`.
  2. A changed literal or a new call: `DIFF`.
  3. `.tsx` with JSX and a type change: `same`.
  4. A new file of types only: `added-types-only`.
  5. A new file with a runtime statement: `added-with-code`.
  6. An `enum` change: `DIFF` (an `enum` emits code).
- Run `npx vitest run tests/unit/checkTypeOnlyDiff.test.ts`. It fails (no module).

### Task A2: Write the tool (GREEN)

- File: `dev-tools/check-type-only-diff.mjs`.
- Export `compareSources(oldSrc, newSrc, filePath)`. Return
  `{ status, oldJs, newJs }`. `oldSrc` is `null` for an added file.
- CLI: `node dev-tools/check-type-only-diff.mjs [--base <ref>]`. Default base:
  `origin/main`. Read `git diff --name-status <base>` for `.ts`/`.tsx`. Print
  one line for each file. Exit 1 when a file is not `same` or
  `added-types-only`.
- esbuild options: see the design.
- Run the test from A1. It passes. Commit.

### Task A3: Pin the suppressions file (RED, then GREEN)

- File: `tests/unit/eslintSuppressions.test.ts`.
- Case 1: when `eslint-suppressions.json` exists, each entry holds only the
  rule `@typescript-eslint/no-explicit-any`. This blocks a `--suppress-all`.
- Case 2: when the file exists, `package.json` `lint` holds
  `--pass-on-unpruned-suppressions`. When the file does not exist, `lint` is
  `eslint .`.
- Generate the file: `npx eslint . --suppress-rule @typescript-eslint/no-explicit-any`.
- Change `package.json:17` to `"lint": "eslint . --pass-on-unpruned-suppressions"`.
- Run `npm run lint`. It exits 0. Run the test. It passes. Commit.

### Task A4: Add the CI job

- File: `.github/workflows/lint.yml`. Job name `ESLint`. See the design for the
  triggers, permissions, and steps.
- Check: the YAML parses with
  `python3 -c "import sys,yaml; yaml.safe_load(open(sys.argv[1]))" .github/workflows/lint.yml`.
  Run the job steps locally (`npm ci`, `npm run lint`). Commit.

### Task A5: Write the docs

- File: `docs/LINT.md`. Sections: what the ratchet does, how to read a lint
  failure, how to prune, how to fix a conflict in `eslint-suppressions.json`,
  and the type-preference order from the design.
- `CLAUDE.md`: one line in "Development Commands" after `npm run lint`.
- Commit.

### Task A6: Prove the gate in CI

1. Push and open the PR. The `ESLint` job passes.
2. Push a test commit that adds `const x: any = 1` to a new file. The job fails.
3. Revert the test commit. The job passes.

## Part B: the slice PRs

### Slices (computed on `99e7a2a`; recompute on the base commit of each slice)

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
Slice 13 waits until PRs 889, 891 and 892 merge or close.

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
2. Get the file list of each open PR (GitHub MCP `pull_request_read`,
   `get_files`). Delete from the slice each file that an open PR changes. Add
   it to the held list.
3. Record the base: `git rev-parse HEAD`. Record the type-check baseline for the
   slice files (see "Gates").
4. Fix the `any` uses. Obey the type-preference order in the design. Add each
   new type import as `import type`. Split the files among at most 3
   sub-agents. Each sub-agent gets a disjoint file list.
5. Run `npx eslint <slice files> --prune-suppressions`.
6. Run the gates. Fix each failure. Commit with explicit paths:
   `refactor(types): replace any in <area> (lint slice N/13)`.
7. Review (see "Workflow adaptations"). Fold the findings. Commit.
8. Push. Open the PR with the GitHub MCP tool. Subscribe to PR activity.
9. Fix CI failures and reply to each review comment (Phase 9d rules).

### Gates (each slice, before push)

1. `npx eslint <slice files>`: 0 errors. No slice file has an entry in
   `eslint-suppressions.json`.
2. `npm run lint`: exit 0.
3. `node dev-tools/check-type-only-diff.mjs`: exit 0.
4. Type check:
   - `src/` slices: `npm run typecheck` exits 0, and `npm run build` exits 0.
   - `tests/` slices: `tsc` with the temporary config (`src` + `tests`). Run it
     on the base commit and on HEAD. For each slice file, HEAD has the same
     count of errors or fewer.
   - `supabase/` slices: `deno check <file>` (Deno 2.9.6 from npm, in the
     scratchpad). Run it on the base commit and on HEAD. For each slice file,
     HEAD has the same count of errors or fewer.
5. `npm run test`: all pass.
6. The PR body lists each new `eslint-disable` comment with its reason.

## Part C: the final PR (`chore/lint-any-final`)

1. Fix the held files and any `any` that came in during the work. Use the same
   gates.
2. Delete `eslint-suppressions.json`.
3. Change `package.json` `lint` back to `"eslint ."`.
4. Update `docs/LINT.md`. Update the test from A3 (it covers both states).
5. `npm run lint` exits 0. The `ESLint` CI job passes.

## Workflow adaptations (the user approves these with the plan)

The skill gives the full contract. These changes apply here, and the PR body
says so.

1. **Phase 4–9 runner.** The phases run in this session with sub-agents. The
   `dev-build-and-ship` workflow is not used. Reason: its Ship, CI and Triage
   phases call `gh pr create` and `gh pr checks --watch`. This cloud session
   permits `gh` only for search. PR work uses the GitHub MCP tools and
   `subscribe_pr_activity`.
2. **Phase 4 (TDD).** PR 1 follows TDD (tasks A1–A3). A slice adds no new
   test. A type-only change has no runtime effect to test. The type-only check
   and the existing tests are the gates.
3. **Phase 5 (UI review).** Skip. No PR changes UI.
4. **Phase 6 (Simplify).** Run for PR 1. Skip for the slices, because a
   simplify pass changes runtime code, which is out of scope.
5. **Phase 7a.** PR 1 and the final PR: all 5 reviewers. A slice: 3 reviewers
   (`maintainability-reviewer`, `sound-logic-reviewer`, `ocr-rules-reviewer`).
   `security-reviewer` and `performance-reviewer` have no runtime change to
   review in a slice.
6. **Phase 7c (CodeRabbit CLI) and Codex.** Neither CLI is installed in this
   container. The skill permits a skip. The CodeRabbit GitHub bot reviews each
   PR, and Phase 9d triages its comments.
7. **Phase 8 (Verify).** Lint, typecheck, unit tests, and build run locally.
   pgTAP and E2E run in CI only: no PR changes SQL, and the slices give the
   same JS output.
8. **Phase 8.5 (QA).** Justified exception for each PR. A slice gives the same
   JS output, and PR 1 changes no runtime code. A browser pass cannot find a
   defect in byte-identical JS. The skill says that a change under `src/` or
   `supabase/` is never an exception. This item needs your explicit approval.
9. **Step 9a.1 (Auto-fix).** The `mcp__ccd_pr__*` tools are not in this
   session. `subscribe_pr_activity` sends CI and comment events here instead.
   I never turn on auto-merge. You merge each PR.
