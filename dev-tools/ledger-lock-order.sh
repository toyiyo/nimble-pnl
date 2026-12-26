#!/usr/bin/env bash
# Check that replace_journal_entry locks its account rows in one sorted order.
#
# The locks here are the locks of ledger_refresh_balances (FOR NO KEY UPDATE). A
# stronger lock also stops the foreign key check, and the test then shows nothing.
#
# One session holds the account with the lowest id. A second session replaces an
# entry that moves from another account to that one. While it waits, it must hold
# no other account lock. If it does, two category changes can deadlock.
# Usage: dev-tools/ledger-lock-order.sh   (needs the local database)
set -euo pipefail
DB="${LEDGER_DB_CONTAINER:-supabase_db_ncdujvdgqtaunuyigflp}"
sql() { docker exec -i "$DB" psql -U postgres -qAt -v ON_ERROR_STOP=1 "$@"; }
R=a0000000-0000-0000-0000-0000000000ff
LOW=00000000-0000-0000-0000-00000000aa01
OLD=00000000-0000-0000-0000-00000000aa02
CASH=00000000-0000-0000-0000-00000000aa03
REF=00000000-0000-0000-0000-00000000aa04
pids=()
cleanup() {
  if [ "${#pids[@]}" -gt 0 ]; then wait "${pids[@]}" 2>/dev/null || true; fi
  sql >/dev/null 2>&1 <<SQL || echo "WARNING: the test restaurant is still in the database" >&2
BEGIN;


DELETE FROM restaurants WHERE id = '$R';
COMMIT;
SQL
}
trap cleanup EXIT
lines() { echo "[{\"account_id\":\"$1\",\"debit\":10},{\"account_id\":\"$CASH\",\"credit\":10}]"; }
replace() { echo "SELECT replace_journal_entry('$R','2026-01-15','Lock test','$(lines "$1")','lock_test','$REF');"; }

sql >/dev/null <<SQL
INSERT INTO restaurants (id, name) VALUES ('$R', 'Lock order test');
INSERT INTO chart_of_accounts (id, restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance) VALUES
  ('$LOW',  '$R', '9801', 'New category', 'expense', 'operating_expenses', 'debit'),
  ('$OLD',  '$R', '9802', 'Old category', 'expense', 'operating_expenses', 'debit'),
  ('$CASH', '$R', '9803', 'Test cash',    'asset',   'cash',               'debit');
$(replace "$OLD")
SQL

sql -c "BEGIN; SELECT 1 FROM chart_of_accounts WHERE id = '$LOW' FOR NO KEY UPDATE; SELECT pg_sleep(5); COMMIT;" >/dev/null & pids+=($!)
sleep 1
sql -c "$(replace "$LOW")" >/dev/null & pids+=($!)
sleep 1.5
waiting=$(sql -c "SELECT count(*) FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query LIKE '%lock_test%' AND pid <> pg_backend_pid()")
if [ "$waiting" != 1 ]; then echo "FAIL: the second session does not wait (value: $waiting)"; exit 1; fi
free=$(sql -c "SELECT count(*) FROM (SELECT id FROM chart_of_accounts WHERE id IN ('$OLD','$CASH') FOR NO KEY UPDATE SKIP LOCKED) x")
if [ "$free" = 2 ]; then echo "PASS: the waiting session holds no other account lock"; else
  echo "FAIL: the waiting session holds $((2 - free)) account locks"; exit 1; fi
