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
  `.github/workflows/lint.yml` runs it on each PR, and on each push to `main`,
  `develop` or `feature/**`.
- `eslint-suppressions.json` holds the `@typescript-eslint/no-explicit-any`
  errors that were on `main` when the ratchet started (1481 errors in 292
  files, 2026-12-01). ESLint does not report them. The lint slices make the
  counts go down.
- A new `any` in a file with no entry fails `npm run lint`. An error from
  each other rule also fails it. Warnings do not fail it.
- Limit: ESLint counts the `any` uses of each file, not their lines. If a file
  has fewer `any` uses than its count (a stale count), a new `any` in that
  file passes until the count is reached. A prune of the file closes the gap.
  The final PR deletes all counts.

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
| `check-lint-suppressions`: `new entry` | The PR adds a key to `eslint-suppressions.json`. Git shows no rename to it. | Fix the `any` with a type. Rename a key only to follow a file that `git mv` moved. |
| `check-lint-suppressions`: `suppresses "<rule>"` | An entry suppresses a rule other than `no-explicit-any`. | Delete that rule from the entry. Fix the errors of that rule. |

## Rules

- `--suppress-rule` and `--suppress-all` write the current count over the old
  one. They also add new entries. The CI guard then fails the PR. **Never run
  them.**
- To lower a count after you delete an `any`, run
  `npx eslint <your files> --prune-suppressions` from the root. This is
  optional for a feature PR. A lint slice must do it. A prune also deletes the
  entry of each file that is no longer on disk.
- To move or rename a file that has an entry, use `git mv`. Then rename its
  key in `eslint-suppressions.json` and keep the count. The keys are paths
  from the repository root. The CI guard lets the new key pass only when all
  of these are true:
  - git shows the rename (`git diff --name-status -M`);
  - the old key is gone;
  - the count does not go up.

  Keep the content of the moved file close to the old file. Then git finds the
  rename.
- Write a real type. Use a disable comment only when you cannot write a type:
  `// eslint-disable-next-line @typescript-eslint/no-explicit-any -- <reason>`.
  The CI job prints a warning for each new one.
- A whole-file disable comment (for example
  `tests/unit/focusPortalClient.test.ts:1`) turns off the rule for the file.
  A new `any` in such a file gets no report.

## A conflict in `eslint-suppressions.json`

Two PRs that delete adjacent entries can conflict. Do these steps:

1. Run `git fetch origin main`.
2. Run `git merge origin/main`. Git stops on the conflict.
3. Take `main`'s copy: `git checkout origin/main -- eslint-suppressions.json`.
4. If your PR renamed a file that has an entry, rename its key again in
   `eslint-suppressions.json`. `main`'s copy has the old key.
5. Prune your files again: `npx eslint <your files> --prune-suppressions`.
6. Run `npm run lint` and `node dev-tools/check-lint-suppressions.mjs`.
7. Run `git add eslint-suppressions.json`. Then commit the merge.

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
  the module of `import { type X }` in its graph. Do not use that form for a
  new import.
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
worktree.

- `<base>` is the commit where the slice branch starts:
  `git merge-base origin/main HEAD`.
- `<slice files>` is the list of the files or folders of the slice, as paths
  from the repository root. A folder covers each key under it.
- The first `tsc` gate for a base takes about 4 minutes. The script keeps
  the base output in its cache, so a second run takes about 1 minute. The
  `deno` gate takes about 1 minute. Run each gate with a Bash tool timeout of
  600000 ms.
- The cache is `$LINT_GATES_CACHE` (default
  `~/.cache/lint-slice-gates`). It holds a copy of the base commit for each
  checkout (about 60 MB each). Each run writes its outputs to a new `run.XXXXXX` folder in the
  cache, and prints the paths. Thus two worktrees can run the gates at the
  same time. Delete the cache folder to free space.

1. Prune: `npx eslint <slice files> --prune-suppressions`.
2. Check that no key under a slice file is left:
   `dev-tools/lint-slice-gates.sh entries <slice files>`.
3. Run `npm run lint`.
4. Run `node dev-tools/check-type-only-diff.mjs`. See the status table below.
5. Run `node dev-tools/check-lint-suppressions.mjs`.
6. Run `npm run test`.
7. For `src/` or `tests/`:
   - Run `npm run typecheck` and `npm run typecheck:types`.
   - Run `dev-tools/lint-slice-gates.sh tsc <base>`.
   - For `src/`, also run `npm run build`.
8. For `supabase/functions/`:
   - List the changed `_shared` files (this can be empty):
     `git diff --name-only <base> -- supabase/functions/_shared | sed 's#^supabase/functions/##'`.
   - Run `dev-tools/lint-slice-gates.sh deno <base> [changed _shared files]`.
   - A file in `src/` can import a `_shared` file (for example
     `_shared/labor/**`). To find one, run `grep -rl '<file name>' src`. If you
     find one, also run `npm run typecheck` and `npm run build`.

Each command must exit 0.

### Output of the gates

| Output | Cause | Fix |
|---|---|---|
| `entry left: <path>` | A key under a slice file is still in `eslint-suppressions.json`. | Fix the `any` uses in that file. Run step 1 again. |
| `NEW    <code> <file>: <message>` | HEAD has a type diagnostic that the base does not have. | Fix the type. A deleted annotation that infers `any` shows as TS7xxx. |
| `CANNOT COMPARE  base: ...` | The base run did not type-check. | Check the command and the base SHA. Run the gate again. |
| `CANNOT COMPARE  head: the run did not type-check: ...` | The head run did not type-check. With `deno`, a new remote import fails `--cached-only`. | Delete the new import. A lint slice adds no new module. |
| `lint-slice-gates: the base tsc run did not finish (exit 134)` | tsc stopped, for example out of memory. | Read the lines above the message. The script gives tsc 4 GB of heap. |
| `lint-slice-gates: ... deno check did not run` | deno did not start, for example no network for `npx`. | Install deno, or set `DENO`. Run the gate again. |
| `lint-slice-gates: not a file under supabase/functions: <path>` | A `_shared` path is not relative to `supabase/functions`. | Give the path as `_shared/<file>`. |

Exit code 2 means that a gate did not run. It is never a pass.

### Status of `check-type-only-diff`

The tool compares each changed path with the merge base. It also checks
untracked files. It runs from the repository root, wherever you start it.

| Status | Pass | Cause | Fix |
|---|---|---|---|
| `same` | yes | Oxc and SWC emit the same code. The file has no new runtime import. | None. |
| `added-types-only` | yes | A new file that emits no code. | None. |
| `allowed` | yes | `eslint-suppressions.json` or a file under `docs/`. | None. |
| `diff` | no | The emitted code or a bundler annotation (`#__PURE__`, `@vite-ignore`) changed. | Undo the runtime change. The output shows the first lines that differ. |
| `graph-changed` | no | A new runtime import, for example `import { type X }` from a new path. | Use a statement-level `import type`. |
| `added-with-code` | no | A new file that emits code. | Keep new code out of a lint slice. |
| `not-allowed` | no | A changed path that is not TypeScript, for example `package.json`. | Keep the change out of a lint slice. |
| `renamed` | no | A renamed or copied file (a move inside `docs/` passes). | Keep the rename out of a lint slice. |
| `unsupported` | no | A git status other than added, modified, deleted, renamed or copied, for example a file that became a symlink. | Keep the change out of a lint slice. |
| `deleted` | no | A deleted TypeScript file. | Keep the delete out of a lint slice. |
| `parse-error` | no | Oxc or SWC cannot parse the file. | Fix the syntax. |
