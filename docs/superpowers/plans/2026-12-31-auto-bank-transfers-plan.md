# Automatic bank transfers: plan

Design: [2026-12-31-auto-bank-transfers-design.md](../specs/2026-12-31-auto-bank-transfers-design.md)

Each task starts with a failing test.

- [ ] Task 1: the TLA+ model, with one counterexample for each guard.
- [ ] Task 2: the migration `20261231020000_auto_bank_transfers.sql`, with `supabase/tests/94_auto_transfer_*.test.sql`.
- [ ] Task 3: `dev-tools/auto-transfer-race.sh`, with two real sessions.
- [ ] Task 4: the health endpoint, the `feature` parameter of the report endpoint, and the Grafana files.
- [ ] Task 5: the label with Undo, and the switch in Banks, Rules.
- [ ] Task 6: the E2E spec, the documents and the generated types.
- [ ] Task 7: the reviews, the full checks, QA with screenshots, and the pull request.
