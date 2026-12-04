# Lint to zero: a ratchet first, then type fixes by slice

Date: 2026-11-29. Status: approved by the user on 2026-12-01. The design
includes the fixes from the PR 1 review (Phase 7a and 7d).
STE-aligned (see `docs/STE100_STYLE.md`).

## Goal

1. `npm run lint` exits 0 on `main`.
2. CI runs lint on each PR.
3. The unit tests, `npm run typecheck` and `npm run typecheck:types` still pass.
4. The code that the transpilers emit does not change.

## Facts about the current code

Each fact has a citation, a command with its output, or a source.

### Lint

- The lint script is `"lint": "eslint ."` (`package.json:17`).
- ESLint applies `tseslint.configs.recommended` to `**/*.{ts,tsx}`
  (`eslint.config.js:61-62`). That preset sets
  `@typescript-eslint/no-explicit-any` to `error`. The config does not change it.
- The global ignores are only `dist` and `.claude/workflows/**`
  (`eslint.config.js:59`). ESLint 9 does not read `.gitignore`. Thus
  `npm run lint` in the main checkout also lints `.claude/worktrees/**`,
  `coverage/**`, `playwright-report/**` and `test-results/**`
  (`ESLint#isPathIgnored` returns `false` for each).
- The ESLint version is `v9.32.0` (`npx eslint --version`). Bulk suppressions
  are available: `--suppress-rule`, `--prune-suppressions`,
  `--pass-on-unpruned-suppressions` (`npx eslint --help`).
- On `origin/main` at `99e7a2a` (2026-11-29), `npx eslint .` reports 1481
  errors and 140 warnings in 292 files. The task brief gives 1480 errors on
  2026-11-28 at merge base `a5da522`.
- All 1481 errors come from one rule: `@typescript-eslint/no-explicit-any`.
- The 140 warnings are 70 `react-hooks/exhaustive-deps`, 69
  `react-refresh/only-export-components`, and 1 unused `eslint-disable`
  directive (`src/pages/InvoiceForm.tsx:98`). Warnings do not change the exit
  code of `eslint`. This design does not change them.
- 168 `eslint-disable` comments for `no-explicit-any` exist in `src`,
  `supabase` and `tests` (`git grep -n "eslint-disable.*no-explicit-any" 99e7a2a -- src supabase tests | wc -l`).
  Some are whole-file comments, for example `tests/unit/focusPortalClient.test.ts:1`.
- `.claude/hooks/post-edit-lint.sh:14` runs `npx eslint --fix "$FILE_PATH"`
  and ignores the exit code (`|| true`). `dev-tools/refresh-queue.sh:25` runs
  `npm run lint -- --format json`.

### CI

- The CI workflows run no lint step. `.github/workflows/` holds
  `claude-review.yml`, `deploy-supabase.yml`, `pr-comment-response.yml`,
  `tla-model-check.yml`, and `unit-tests.yml`. `grep -n lint` over them finds
  nothing.
- `unit-tests.yml` runs `npm run typecheck` (`.github/workflows/unit-tests.yml:42`)
  and `npm run typecheck:types` (`.github/workflows/unit-tests.yml:49`). It runs
  on `pull_request` to `main` (`.github/workflows/unit-tests.yml:6-7`).
- A `pull_request` workflow runs on the PR events `opened`, `synchronize` and
  `reopened`. A push to `main` does not start it for open PRs.
- `deploy-supabase.yml:3-8` runs on each push to `main` that changes
  `supabase/**`. It runs `supabase db push --include-all` (`:43`) and
  `supabase functions deploy` for all functions (`:49`).
- `gh api repos/toyiyo/nimble-pnl/rules/branches/main` returns `[]`. No ruleset
  makes a check required.

### Type checks

- `npm run typecheck` compiles only `src` (`tsconfig.app.json:29-30`), with
  `strict: false` (`tsconfig.app.json:25`) and `noImplicitAny: false`
  (`tsconfig.app.json:16`). So `useState(null)` and `catch (err)` infer `any`,
  and `no-explicit-any` does not report it.
- The `src` program also compiles 30 files under `supabase/functions/`, most
  of them `_shared/labor/**`
  (`npx tsc -p tsconfig.app.json --listFilesOnly | grep -c /supabase/functions/`).
- CI type-checks only `tests/unit/types/**` in the test tree
  (`tsconfig.typetest.json:17-20`). That file says the test tree "carries 930
  pre-existing type errors".
- No CI step type-checks `supabase/functions/`. With Deno 2.9.6 on
  2026-11-29, `cd supabase/functions && deno check --no-lock */index.ts`
  checks 102 entry points and prints `Found 79 errors.` The count depends on
  the date, because `https://esm.sh/@supabase/supabase-js@2` resolves to the
  latest 2.x (2.119.2 today). There is no `deno.lock`.
- The edge functions use 3 supabase-js specifiers: `@2` (65 lines),
  `@2.57.4` (38) and `@2.45.0` (1)
  (`git grep -h "esm.sh/@supabase/supabase-js@<version>" -- supabase/functions | wc -l`). A `SupabaseClient` type from one specifier
  does not accept a client from another (`deno check` gives `TS2345 ...
  Property 'supabaseUrl' is protected`).
- No file in `supabase/functions/` imports from `src/` (`git grep` count 0).

### Transpilers

- `vite` is 8.2.1. `vite.config.ts:2` uses `@vitejs/plugin-react-swc`.
  - Dev mode transpiles with SWC (`@swc/core` 1.15.47).
  - Build mode transpiles with Oxc (`rolldown` 1.2.4).
  - Vitest uses the Vite 8 default plugin `vite:oxc`.
- Deno transpiles the edge functions. Deno deletes an import whose bindings
  the code uses only as types. But Deno keeps the module in its module graph
  unless the statement is `import type`. A bad path in such an import stops
  `deno run` (`error: Module not found`).
- The repo has 0 `enum`, 0 `namespace`, 0 decorators and 0 `declare` fields.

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
  errors in that file and exits 1
  (`node_modules/eslint/lib/services/suppressions-service.js:171`).
- A **new** file with an `any`: ESLint reports it and exits 1.
- A file with **fewer** `any` than its count: ESLint prints `There are
  suppressions left that do not occur anymore. Consider re-running the command
  with --prune-suppressions.` and exits 2. With
  `--pass-on-unpruned-suppressions`, it exits 0.
- `npx eslint <path> --prune-suppressions` lowers the count for `<path>`. It
  also deletes the entry of each file that is not on disk
  (`suppressions-service.js:115-121`). It changes no other entry.
- The keys are paths relative to the working directory. A renamed file gets
  no suppression.
- `--suppress-rule` and `--suppress-all` write the current count over the old
  one and add new files (`suppressions-service.js:70`). ESLint itself suggests
  them when the file is missing (`node_modules/eslint/lib/cli.js:658`).

## Decisions from the user (2026-11-29)

1. **Branches:** one `chore/lint-any-<slice>` branch and one PR for each slice.
2. **CI order:** the ratchet comes first. PR 1 adds the CI lint job.
3. **Test files:** real types in `tests/` too. No rule relaxation for tests.

The task brief also says: "About 8 sessions work in parallel." On 2026-11-29,
5 PRs from other sessions are open (888, 889, 891, 892, 895).

## Design

### PR 1: the ratchet (`chore/lint-any-ratchet`)

1. **Suppressions file.** Add `eslint-suppressions.json`. Make it with
   `npx eslint . --suppress-rule @typescript-eslint/no-explicit-any`.
   It suppresses only that rule. Each other rule stays a hard error.
2. **Lint script.** Change it to
   `"lint": "eslint . --pass-on-unpruned-suppressions"`.
   - Reason: sessions merge code in parallel. Without the flag, a session that
     deletes one `any` gets exit 2. Its Verify phase then fails for a good
     change.
   - Cost: a stale count lets a file get back up to its old count. The slice
     PRs prune their own files. The final PR deletes the file and the flag.
3. **Ignores.** Add `.claude/worktrees/**`, `coverage/**`,
   `playwright-report/**` and `test-results/**` to the global ignores in
   `eslint.config.js`. Also add the gitignored `.worktrees/**`,
   `dev-tools/qa/**` (QA scratch specs), `marketing/**` and `demo-video/**`.
   Without these ignore paths, `npm run lint` in the main checkout fails when
   one of these folders holds TypeScript.
4. **Suppressions guard.** Add `dev-tools/check-lint-suppressions.mjs`. It
   compares `eslint-suppressions.json` at a base ref with the working tree. It
   fails when:
   - an entry holds a rule other than `@typescript-eslint/no-explicit-any`;
   - the count of a key goes up;
   - a new key appears, except a git rename. A new key passes only when all
     of these are true:
     - git shows a rename from an old key (`git diff --name-status -M`);
     - the PR deletes the old key;
     - the count does not go up.

   A sum rule is not safe. With it, a PR that deletes a file can add the same
   count of `any` to a new file.

   These conditions also block a higher total. Thus the guard has no separate
   check for the total. The guard runs from the repository root.

   The guard passes when the base has no file (PR 1 itself). It also passes
   when the working tree has no file (the final PR). Only a "path not in the
   commit" error from `git show` means "no file". Each other `git show` error
   fails the guard. Invalid JSON at the base fails the guard.

   A pure function `compareSuppressions(base, head, renames)` holds the
   logic, with a unit test. The guard also has a `--left <paths>` mode for
   the slices: it fails when a key under one of the paths is left.
5. **CI job.** Add `.github/workflows/lint.yml`, next to `unit-tests.yml`.
   A separate file does not conflict with sessions that edit `unit-tests.yml`.
   - Name: `Lint`. Job name: `ESLint`.
   - Triggers: the same as `unit-tests.yml` (`push` to `main`, `develop`,
     `feature/**`; `pull_request` to `main`, `develop`; `workflow_dispatch`).
   - `permissions: contents: read`. `timeout-minutes: 10`.
     `concurrency: { group: lint-${{ github.ref }}, cancel-in-progress: true }`.
   - Steps: checkout with `fetch-depth: 2` and no persisted credentials, Node
     20 with npm cache, `npm ci`, `npm run lint`.
   - On `pull_request` only: run the suppressions guard against `HEAD^1`. A
     `pull_request` run checks out the merge commit. Its first parent is the
     base branch tip that GitHub merged with. Depth 2 fetches that parent.
   - On `pull_request` only: print a `::warning::` for each added line that
     holds `eslint-disable` and `no-explicit-any`. The warning does not fail
     the job. The user prefers types, but lets a developer write a disable
     comment with a reason.
6. **Type-only check.** Add `dev-tools/check-type-only-diff.mjs`. Details below.
7. **Diagnostics diff.** Add `dev-tools/type-diagnostics-diff.mjs`. Details
   below. Add `dev-tools/lint-slice-gates.sh` to run the `tsc` and
   `deno check` gates on the base and on the working tree. Its `entries` mode
   calls the guard in `--left` mode. The script:
   - checks the exit status of `tsc` and `deno`, and exits 2 when a checker
     did not run or finish;
   - uses physical paths (`pwd -P`), because the checkers print them;
   - copies each base commit one time for each checkout with `git archive`,
     into a cache (CodeRabbit PR review: a shared copy linked to the
     `node_modules` of another checkout);
   - keeps the base `tsc` output for a base commit, and runs the head `tsc`
     with `--incremental`;
   - stops on a bad base ref or a `_shared` path that is not a file;
   - writes the configs and outputs of each run to its own folder, so that
     two worktrees can run the gates at the same time (Codex PR review).
8. **Docs.** Add `docs/LINT.md`. Add one line to the "Development Commands"
   block in `CLAUDE.md` that points to it. `docs/LINT.md` covers:
   - what the ratchet does and how to read a lint failure;
   - "Never run `--suppress-rule` or `--suppress-all`." The guard fails it;
   - how to prune, and that a prune also deletes entries of missing files;
   - how to rename a file: rename its key and keep the count;
   - how to fix a conflict in `eslint-suppressions.json`;
   - a failed lint on `main` after a merge race: the session that sees it
     first fixes the `any` with a type;
   - the type-preference orders below;
   - that whole-file `eslint-disable` comments are outside the ratchet.
9. **Unit test for the ratchet state.** `tests/unit/eslintSuppressions.test.ts`:
   - When `eslint-suppressions.json` exists, each entry holds only
     `@typescript-eslint/no-explicit-any`, and the `lint` script holds
     `--pass-on-unpruned-suppressions`.
   - When the file does not exist, the `lint` script is `eslint .`.
   - ESLint ignores the 8 new paths and does not ignore `src/App.tsx`.

### The type-only check (`dev-tools/check-type-only-diff.mjs`)

- Base: `git merge-base <ref> HEAD`, with `<ref>` default `origin/main`. Read
  the old version with `git show <merge-base>:<path>`.
- Changed paths: `git diff --name-status <merge-base>` (commits and the work
  tree) plus `git ls-files --others --exclude-standard` (untracked files).
- Allowlist: `.ts`, `.tsx`, `.mts`, `.cts`, `eslint-suppressions.json` and
  `docs/**`. Each other changed path is `not-allowed`. This covers
  `package.json`, `tsconfig*.json`, `deno.json` and `.js` files.
- For each changed TypeScript file, the tool compares base and head with two
  transpilers. Both must give the same output:
  - Oxc (`transform` from `rolldown/experimental`), with
    `jsx: { runtime: 'automatic' }`. This is the build and Vitest path.
  - SWC (`@swc/core`), with `jsx` runtime `automatic` and
    `useDefineForClassFields: true`. This is the dev path, and Deno also uses
    SWC.
  - The transpilers delete types, `as` casts, `!`, interfaces, type-only
    imports and comments (also JSX comment children). Prototype: a file that
    changes `any` to real types, `import` to `import type`, adds an
    `interface`, and deletes a JSX comment child gives `same` with both.
- **Import graph.** For each changed file, the tool also compares the list of
  module specifiers of the statements that are not `import type` or
  `export type` (TypeScript parser, top-level `import` and `export ... from`).
  A specifier in the new list that is not in the old list is
  `graph-changed`. Reason: Deno keeps a module in its graph for
  `import { type X }`. A deleted specifier passes, because the JS compare
  catches a deleted runtime import. An `import` that becomes `import type`
  deletes a specifier. That change must pass.
- An added file passes only when both outputs are empty and it has no runtime
  import (`added-types-only`).
- A deleted TypeScript file is `deleted`. A rename or a copy is `renamed`,
  unless both paths are allowed non-TypeScript paths. The tool checks both
  paths of a rename.
- A git status other than A, M, D, R, C or untracked is `unsupported` (for
  example `T`, a file that became a symlink).
- A transpiler error is `parse-error`.
- A changed bundler annotation (`#__PURE__`, `#__NO_SIDE_EFFECTS__`,
  `@vite-ignore`) is `diff`. The reprint deletes comments. Thus the tool
  compares these annotations on their own.
- The tool reads paths with `git -z`. Thus it does not get quoted paths. It
  runs from the repository root.
- Output: one line for each path. For each `diff`, the first output lines
  that differ.
- Exit code: 0 when each path is `same`, `added-types-only` or allowlisted.
  Else 1.
- Dependencies: `rolldown`, `@swc/core` and `typescript` are already in
  `node_modules` (through Vite, the SWC plugin, and the `typescript` dev
  dependency). No new package. When a module is missing, the tool prints the
  name and exits 1.
- Pure function `compareSources(oldSrc, newSrc, filePath)` holds the logic,
  with a unit test.

### The diagnostics diff (`dev-tools/type-diagnostics-diff.mjs`)

- It parses `tsc` or `deno check` output into a multiset of
  `(file, TS code, message)`. It does not use line numbers, because edits move
  lines. It makes each path under a given root relative, also inside a
  message (for example TS7016).
- It compares a base run with a head run. It fails on each new diagnostic. A
  fixed diagnostic cannot hide a new one.
- It also fails when an output shows that the run did not type-check:
  - a fatal error (a tsc config error, or a deno `error:` line);
  - an error line that no pattern parses;
  - fewer parsed diagnostics than the `Found N` line. (`deno check` can print
    more blocks than its `Found N`, so more is not a problem.)
- Pure functions `parseOutput(text, { roots })` and
  `diffDiagnostics(base, head)` hold the logic, with a unit test.
- The slice runs the commands. The tool only compares two saved outputs.

### The slice PRs (`chore/lint-any-<slice>`)

Each slice is one directory, or one half or third of a large directory, with
about 150 errors or fewer. The plan gives the exact file ranges. Each slice:

1. Starts from the latest `origin/main`.
2. Skips each file that an open PR changes. Such a file moves to the final PR.
   On 2026-11-29 this applies to these files (the PR file lists from the
   GitHub API):
   - `supabase/functions/ai-execute-tool/index.ts` (PRs 888, 889, 891, 892)
   - `supabase/functions/ai-chat-stream/index.ts` (PR 892)
   - `src/components/ShiftDialog.tsx` (PR 895)
   - `src/hooks/useOnboardingStatus.ts` and `src/types/scheduling.ts` (PR 888)

   The plan checks the list again before each slice.
3. Changes each `any` to a real type. It obeys the rules below.
4. Prunes its own entries: `npx eslint <slice paths> --prune-suppressions`.
5. Passes the gates in "Gates for each slice".

#### Rules for all slices

- Add each import for a type as a statement-level `import type`. Never use
  `import { type X }` for a new import.
- Delete an annotation only when TypeScript infers a type that is not `any`.
  The implicit-any gate checks this.
- `catch (error: any)` becomes `catch (error: unknown)`. Keep each read the
  same, with a cast:
  - `error.message` becomes `(error as Error).message`.
  - `error?.message` becomes `(error as Error)?.message`. Keep each `?.`.
  - A property that `Error` does not have uses a local shape, for example
    `(stripeError as { code?: string }).code`.
  - A runtime guard such as `instanceof` is a behavior change. It is out of
    scope.
- Last choice: `// eslint-disable-next-line @typescript-eslint/no-explicit-any -- <reason>`.
  Use it only where you cannot write a type. The PR body lists each one.

#### Type-preference order for `src/` and `tests/`

1. An existing type:
   - The type that the typed client infers for the query
     (`src/integrations/supabase/client.ts:19`). `Tables<'x'>` only for a
     select of the full row. A partial select or a join does not return all
     fields of `Tables<'x'>`.
   - `import type { Database, Tables }`. `types.ts` also exports the runtime
     value `Constants`. Thus never use a plain `import` for types from it.
   - An existing interface in `src/types/` or next to the code.
   - Playwright `Page`, `Locator`, `APIRequestContext`.
2. No annotation, when TypeScript infers a type that is not `any`.
3. A small local `interface` for the fields that the code reads.
4. `unknown` or `Record<string, unknown>` for open JSON (API payloads,
   `raw_data`), with a cast at the place that reads a field.
5. React Query: type the return value of `queryFn`. Do not add
   `useQuery<T>`, because `select` then fails to type-check.
6. Vitest mocks, type-only forms: `vi.fn<typeof fn>()`, `as Mock<typeof fn>`
   (Vitest 4 `Mock` takes one function type), and a typed partial with
   `as unknown as T`. Do not add `vi.mocked()`: it is a runtime call, and the
   type-only check fails on it.

#### Type-preference order for `supabase/functions/`

1. `import type { SupabaseClient }` from the exact specifier that the file
   uses, but only when all callers use that specifier.
2. Else a local structural interface. Make its query results
   `PromiseLike<...>`, not `Promise<...>`. A `Promise` result type rejects a
   real `PostgrestBuilder`.
3. Never `ReturnType<typeof createClient>`. It resolves to
   `SupabaseClient<unknown, ..., never, never, ...>` and adds errors.
4. Never import from outside `supabase/functions/`. This also applies to
   `import type`.
5. Then the general order: a local `interface`, then `unknown` or
   `Record<string, unknown>` with a cast.

#### Gates for each slice

| Area | Check | Pass rule |
|---|---|---|
| All | `npx eslint <slice paths>` | 0 errors. |
| All | `dev-tools/lint-slice-gates.sh entries <slice paths>` | No key under a slice path is left. |
| All | `npm run lint` | Exit 0. |
| All | `node dev-tools/check-type-only-diff.mjs` | Exit 0. |
| All | `node dev-tools/check-lint-suppressions.mjs` | Exit 0. |
| All | `npm run test` | All pass. |
| `src/`, `tests/` | `npm run typecheck` and `npm run typecheck:types` | Exit 0. |
| `src/` | `npm run build` | Exit 0. |
| `src/`, `tests/` | `dev-tools/lint-slice-gates.sh tsc <base>`: `tsc` with a temporary config (`src` + `tests`, `noImplicitAny: true`) on base and head. | `type-diagnostics-diff` finds no new diagnostic. |
| `supabase/` | `dev-tools/lint-slice-gates.sh deno <base> [_shared files]`: `deno check --no-lock */index.ts` plus each changed `_shared` file. Base from `git archive`. One `DENO_DIR`. Head with `--cached-only`. | `type-diagnostics-diff` finds no new diagnostic. |
| `supabase/` files in the `src` program | `npm run typecheck` and `npm run build` | Exit 0. |

### The final PR (`chore/lint-any-final`)

1. Fix the held files and each `any` that came in during the work. Use the
   same gates.
2. Delete `eslint-suppressions.json`.
3. Change the lint script back to `"lint": "eslint ."`.
4. Update `docs/LINT.md` and `tests/unit/eslintSuppressions.test.ts`. The test
   then fails if the file comes back.
5. Result: `npm run lint` exits 0 with no suppressions, and the CI job blocks
   each new `any`.

## Merge conflicts

- Slices change different source files. The only shared file is
  `eslint-suppressions.json`.
- Git marks a conflict when two branches change adjacent lines. Two slices
  whose blocks touch in the sorted file can conflict. A prune can also delete
  the entry of a file that another session deleted.
- Do these steps: take `main`'s copy of the file, then run
  `npx eslint <slice paths> --prune-suppressions`. A prune only lowers counts
  or deletes entries. It never adds one. `docs/LINT.md` gives the steps.
- Maximum 3 slice PRs open at the same time. Pick slices whose blocks are not
  adjacent in the file.

## Deploy and runtime notes

- Each merge that changes `supabase/**` deploys all edge functions to
  production (`deploy-supabase.yml:49`). Other sessions' merges do this too.
- The deploy resolves `supabase-js@2` again each time, with no lock file. So a
  deploy can change runtime behavior when the diff does not. The type-only
  check proves the diff, not the deploy.
- After each merge of a `supabase/` slice, check the "Deploy Supabase" run.
  If it fails, report it to the user.
- The type-only check covers the diff with the two transpilers that build,
  test and serve the app. Playwright uses its own transform for the E2E specs.
  The type-only edits in `tests/e2e` use the same TypeScript syntax. Thus the
  risk is low. CI runs the E2E suite on each PR.

## Limits that need the user

- **Required check.** Make `ESLint` a required status check on `main`, and turn
  on "Require branches to be up to date". Without this, a merge race can make
  the lint on `main` fail (two PRs that each pass alone). This is a repository setting. I
  cannot change it.
- **Open PRs.** After PR 1 merges, an open PR gets the `ESLint` job only after
  its next push. Until then, it can merge a new `any` with no check.

## Out of scope

- The 140 warnings.
- A CI type check for `tests/` or `supabase/functions/`.
- `strict: true` or `noImplicitAny: true` in `tsconfig.app.json`.
- Runtime guards that change behavior (for example `instanceof Error`).
- The 168 existing `eslint-disable` comments for `no-explicit-any`.
- The stale comments "Vitest strips types with esbuild"
  (`unit-tests.yml:37-38`, `:44-45`). Vite 8 uses Oxc.
- A `deno.lock` for the edge functions.

## Decided trade-offs

- `--pass-on-unpruned-suppressions` during the work: a small gap in the ratchet
  in exchange for no false failures in other sessions. The final PR deletes
  the flag.
- `(error as Error).message` keeps behavior the same. It does not make the
  code safer for a thrown non-`Error` value. That is a separate change.
- No new dependencies. `rolldown`, `@swc/core` and `typescript` come from the
  existing tree. If one goes away, the tool fails with a clear message.
- The disable-comment warning in CI does not fail the job. The user prefers
  types, but lets a developer write a disable comment with a reason.
- Two `supabase/functions` slices instead of one, to keep each PR small. Each
  merge deploys all functions. Other sessions' merges do the same each day.

## Review log (Phase 2.5)

- Frontend reviewer: 9 premise findings, 8 major, 8 minor. All accepted. The
  premise fixes are in "Facts". The major fixes are the transpilers, the
  merge base, the allowlist, the suppressions guard, the implicit-any gate,
  the whole-program diagnostics diff, the edge-function import rule, and the
  rename steps. I did not take minor m5 (a stale-count warning step). It
  runs ESLint a second time. The final PR deletes all counts.
- Supabase reviewer: 5 premise findings, 4 major, 4 minor. All accepted. The
  major fixes are the import-graph compare, the full Deno baseline with a
  multiset diff, the edge-function type order, and the deploy notes. Minor
  "pin esbuild": not needed, because the tool no longer uses esbuild.
- PR 1 review, Phase 7a (snapshot `9d1ec4b`):
  - security: no findings;
  - performance: 2 minor;
  - maintainability: 4 major, 15 minor;
  - OCR rules: 1 major, many STE minors;
  - sound logic: 3 major, 11 minor.
- The Phase 7b fixes:
  - 4 more ignore paths;
  - tests for `parseNameStatus`, `classifyPath` and the per-file count check;
  - exact slice commands in `docs/LINT.md` and the gates script;
  - a stricter base read in the guard, and `DIFF` renamed to `diff`;
  - a git rename for each new key in the guard;
  - both paths of a rename in the type-only check;
  - a failure for a run that did not type-check in the diagnostics diff.
- Deferred: an ESLint cache for local runs. It changes the local lint of each
  session. The design does not include it.
- PR 1 review, Phase 7d (one pass on `9d1ec4b..384656a`):
  - security: no findings;
  - performance: 2 major, 3 minor;
  - maintainability: 5 major, 16 minor;
  - OCR rules: 34 STE minors;
  - sound logic: 3 major, 3 minor.
- The Phase 7d fixes: the `--left` mode, the exit status checks, physical
  paths, a cached base copy and base output, the merge step for a conflict,
  a table of gate outputs, and the CI warning step header rule.
- Deferred from 7d: parallel `tsc` runs (2 times 2.5 GB of heap).
