# Lint to zero: a ratchet first, then type fixes by slice

Date: 2026-11-29. Status: draft for review. STE-aligned (see `docs/STE100_STYLE.md`).

## Goal

1. `npm run lint` exits 0 on `main`.
2. CI runs lint on each PR.
3. The unit tests and `npm run typecheck` still pass.
4. No change to runtime behavior.

## Facts about the current code

Each fact has a citation or a command with its output.

- The lint script is `"lint": "eslint ."` (`package.json:17`).
- ESLint applies `tseslint.configs.recommended` to `**/*.{ts,tsx}`
  (`eslint.config.js:61-62`). That preset sets
  `@typescript-eslint/no-explicit-any` to `error`. The config does not change it.
- The ESLint version is `v9.32.0` (`npx eslint --version`). Bulk suppressions
  are available: `--suppress-rule`, `--prune-suppressions`,
  `--pass-on-unpruned-suppressions` (`npx eslint --help`).
- On `origin/main` at `99e7a2a` (2026-11-29), `npx eslint .` reports 1481
  errors and 140 warnings. On 2026-11-28 the count was 1480 errors. The count
  grows.
- All 1481 errors come from one rule: `@typescript-eslint/no-explicit-any`.
  They are in 292 files.
- The 140 warnings are 70 `react-hooks/exhaustive-deps`, 69
  `react-refresh/only-export-components`, and 1 unused `eslint-disable`
  directive (`src/pages/InvoiceForm.tsx:98`). Warnings do not change the exit
  code of `eslint`. This design does not change them.
- The CI workflows run no lint step. `.github/workflows/` holds
  `claude-review.yml`, `deploy-supabase.yml`, `pr-comment-response.yml`,
  `tla-model-check.yml`, and `unit-tests.yml`. `grep -n lint` over them finds
  nothing.
- `unit-tests.yml` runs `npm run typecheck` (`.github/workflows/unit-tests.yml:42`)
  and `npm run typecheck:types` (`.github/workflows/unit-tests.yml:49`). It runs
  on `pull_request` to `main` (`.github/workflows/unit-tests.yml:6-7`).
- `npm run typecheck` compiles only `src` (`tsconfig.app.json:29`), with
  `strict: false` (`tsconfig.app.json:25`) and `noImplicitAny: false`
  (`tsconfig.app.json:16`).
- No CI step type-checks `tests/`. `tsconfig.typetest.json` says that the test
  tree "carries 930 pre-existing type errors" and includes only
  `tests/unit/types/**/*.test.ts`.
- No CI step type-checks `supabase/functions/`. `deno check
  ai-execute-tool/index.ts` reports `Found 4 errors.` on `main` today.
- 164 `eslint-disable` comments for `no-explicit-any` exist in `src`,
  `supabase` and `tests` (`grep -rn "eslint-disable.*no-explicit-any"`).
- `.claude/hooks/post-edit-lint.sh:14` runs `npx eslint --fix "$FILE_PATH"`
  after each edit. `dev-tools/refresh-queue.sh:25` runs
  `npm run lint -- --format json`.

### Errors by area (origin/main, 99e7a2a)

| Area | Errors | Files |
|---|---|---|
| `supabase/functions/ai-execute-tool` | 151 | 1 |
| `supabase/functions/_shared` | 89 | 15 |
| `supabase/functions/` (other) | 206 | 57 |
| `src/hooks` | 258 | 64 |
| `src/components` | 92 | 46 |
| `src/pages`, `utils`, `services`, `lib`, `types`, `contexts` | 68 | 30 |
| `tests/unit` | 274 | 40 |
| `tests/e2e` | 310 | 37 |
| `tests/helpers` | 32 | 1 |
| `trigger-bulk-pnl-recalc.ts` (root) | 1 | 1 |

### How the suppressions file behaves (tested on 99e7a2a)

- `npx eslint . --suppress-rule @typescript-eslint/no-explicit-any` writes
  `eslint-suppressions.json`: 292 entries, 1481 total, keys in path order.
  After that, `npx eslint .` exits 0.
- A file with **more** `any` than its count: ESLint reports **all** `any`
  errors in that file and exits 1.
- A **new** file with an `any`: ESLint reports it and exits 1.
- A file with **fewer** `any` than its count: ESLint prints `There are
  suppressions left that do not occur anymore. Consider re-running the command
  with --prune-suppressions.` and exits 2. With
  `--pass-on-unpruned-suppressions`, it exits 0.
- `npx eslint <path> --prune-suppressions` changes only the entries for
  `<path>`. The other 291 entries stay the same.

## Decisions from the user (2026-11-29)

1. **Branches:** one `chore/lint-any-<slice>` branch and one PR for each slice.
2. **CI timing:** the ratchet comes first. The CI lint job lands in PR 1.
3. **Test files:** real types in `tests/` too. No rule relaxation for tests.

## Design

### PR 1: the ratchet (`chore/lint-any-ratchet`)

1. Add `eslint-suppressions.json`. Generate it with
   `npx eslint . --suppress-rule @typescript-eslint/no-explicit-any`.
   It suppresses only that rule. Each other rule stays a hard error.
2. Change the lint script to
   `"lint": "eslint . --pass-on-unpruned-suppressions"`.
   - Reason: about 8 sessions merge code in parallel. Without the flag, a
     session that deletes one `any` gets exit 2 and a confusing message. Its
     Verify phase then fails for a good change.
   - Cost: a stale count lets a file get back up to its old count. The slice
     PRs prune their own files, so the gap stays small. The final PR closes it.
3. Add `.github/workflows/lint.yml`. It is a separate file next to
   `unit-tests.yml`, so it does not conflict with sessions that edit
   `unit-tests.yml`.
   - Triggers: the same as `unit-tests.yml` (`push` to `main`, `develop`,
     `feature/**`; `pull_request` to `main`, `develop`; `workflow_dispatch`).
   - Steps: checkout (no persisted credentials), Node 20 with npm cache,
     `npm ci`, `npm run lint`.
   - Permissions: `contents: read`. `timeout-minutes: 10`.
   - A `pull_request` run uses the merge commit. Thus each open PR gets the
     job and the suppressions file from `main` after PR 1 merges.
4. Add `dev-tools/check-type-only-diff.mjs`. It proves that a diff changes types
   only. Details below.
5. Add `docs/LINT.md`: what the ratchet does, how to read a lint failure, how to
   prune, and how to fix a conflict in `eslint-suppressions.json`. Add one line
   to the "Development Commands" block in `CLAUDE.md` that points to it.

### The type-only check (`dev-tools/check-type-only-diff.mjs`)

- Input: a base ref (default `origin/main`).
- It lists the `.ts` and `.tsx` files that `git diff --name-status <base>`
  shows as changed. That covers commits and the working tree.
- For each modified file, it transforms the base version and the new version
  with esbuild (`loader` from the extension, `jsx: 'preserve'`,
  `format: 'esm'`, `target: 'esnext'`, `legalComments: 'none'`). Then it
  compares the two outputs.
  - esbuild deletes type annotations, `as` casts, `!` assertions, interfaces,
    type aliases, comments, and imports that only types use. A type-only
    change therefore gives the same output.
  - Prototype result: a file that changes `any` to real types, `import` to
    `import type`, and adds an `interface` gives `same: true`.
- An added file passes only when its output is empty (a file of types only).
- A deleted or renamed file fails, with the name in the report.
- Output: one line for each file (`same`, `DIFF`, `added-types-only`,
  `added-with-code`, `deleted`), and a short unified diff for each `DIFF`.
- Exit code: 0 when all files pass, 1 when one or more fail.
- The esbuild dependency is already in `node_modules` (`esbuild` 0.25.0,
  through Vite). No new package.
- A pure function `compareSources(oldSrc, newSrc, filePath)` holds the logic.
  `tests/unit/checkTypeOnlyDiff.test.ts` tests it.

### The slice PRs (`chore/lint-any-<slice>`)

Each slice is one directory, or one half or third of a large directory, with
about 150 errors or fewer. The plan gives the exact file ranges. Each slice:

1. Starts from the latest `origin/main`.
2. Skips each file that an open PR changes. Such a file moves to a later slice.
   On 2026-11-29 this applies to these files (the PR file lists from the
   GitHub API):
   - `supabase/functions/ai-execute-tool/index.ts` (PRs 889, 891, 892)
   - `supabase/functions/ai-chat-stream/index.ts` (PR 892)
   - `src/components/ShiftDialog.tsx` (PR 895)
   - `src/hooks/useOnboardingStatus.ts` and `src/types/scheduling.ts` (PR 888)

   The plan checks the list again before each slice.
3. Changes each `any` to a real type, in this order of preference:
   1. An existing type: the generated `Database` types
      (`src/integrations/supabase/types.ts`), `Tables<'x'>`, an existing
      interface, `SupabaseClient`, Playwright `Page`, a Vitest `Mock`.
   2. No annotation, when TypeScript infers a real type.
   3. A small local `interface` for the fields that the code reads.
   4. `unknown` or `Record<string, unknown>` for open JSON (API payloads,
      `raw_data`), with an `as` cast at the place that reads a field.
   5. `catch (error: any)` becomes `catch (error: unknown)`. Each read of
      `error.message` becomes `(error as Error).message`. This keeps the
      runtime behavior the same. A runtime guard such as `instanceof` is a
      behavior change, so it is out of scope.
   6. Last choice: `// eslint-disable-next-line @typescript-eslint/no-explicit-any -- <reason>`.
      Use it only where no type can be written. The PR body lists each one.
4. Prunes its own entries: `npx eslint <slice paths> --prune-suppressions`.
5. Passes these gates before push:
   - `npx eslint <slice paths>` reports 0 errors, and the slice's files have no
     entries left in `eslint-suppressions.json`.
   - `npm run lint` exits 0.
   - `node dev-tools/check-type-only-diff.mjs` exits 0.
   - The type check does not get worse (see below).
   - `npm run test` passes. For `src/` slices, `npm run build` passes.

#### Type-check gates by area

| Area | Check | Pass rule |
|---|---|---|
| `src/` | `npm run typecheck` | Exits 0. |
| `tests/` | `tsc` with a temporary config that includes `src` and `tests` | For each changed file, the error count is the same or lower than on the base commit. |
| `supabase/functions/` | `deno check <file>` with Deno 2.9.6 from npm (in the scratchpad, not in the repo) | For each changed entry point, the error count is the same or lower than on the base commit. |

The `tests/` and `supabase/` checks are local gates. A CI job for them is out
of scope (see "Out of scope").

### The final PR (`chore/lint-any-final`)

1. Fix any `any` that other sessions added during the work.
2. Delete `eslint-suppressions.json`.
3. Change the lint script back to `"lint": "eslint ."`.
4. Update `docs/LINT.md`.
5. Result: `npm run lint` exits 0 with no suppressions, and the CI job blocks
   each new `any`.

## Merge conflicts

- Slices change different source files. The only shared file is
  `eslint-suppressions.json`.
- Git marks a conflict when two branches change adjacent lines. Two slices
  whose blocks touch in the sorted file can conflict.
- The fix is mechanical: take `main`'s copy of the file, then run
  `npx eslint <slice paths> --prune-suppressions`. A prune only lowers counts
  or deletes entries. It never adds one. `docs/LINT.md` gives the steps.
- Maximum 3 slice PRs open at the same time. Pick slices whose blocks are not
  adjacent in the file.

## Workflow and test notes

- The slices change types only, and the type-only check proves that the JS
  output is the same. A new unit test cannot detect a change that the
  runtime cannot see. The existing unit tests stay the regression net.
- The E2E gate: justified exception for the slices (the JS output is the same).
  CI runs the E2E suite on each PR.
- The QA gate (Phase 8.5) and the plan adaptations are in the plan. The user
  approves them with the plan.

## Out of scope

- The 140 warnings.
- A CI type check for `tests/` or `supabase/functions/`.
- `strict: true` or `noImplicitAny: true` in `tsconfig.app.json`.
- Runtime guards that change behavior (for example `instanceof Error`).
- The 164 existing `eslint-disable` comments for `no-explicit-any`.

## Decided trade-offs

- `--pass-on-unpruned-suppressions` during the work: a small gap in the ratchet
  in exchange for no false failures in other sessions. The final PR deletes
  the flag.
- `(error as Error).message` keeps behavior the same. It does not make the
  code safer for a thrown non-`Error` value. That is a separate change.
