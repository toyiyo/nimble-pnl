#!/usr/bin/env bash
# Prove the ledger locks with real psql sessions on the local database.
# The TLA+ models check the same cases: specs/tla/ledger-kernel and
# specs/tla/ledger-bank-posting.
#
#   dev-tools/ledger-race.sh        run all cases (about 15 seconds)
#
# It commits test rows, and it deletes them at the end. It uses the local
# database only.
set -euo pipefail
export PGPASSWORD=postgres
DB=(psql -X -q -h 127.0.0.1 -p 54322 -U postgres -d postgres -v ON_ERROR_STOP=1 -At)
R=81999000-0000-0000-0000-0000000000a1
id() { printf '81999000-0000-0000-0000-%012d' "$1"; }
sql() { "${DB[@]}" -c "$1"; }
OUT="$(mktemp -d)"
fail=0
check() { # name, got, want
  if [ "$2" = "$3" ]; then echo "ok   $1: $2"; else echo "FAIL $1: got $2, want $3"; fail=1; fi
}
# The state when the background session is in the wait that the case needs.
# The count is bounded: 50 tries of 0.1 seconds.
wait_for() { # name, sql that returns t
  local last
  for _ in $(seq 1 50); do last="$(sql "$2")"; [ "$last" = t ] && return 0; sleep 0.1; done
  echo "FAIL $1: the session did not reach the expected state (last value: $last)"; fail=1
}
cleanup() {
  jobs -p | xargs -r kill 2>/dev/null || true
  "${DB[@]}" <<SQL >/dev/null 2>&1 || echo "warning: delete the test restaurant $R by hand"
SET session_replication_role = replica;
DELETE FROM journal_entry_lines WHERE journal_entry_id IN (SELECT id FROM journal_entries WHERE restaurant_id = '$R');
DELETE FROM transaction_reclassifications WHERE restaurant_id = '$R';
DELETE FROM journal_entries WHERE restaurant_id = '$R';
DELETE FROM ledger_history WHERE restaurant_id = '$R';
DELETE FROM bank_transactions WHERE restaurant_id = '$R';
DELETE FROM connected_banks WHERE restaurant_id = '$R';
DELETE FROM fiscal_periods WHERE restaurant_id = '$R';
DELETE FROM chart_of_accounts WHERE restaurant_id = '$R';
DELETE FROM restaurants WHERE id = '$R';
SQL
  rm -rf "$OUT"
}
trap cleanup EXIT

"${DB[@]}" <<SQL
INSERT INTO restaurants (id, name, timezone) VALUES ('$R', 'Ledger Race Test', 'America/Chicago');
INSERT INTO chart_of_accounts (id, restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance) VALUES
  ('$(id 1)', '$R', '1000', 'Cash', 'asset', 'cash', 'debit'),
  ('$(id 2)', '$R', '1021', 'Test Checking', 'asset', 'cash', 'debit'),
  ('$(id 6)', '$R', '6000', 'Supplies', 'expense', 'operating_expenses', 'debit'),
  ('$(id 7)', '$R', '6010', 'Repairs', 'expense', 'operating_expenses', 'debit');
INSERT INTO fiscal_periods (restaurant_id, period_start, period_end) VALUES ('$R', '2026-03-01', '2026-03-31');
INSERT INTO connected_banks (id, restaurant_id, stripe_financial_account_id, institution_name, ledger_account_id) VALUES
  ('$(id 9)', '$R', 'fa_race', 'Test Bank', NULL), ('$(id 10)', '$R', 'fa_race_2', 'Test Bank Two', '$(id 2)');
INSERT INTO bank_transactions (id, restaurant_id, connected_bank_id, stripe_transaction_id, transaction_date, amount, description)
SELECT ('81999000-0000-0000-0000-' || lpad((100 + n)::text, 12, '0'))::uuid, '$R', CASE WHEN n = 8 THEN '$(id 10)' ELSE '$(id 9)' END::uuid, 'race_' || n, '2026-03-05 12:00:00+00',
       CASE WHEN n = 8 THEN 10 ELSE -10 END, 'Race ' || n FROM generate_series(1, 9) n;
SQL
cat_sql() { echo "SELECT categorize_bank_transaction('$(id "$1")'::uuid, '$(id "$2")'::uuid, '$R'::uuid)"; }
active() { sql "SELECT count(*) FROM journal_entries WHERE reference_id = '$(id "$1")' AND reversed_by_entry_id IS NULL AND reverses_entry_id IS NULL"; }
waits() { echo "SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE application_name = '$1' AND wait_event_type = 'Lock')"; }
sleeps() { echo "SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE application_name = '$1' AND wait_event = 'PgSleep')"; }
bg() { PGAPPNAME="$1" "${DB[@]}" -c "$2" >"$OUT/$1" 2>&1 & }
CLOSE="SELECT ledger_lock_periods('$R'); UPDATE fiscal_periods SET is_closed = true WHERE restaurant_id = '$R'"

# 1. The post comes first. The close waits, and then it sees the entry.
bg post1 "BEGIN; $(cat_sql 101 6); SELECT pg_sleep(1.5); COMMIT"
wait_for "case 1" "$(sleeps post1)"
bg close1 "BEGIN; SELECT ledger_lock_periods('$R'); SELECT 'entries=' || count(*) FROM journal_entries WHERE restaurant_id = '$R'; UPDATE fiscal_periods SET is_closed = true WHERE restaurant_id = '$R'; COMMIT"
wait_for "case 1: the close waits for the post" "$(waits close1)"
wait
check "case 1: the close sees the entry that was open" "$(grep entries= "$OUT/close1")" "entries=1"

# 2. The close comes first. The post waits, and then it is refused.
sql "UPDATE fiscal_periods SET is_closed = false WHERE restaurant_id = '$R'"
bg close2 "BEGIN; $CLOSE; SELECT pg_sleep(1.5); COMMIT"
wait_for "case 2" "$(sleeps close2)"
bg post2 "$(cat_sql 102 6)"
wait_for "case 2: the post waits for the close" "$(waits post2)"
wait || true
check "case 2: the post is refused" "$(grep -c 'closed fiscal period' "$OUT/post2")" 1
check "case 2: no entry is in the closed month" "$(active 102)" 0
sql "UPDATE fiscal_periods SET is_closed = false WHERE restaurant_id = '$R'"

# 3. Two callers categorize the same line.
bg cat3a "BEGIN; $(cat_sql 103 6); SELECT pg_sleep(1); COMMIT"
wait_for "case 3" "$(sleeps cat3a)"
bg cat3b "$(cat_sql 103 7)"
wait_for "case 3: the second caller waits" "$(waits cat3b)"
wait
check "case 3: one entry is active" "$(active 103)" 1
check "case 3: the last category wins" "$(sql "SELECT sum(debit_amount - credit_amount) FROM journal_entry_lines l JOIN journal_entries e ON e.id = l.journal_entry_id WHERE e.reference_id = '$(id 103)' AND account_id = '$(id 7)'")" 10.00

# 4. A categorize and a delete of the same line.
bg cat4 "BEGIN; $(cat_sql 104 6); SELECT pg_sleep(1); COMMIT"
wait_for "case 4" "$(sleeps cat4)"
bg del4 "DELETE FROM bank_transactions WHERE id = '$(id 104)'"
wait_for "case 4: the delete waits" "$(waits del4)"
wait
check "case 4: a deleted line has no active entry" "$(active 104)" 0

# 5. A batch, a single post on its last line, and a close. The batch locks all
# its lines first, so this order cannot deadlock.
bg cat5 "BEGIN; SELECT 1 FROM bank_transactions WHERE id = '$(id 106)' FOR UPDATE; SELECT pg_sleep(1.5); $(cat_sql 106 6); COMMIT"
wait_for "case 5" "$(sleeps cat5)"
bg batch5 "BEGIN; SELECT ledger_lock_bank_lines(ARRAY['$(id 105)', '$(id 106)']::uuid[]); $(cat_sql 105 7); $(cat_sql 106 7); COMMIT"
wait_for "case 5: the batch waits before it takes the period" "$(waits batch5)"
bg close5 "BEGIN; $CLOSE; COMMIT"
wait || true
check "case 5: no session has a deadlock" "$(cat "$OUT"/*5 | grep -c 'deadlock' || true)" 0
sql "UPDATE fiscal_periods SET is_closed = false WHERE restaurant_id = '$R'"

# 6. The same transfer pair, in both orders, at the same time.
for n in 1 2 3 4 5; do
  bg "xfer6a$n" "SELECT mark_as_transfer('$(id 107)', '$(id 108)')"
  bg "xfer6b$n" "SELECT mark_as_transfer('$(id 108)', '$(id 107)')"
done
wait || true
check "case 6: one call posts, and nine are refused" "$(cat "$OUT"/xfer6* | grep -c 'already part of a transfer' || true)" 9
check "case 6: no session has a deadlock" "$(cat "$OUT"/xfer6* | grep -c deadlock || true)" 0
check "case 6: the pair has one entry" "$(active 107)" 1
# 7. Category changes on different lines share their accounts. The refresh locks
# the accounts one time, in id order.
sql "$(cat_sql 101 7)" >/dev/null; sql "$(cat_sql 109 6)" >/dev/null
for n in 1 2 3 4; do
  bg "chg7a$n" "$(cat_sql 101 6); $(cat_sql 101 7)"
  bg "chg7b$n" "$(cat_sql 109 7); $(cat_sql 109 6)"
done
wait || true
check "case 7: no session has an error" "$(cat "$OUT"/chg7* | grep -c ERROR || true)" 0
check "case 7: each line has one entry" "$(active 101)$(active 109)" 11
exit "$fail"
