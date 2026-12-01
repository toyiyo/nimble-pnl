# Lint: the `no-explicit-any` ratchet

STE-aligned. Design: `docs/superpowers/specs/2026-11-29-lint-zero-design.md`.
Plan: `docs/superpowers/plans/2026-11-29-lint-zero-plan.md`.

## Terms

- **Ratchet:** a file of counts that can go down but not up. Here it is
  `eslint-suppressions.json`.
- **Lint slice:** one PR from the plan. It replaces the `any` uses in one
  directory (or part of one) with real types. Its branch is
  `chore/lint-any-<slice>`.
- **Final PR:** the last PR of the plan (`chore/lint-any-final`). It deletes
  `eslint-suppressions.json`.

## What the ratchet does

- `npm run lint` runs ESLint on the whole repository. The `ESLint` job in
  `.github/workflows/lint.yml` runs it on each PR and on each push to `main`.
- `eslint-suppressions.json` holds the `@typescript-eslint/no-explicit-any`
  errors that were on `main` when the ratchet started (1481 errors in 292
  files, 2026-12-01). ESLint does not report them. The lint slices make the
  counts go down.
- A new `any` fails `npm run lint`. An error from each other rule also fails
  it. Warnings do not fail it.

## Ignored paths

ESLint 9 does not read `.gitignore`. `eslint.config.js` ignores these
gitignored paths, so that `npm run lint` in the main checkout does not lint
copies of the code or test output:

- `.claude/worktrees/**` and `.worktrees/**` (git worktrees)
- `dev-tools/qa/**` (QA scratch specs)
- `marketing/**` and `demo-video/**` (local projects)
- `coverage/**`, `playwright-report/**`, `test-results/**`

## How to read a lint failure

Run ESLint from the repository root. ESLint reads
`eslint-suppressions.json` from the current folder. A run from a subfolder
reports each `any`.

To see if a file has an entry: `grep -n '"src/x.ts"' eslint-suppressions.json`.

| Message | Cause | Fix |
|---|---|---|
| `Unexpected any. Specify a different type` in a file with no entry | A new `any`, or you moved the file. | For a new `any`, write a real type (see "Type rules"). For a moved file, rename its key (see "Rules"). |
| The same message for **all** `any` in a file that has an entry | The file has more `any` than its count. | Find the new `any` with `git diff origin/main -- <file>`. Write a real type. |
| `There are suppressions left that do not occur anymore` | You ran `npx eslint .` without the flag. | Use `npm run lint`. It passes `--pass-on-unpruned-suppressions`. |
| `check-lint-suppressions`: `count goes up` | The PR raises a count in `eslint-suppressions.json`. | Do not raise a count. Fix the `any` with a type. |
| `check-lint-suppressions`: `new entry` | The PR adds a key to `eslint-suppressions.json`, and git shows no rename to it. | Fix the `any` with a type. Rename a key only to follow a file that `git mv` moved. |
| `check-lint-suppressions`: `suppresses "<rule>"` | The file suppresses a rule other than `no-explicit-any`. | Delete that rule from the file. Fix the errors of that rule. |

## Rules

- The CI guard fails a PR that runs `--suppress-rule` or `--suppress-all`.
  These commands write the current count over the old one and add new files.
  **Never run them.**
- To lower a count after you delete an `any`, run
  `npx eslint <your files> --prune-suppressions` from the root. This is
  optional for a feature PR. A lint slice must do it. A prune also deletes the
  entry of each file that is no longer on disk.
- To move or rename a file that has an entry, rename its key in
  `eslint-suppressions.json` and keep the count. The keys are paths from the
  repository root. The CI guard lets the new key pass only when git shows the
  rename (`git diff --name-status -M`) and the count does not go up. Keep the
  file content close to the old file, so that git finds the rename.
- Write a real type. Use a disable comment only when you cannot write a type:
  `// eslint-disable-next-line @typescript-eslint/no-explicit-any -- <reason>`.
  The CI job prints a warning for each new one.
- A whole-file disable comment (for example
  `tests/unit/focusPortalClient.test.ts:1`) turns off the rule for the file.
  A new `any` in such a file gets no report.

## A conflict in `eslint-suppressions.json`

Two PRs that delete adjacent entries can conflict. Do these steps:

1. Run `git fetch origin main`.
2. Take `main`'s copy: `git checkout origin/main -- eslint-suppressions.json`.
3. Prune your files again: `npx eslint <your files> --prune-suppressions`.
4. Run `npm run lint` and `node dev-tools/check-lint-suppressions.mjs`.
5. Commit the file.

A prune only lowers counts or deletes entries. It never adds one.

## A failed lint on `main`

Two PRs can each pass alone and fail together. For example, PR A lowers the
count of a file. PR B adds an `any` to the same file. The first session that
sees the failed `ESLint` job on `main` fixes the `any` with a type.

The full fix is a repository setting. Make `ESLint` a required check. Turn on
"Require branches to be up to date before merging".

## Type rules (for the lint slices and for new code)

### All code

- Add each import for a type as a statement-level `import type`. Deno keeps
  the module of `import { type X }` in its graph, so do not use that form for
  a new import.
- Delete an annotation only when TypeScript infers a type that is not `any`.
  With `noImplicitAny: false`, `useState(null)`, `useState([])` and
  `let x = null` infer `any`.
- Change `catch (error: any)` to `catch (error: unknown)`. Keep each read the
  same, with a cast:
  - `(error as Error).message`
  - `(error as Error)?.message` (keep each `?.`)
  - a local shape, for example `(stripeError as { code?: string }).code`
- A runtime guard such as `instanceof Error` changes behavior. Keep it out of
  a lint slice.

### `src/` and `tests/`

1. Use an existing type:
   - the type that the typed client infers for the query
     (`src/integrations/supabase/client.ts:19`);
   - `Tables<'x'>`, but only for a select of the full row;
   - `import type { Database, Tables } from '@/integrations/supabase/types'`.
     Always use `import type`. That module also exports the runtime value
     `Constants`.
   - an existing interface, or Playwright `Page`, `Locator`,
     `APIRequestContext`.
2. Delete the annotation, when the inferred type is not `any`.
3. Write a small local `interface` for the fields that the code reads.
4. Use `unknown` or `Record<string, unknown>` for open JSON. Cast where the
   code reads a field.
5. React Query: type the return value of `queryFn`. Do not add `useQuery<T>`.
6. Vitest mocks: use `vi.fn<typeof fn>()`, `as Mock<typeof fn>`, or a typed
   partial with `as unknown as T`. A lint slice does not add `vi.mocked()`.
   It is a runtime call.

### `supabase/functions/`

1. Use `import type { SupabaseClient }` from the exact specifier that the file
   uses. Do this only when all callers use that specifier. The functions use
   `supabase-js@2`, `@2.57.4` and `@2.45.0`. A client type from one does not
   accept a client from another.
2. Else write a local structural interface. Make its query results
   `PromiseLike<...>`, not `Promise<...>`.
3. Never use `ReturnType<typeof createClient>`.
4. Never import from outside `supabase/functions/`, also not with
   `import type`.

## Checks for a lint slice

A lint slice changes types only. Do these steps from the root of the slice
worktree. `<base>` is the commit where the slice branch starts
(`git merge-base origin/main HEAD`).

1. Prune: `npx eslint <slice files> --prune-suppressions`.
2. Check that no slice file has an entry:
   `dev-tools/lint-slice-gates.sh entries <slice files>`.
3. Run `npm run lint`.
4. Run `node dev-tools/check-type-only-diff.mjs`. See the status table below.
5. Run `node dev-tools/check-lint-suppressions.mjs`.
6. Run `npm run test`.
7. For `src/` or `tests/`:
   - Run `npm run typecheck` and `npm run typecheck:types`.
   - Run `dev-tools/lint-slice-gates.sh tsc <base>`. It takes about 4 minutes.
   - For `src/`, also run `npm run build`.
8. For `supabase/functions/`:
   - Run `dev-tools/lint-slice-gates.sh deno <base> <changed _shared files>`.
     Give the `_shared` paths relative to `supabase/functions`.
   - If a changed file is in the `src` program (for example
     `_shared/labor/**`), also run `npm run typecheck` and `npm run build`.

Each command must exit 0.

### Status of `check-type-only-diff`

The tool compares each changed path with the merge base. It also checks
untracked files. It runs from the repository root, wherever you start it.

| Status | Pass | Cause | Fix |
|---|---|---|---|
| `same` | yes | Oxc and SWC emit the same code, and no new runtime import. | None. |
| `added-types-only` | yes | A new file that emits no code. | None. |
| `allowed` | yes | `eslint-suppressions.json` or a file under `docs/`. | None. |
| `diff` | no | The emitted code or a bundler annotation (`#__PURE__`, `@vite-ignore`) changed. | Undo the runtime change. The output shows the first lines that differ. |
| `graph-changed` | no | A new runtime import, for example `import { type X }` from a new path. | Use a statement-level `import type`. |
| `added-with-code` | no | A new file that emits code. | Keep new code out of a lint slice. |
| `not-allowed` | no | A changed path that is not TypeScript, for example `package.json`. | Keep the change out of a lint slice. |
| `renamed` | no | A renamed or copied file (a move inside `docs/` passes). | Keep the rename out of a lint slice. |
| `unsupported` | no | A git status other than added, modified, deleted, renamed or copied, for example a file that became a symlink. | Keep the change out of a lint slice. |
| `deleted` | no | A deleted file. | Keep the delete out of a lint slice. |
| `parse-error` | no | Oxc or SWC cannot parse the file. | Fix the syntax. |
