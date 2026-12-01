# Lint: the `no-explicit-any` ratchet

STE-aligned. Design: `docs/superpowers/specs/2026-11-29-lint-zero-design.md`.

## What the ratchet does

- `npm run lint` runs ESLint on the whole repository. The `ESLint` job in
  `.github/workflows/lint.yml` runs it on each PR.
- `eslint-suppressions.json` holds the `@typescript-eslint/no-explicit-any`
  errors that existed when the job started (1481 in 292 files). ESLint does not
  report them.
- Each other rule is a hard error. A new `any` is a hard error.
- The lint slices replace the old `any` uses with real types, one directory at
  a time. The last slice deletes `eslint-suppressions.json`.

## How to read a lint failure

| Message | Cause | Fix |
|---|---|---|
| `Unexpected any. Specify a different type` in a file with no entry | A new `any`. | Write a real type (see "Type rules"). |
| The same message for **all** `any` in a file that has an entry | The file has more `any` than its count. ESLint then reports all of them. | Find the new `any` (`git diff origin/main -- <file>`) and write a real type. |
| `There are suppressions left that do not occur anymore` | You ran `npx eslint` without the flag. | Use `npm run lint`. It passes `--pass-on-unpruned-suppressions`. |
| `check-lint-suppressions`: `count goes up` or `new entries` | The PR raises a count or adds a file to `eslint-suppressions.json`. | Do not edit the file by hand to raise a count. Fix the `any` with a type. |

## Rules

- **Never run `--suppress-rule` or `--suppress-all`.** ESLint suggests them
  when the file is missing. They write the current count over the old one and
  add new files. The CI guard fails the PR.
- **To lower a count after you delete an `any`,** run
  `npx eslint <your files> --prune-suppressions`. This is optional for a
  feature PR. It is required for a lint slice.
  - A prune also deletes the entry of each file that is no longer on disk.
- **To move or rename a file that has an entry,** rename its key in
  `eslint-suppressions.json` and keep the count. The keys are paths from the
  repository root. The CI guard accepts a rename with the same count.
- **A justified disable** is permitted, but prefer a type:
  `// eslint-disable-next-line @typescript-eslint/no-explicit-any -- <reason>`.
  The CI job prints a warning for each new one.
- Whole-file disable comments (for example
  `tests/unit/focusPortalClient.test.ts:1`) are outside the ratchet.

## A conflict in `eslint-suppressions.json`

Two PRs that delete adjacent entries can conflict. The fix is mechanical:

1. Take `main`'s copy: `git checkout origin/main -- eslint-suppressions.json`.
2. Prune your files again: `npx eslint <your files> --prune-suppressions`.
3. Run `npm run lint` and `node dev-tools/check-lint-suppressions.mjs`.
4. Commit the file.

A prune only lowers counts or deletes entries. It never adds one.

## Red lint on `main`

Two PRs can each pass alone and fail together. For example, PR A lowers the
count of a file and PR B adds an `any` to the same file. The first session
that sees the red `ESLint` job on `main` fixes the `any` with a type.

The full fix is a repository setting: make `ESLint` a required check and turn
on "Require branches to be up to date before merging".

## Type rules (for the lint slices and for new code)

### All code

- Add each import for a type as a statement-level `import type`. Do not write
  `import { type X }` for a new import. Deno keeps that module in its graph.
- Delete an annotation only when TypeScript infers a type that is not `any`.
  With `noImplicitAny: false`, `useState(null)`, `useState([])` and
  `let x = null` infer `any`.
- `catch (error: any)` becomes `catch (error: unknown)`. Keep each read the
  same, with a cast: `(error as Error).message`, `(error as Error)?.message`,
  or a local shape such as `(stripeError as { code?: string }).code`. A runtime
  guard such as `instanceof Error` changes behavior. Keep it out of a lint
  slice.

### `src/` and `tests/`

1. An existing type:
   - the type that the typed client infers for the query
     (`src/integrations/supabase/client.ts:19`);
   - `Tables<'x'>` only for a select of the full row;
   - `import type { Database, Tables }` (the module also exports the runtime
     value `Constants`);
   - an existing interface, or Playwright `Page`, `Locator`,
     `APIRequestContext`.
2. No annotation, when the inferred type is not `any`.
3. A small local `interface` for the fields that the code reads.
4. `unknown` or `Record<string, unknown>` for open JSON, with a cast where the
   code reads a field.
5. React Query: type the return value of `queryFn`. Do not add `useQuery<T>`.
6. Vitest mocks: `vi.fn<typeof fn>()`, `as Mock<typeof fn>`, or a typed
   partial with `as unknown as T`. A lint slice does not add `vi.mocked()`,
   because it is a runtime call.

### `supabase/functions/`

1. `import type { SupabaseClient }` from the exact specifier that the file
   uses, but only when all callers use that specifier. The functions use
   `supabase-js@2`, `@2.57.4` and `@2.45.0`. A client type from one does not
   accept a client from another.
2. Else a local structural interface. Make its query results
   `PromiseLike<...>`, not `Promise<...>`.
3. Never `ReturnType<typeof createClient>`.
4. Never import from outside `supabase/functions/`, also not with
   `import type`.

## Checks for a lint slice

A lint slice changes types only. Run these before the push:

```bash
npx eslint <slice files> --prune-suppressions
npm run lint
node dev-tools/check-type-only-diff.mjs
node dev-tools/check-lint-suppressions.mjs
npm run test
```

- `check-type-only-diff` compares the Oxc and SWC output of each changed
  TypeScript file with the merge base. It also fails on a new runtime import,
  a changed file that is not TypeScript (except `eslint-suppressions.json` and
  `docs/**`), a rename, and a parse error.
- For `src/`: also `npm run typecheck`, `npm run typecheck:types` and
  `npm run build`.
- For `src/` and `tests/`: run `tsc` with a temporary config that includes
  `src` and `tests` and sets `noImplicitAny: true`, on the base and on HEAD.
  Compare the two outputs with
  `node dev-tools/type-diagnostics-diff.mjs base.txt head.txt`.
- For `supabase/functions/`: run
  `deno check --no-lock */index.ts <changed _shared files>` from
  `supabase/functions`, on a `git archive` copy of the base and on HEAD. Use
  one `DENO_DIR`, and `--cached-only` for HEAD. Compare with
  `node dev-tools/type-diagnostics-diff.mjs base.txt head.txt --base-root <base dir> --head-root <head dir>`.
