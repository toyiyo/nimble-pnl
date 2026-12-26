# Unit tests send no request to the hosted Supabase project

## Problem

`npx vitest run` sent requests to the production Supabase project.

- The committed `.env` has the production `VITE_SUPABASE_URL` (`.env:3`).
- The client uses the production address if that variable is empty
  (`src/integrations/supabase/client.ts:13`).
- `vitest.config.ts` and `tests/setup.ts` did not set a different address.

A recorder that blocked the network found 44 requests from six test files:

| Test file | Request |
|---|---|
| `shiftPlannerTab.{viewToggle,hideTemplates,laborEfficiency,availabilityWiring}.test.tsx` | `GET time_off_requests` |
| `focusPosRegistration.test.tsx` | `GET revel_connections` |
| `shiftMutationPipeline.test.ts` | `POST rpc/check_timeoff_conflict`, `POST rpc/check_availability_conflict` |

No test on this branch sends `GET connected_banks`. The production log shows that
path. The probable source is an older version or a different branch. The two layers
below also stop that request.

## Design

1. `test.env` in `vitest.config.ts` sets `VITE_SUPABASE_URL` to
   `http://127.0.0.1:9` and sets an invented key. This value wins over `.env`,
   `.env.local` and the shell.
2. `tests/helpers/hostedSupabaseGuard.ts` wraps `fetch`. A request to
   `*.supabase.co` rejects with a message that names the host and the fix.
   `tests/setup.ts` installs the wrapper before the Supabase client starts.
3. The six test files mock the hook or the client.

The app address does not change.

## Limits

- The guard covers `fetch` only. It does not cover `WebSocket` or
  `XMLHttpRequest`. The safe address in step 1 covers the Supabase client.
- A test that catches the error of its request can still pass. The request does
  not leave the machine.

## Tasks

- [x] Add the guard test, then the guard.
- [x] Set the safe address.
- [x] Mock the hook or the client in the six files.
- [x] Run the full suite with the recorder and check that no request remains.
