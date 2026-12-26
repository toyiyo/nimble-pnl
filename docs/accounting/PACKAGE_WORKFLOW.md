# How to build one accounting package

Read these first: `CLAUDE.md`, `docs/accounting/LEDGER_RULES.md`,
`docs/accounting/CONTRACTS.md`, and the skills `development-workflow` and `run-tla`.

Follow the `development-workflow` skill, with these differences:

- The plan is approved. Do not wait for an approval.
- Do not start `dev-build-and-ship.js`. Do its phases yourself. It makes a pull request.
- Do not make a pull request. The integration owner makes it.
- A cloud session is already isolated. A worktree is not necessary.

## Order of work

1. **Criteria.** Write `docs/accounting/packages/NN-<topic>.md`: the success
   criteria, each with the test that proves it. Add the design to the same file.
   Cite `file:line` for each claim about code that exists.
2. **Model.** Write `specs/tla/ledger-<topic>/`: the states, the concurrent
   writers and the retries. Add one counterfactual config for each guard.
   Run `.claude/skills/run-tla/tlc.sh all specs/tla/ledger-<topic>`.
3. **Red.** Write the tests. Run them. Each must fail for the correct reason.
   Commit them before the build. Paste the red output in the package file.
4. **Report** the red state to the integration owner.
5. **Build.** Do not change a test to make it pass. If a test is wrong, say why in
   the commit message.
6. **Green.** Run your tests, TLC, all pgTAP files, `npm run typecheck`,
   `npm run lint`, and the Vitest files near your change. Then run the reviewers of
   Phase 7 on your diff and fix the real findings.
7. **Report** the green state. Then stop. The integration owner replies with
   "integrated" or with a list of failures.

Commit and push after each step. Your container can stop at any time.

## Wait for a different package

Do all the work that does not need it: criteria, model, red tests, screens. If a
test needs a function that is not there yet, push, report `waiting on package N`,
and stop. Do not write your own copy of that function. Do not poll. The
integration owner sends a message when it is on the integration branch. Then merge
the integration branch and continue.

## Commands

```bash
npm ci
dev-tools/accounting-db.sh start          # Docker, Postgres and all migrations
dev-tools/accounting-db.sh reset          # after you change a migration
dev-tools/accounting-db.sh test '8*'      # your pgTAP files
dev-tools/accounting-db.sh test           # all pgTAP files, about 40 seconds
dev-tools/accounting-db.sh full           # adds REST, auth and edge functions for a UI check
```

## Limits

- Do not write to the production database. Do not run a repair function there.
- The repository is public. Use only invented data. This applies to code, tests,
  specs, documents and commit messages. Put no real name, amount or account number there.
- Describe an access check fix in neutral words, for example "add the restaurant
  access check to the split function".
- A repair of existing data is a read-only report plus a function with a preview.
  It runs only with an explicit confirm argument. Nobody runs it without the owner.
