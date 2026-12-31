-- Automatic bank transfers: access by role, the setting, the health rule and the gate counts. Invented data only.
BEGIN;
SELECT plan(55);
SET LOCAL role TO postgres;
-- Rows of a different test can stay in a local database.
DELETE FROM feature_releases WHERE feature_key = 'auto_bank_transfers';
DELETE FROM auto_bank_transfers;
DELETE FROM auto_bank_transfer_runs;
CREATE FUNCTION pg_temp.id(p text) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT ('94200000-0000-0000-0000-' || lpad(p, 12, '0'))::uuid $$;
INSERT INTO auth.users (id, email) SELECT pg_temp.id(u), '9420-user-' || u || '@example.com' FROM unnest(ARRAY['1','2','3','4','5','6']) u;
INSERT INTO restaurants (id, name, timezone) VALUES
  (pg_temp.id('a1'), 'Auto Test A', 'America/Chicago'), (pg_temp.id('b1'), 'Auto Test B', 'America/Chicago');
INSERT INTO user_restaurants (user_id, restaurant_id, role) VALUES
  (pg_temp.id('1'), pg_temp.id('a1'), 'owner'), (pg_temp.id('2'), pg_temp.id('a1'), 'manager'),
  (pg_temp.id('3'), pg_temp.id('a1'), 'collaborator_accountant'), (pg_temp.id('4'), pg_temp.id('a1'), 'staff'),
  (pg_temp.id('5'), pg_temp.id('b1'), 'owner'), (pg_temp.id('6'), pg_temp.id('a1'), 'collaborator_tax_preparer')
ON CONFLICT (user_id, restaurant_id) DO UPDATE SET role = EXCLUDED.role;
INSERT INTO chart_of_accounts (id, restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance)
SELECT pg_temp.id(r || code), pg_temp.id(r), code, 'Test ' || code, t::account_type_enum, s::account_subtype_enum, n
FROM (VALUES ('a1'), ('b1')) x(r) CROSS JOIN (VALUES ('1000', 'asset', 'cash', 'debit'), ('1021', 'asset', 'cash', 'debit'),
  ('1022', 'asset', 'cash', 'debit'), ('6000', 'expense', 'operating_expenses', 'debit')) y(code, t, s, n)
ON CONFLICT (restaurant_id, account_code) DO NOTHING;
INSERT INTO connected_banks (id, restaurant_id, stripe_financial_account_id, institution_name, account_mask, ledger_account_id, status, transactions_synced_at, transactions_stored_at)
SELECT pg_temp.id(r || 'c' || n), pg_temp.id(r), 'fa_9420_' || r || n, 'Test Bank', '000' || n,
       (SELECT id FROM chart_of_accounts WHERE restaurant_id = pg_temp.id(r) AND account_code = '102' || n), 'connected', now(), now()
FROM (VALUES ('a1'), ('b1')) x(r) CROSS JOIN (VALUES (1), (2)) y(n);
CREATE FUNCTION pg_temp.line(p_id text, p_bank int, p_amount numeric, p_text text DEFAULT 'Online transfer 01', p_day date DEFAULT '2026-03-05', r text DEFAULT 'a1')
RETURNS void LANGUAGE sql AS $$
  INSERT INTO bank_transactions (id, restaurant_id, connected_bank_id, stripe_transaction_id, transaction_date, description, amount, created_at)
  VALUES (pg_temp.id(p_id), pg_temp.id(r), pg_temp.id(r || 'c' || p_bank), 'txn_9420_' || p_id, (p_day || ' 12:00+00')::timestamptz, p_text, p_amount, now() - interval '1 day') $$;
-- Pair n: the lines <n>1 and <n>2, with the amount n.
CREATE FUNCTION pg_temp.pair(n int, r text DEFAULT 'a1') RETURNS void LANGUAGE sql AS $$
  SELECT pg_temp.line(n || '1', 1, -n, r => r); SELECT pg_temp.line(n || '2', 2, n, r => r); $$;
CREATE FUNCTION pg_temp.is_pair(n int) RETURNS boolean LANGUAGE sql AS $$
  SELECT o.is_transfer AND i.is_transfer AND o.transfer_pair_id = i.id AND i.transfer_pair_id = o.id
  FROM bank_transactions o, bank_transactions i WHERE o.id = pg_temp.id(n || '1') AND i.id = pg_temp.id(n || '2') $$;
CREATE FUNCTION pg_temp.entries(r text DEFAULT 'a1') RETURNS int LANGUAGE sql AS $$
  SELECT count(*)::int FROM journal_entries WHERE restaurant_id = pg_temp.id(r) AND reversed_by_entry_id IS NULL AND reverses_entry_id IS NULL $$;
CREATE FUNCTION pg_temp.mode(m text, r text DEFAULT NULL) RETURNS void LANGUAGE sql AS $$
  DELETE FROM feature_releases WHERE feature_key = 'auto_bank_transfers' AND restaurant_id IS NOT DISTINCT FROM pg_temp.id(r);
  INSERT INTO feature_releases (feature_key, restaurant_id, mode) VALUES ('auto_bank_transfers', pg_temp.id(r), m) $$;
CREATE FUNCTION pg_temp.run(p_limit int DEFAULT 20, r text DEFAULT 'a1') RETURNS text LANGUAGE sql AS $$
  SELECT concat_ws('/', x->>'action', x->>'recorded', x->>'failed', x->>'waiting') FROM record_clear_bank_transfers(pg_temp.id(r), p_limit) x $$;
CREATE FUNCTION pg_temp.act_as(u text) RETURNS void LANGUAGE sql AS $$
  SELECT set_config('request.jwt.claims', CASE WHEN u IS NULL THEN '' ELSE json_build_object('sub', pg_temp.id(u), 'role', 'authenticated')::text END, true) $$;
CREATE FUNCTION pg_temp.gate(m text, r text DEFAULT NULL, p_start timestamptz DEFAULT now() - interval '1 hour') RETURNS text LANGUAGE sql AS $$
  SELECT concat_ws('/', x->>'records', x->>'wrong', x->>'not_known', x->>'sent', x->>'max_rows_in_run')
  FROM auto_bank_transfers_gate_report(p_start, now() + interval '1 hour', pg_temp.id(r), m) x $$;

-- access by role: the screens
SELECT pg_temp.act_as(NULL); SELECT pg_temp.mode('on');
SELECT pg_temp.act_as(u) FROM (SELECT '1' AS u) x; SET LOCAL role TO authenticated;
SELECT is(get_auto_transfer_setting(pg_temp.id('a1')), '{"is_released": true, "is_enabled": true}'::jsonb, 'no row means that the setting is on');
SELECT is(set_auto_transfer_setting(pg_temp.id('a1'), false)->>'is_enabled', 'false', 'the owner turns the setting off');
SELECT throws_ok($$SELECT set_auto_transfer_setting(pg_temp.id('a1'), NULL)$$, '22023', NULL, 'an empty value is refused');
SELECT throws_ok($$SELECT set_auto_transfer_setting(pg_temp.id('b1'), false)$$, '42501', NULL, 'the owner cannot change a different restaurant');
SELECT throws_ok($$SELECT get_auto_transfer_setting(pg_temp.id('b1'))$$, '42501', NULL, 'the owner cannot read a different restaurant');
SELECT pg_temp.act_as('2');
SELECT is(set_auto_transfer_setting(pg_temp.id('a1'), true)->>'is_enabled', 'true', 'a manager turns the setting on');
SELECT pg_temp.act_as('3');
SELECT is(get_auto_transfer_setting(pg_temp.id('a1'))->>'is_enabled', 'true', 'an accountant reads the setting');
SELECT throws_ok($$SELECT set_auto_transfer_setting(pg_temp.id('a1'), false)$$, '42501', NULL, 'an accountant cannot change the setting');
SELECT pg_temp.act_as('4');
SELECT throws_ok($$SELECT get_auto_transfer_setting(pg_temp.id('a1'))$$, '42501', NULL, 'staff cannot read the setting');
SELECT throws_ok($$SELECT set_auto_transfer_setting(pg_temp.id('a1'), false)$$, '42501', NULL, 'staff cannot change the setting');
SELECT pg_temp.act_as('6');
SELECT throws_ok($$SELECT get_auto_transfer_setting(pg_temp.id('a1'))$$, '42501', NULL, 'the tax preparer cannot read the setting');
SELECT throws_ok($$SELECT set_auto_transfer_setting(pg_temp.id('a1'), false)$$, '42501', NULL, 'the tax preparer cannot change the setting');

-- access by role: the job and the tables
SELECT pg_temp.act_as('1');
SELECT throws_ok(q, '42501', NULL, 'an owner cannot run: ' || left(q, 60)) FROM unnest(ARRAY[
  $$SELECT record_clear_bank_transfers(pg_temp.id('a1'))$$, $$CALL run_auto_bank_transfers()$$,
  $$SELECT * FROM clear_bank_transfers(pg_temp.id('a1'), 'on')$$, $$SELECT add_auto_transfer_proposal(pg_temp.id('1'), pg_temp.id('2'))$$,
  $$SELECT * FROM auto_bank_transfer_restaurants()$$, $$SELECT auto_bank_transfers_health(now())$$,
  $$SELECT auto_bank_transfers_gate_report(now(), now(), NULL, 'on')$$, $$SELECT banks_synced_after(NULL, NULL)$$,
  $$SELECT * FROM auto_bank_transfers$$, $$SELECT * FROM auto_bank_transfer_runs$$, $$SELECT * FROM bank_automation_settings$$,
  $$INSERT INTO bank_automation_settings (restaurant_id) VALUES (pg_temp.id('a1'))$$]) q;
SET LOCAL role TO postgres;
SELECT pg_temp.pair(500);
SET LOCAL role TO authenticated;
SELECT throws_ok($$SELECT accept_bank_transfer(pg_temp.id('5001'), pg_temp.id('5002'), 'rule')$$, '22023', NULL, 'a person cannot use the source of the job');
SET LOCAL role TO anon; SELECT set_config('request.jwt.claims', '{"role":"anon"}', true);
SELECT throws_ok($$SELECT get_auto_transfer_setting(pg_temp.id('a1'))$$, '42501', NULL, 'a visitor cannot read the setting');
SET LOCAL role TO postgres; SELECT pg_temp.act_as(NULL);
DELETE FROM bank_transactions WHERE id IN (pg_temp.id('5001'), pg_temp.id('5002'));

-- the setting shows only for a released restaurant
SELECT pg_temp.mode('record');
SELECT is(get_auto_transfer_setting(pg_temp.id('a1'))->>'is_released', 'false', 'the mode record is not a release');
SELECT pg_temp.mode('off');
SELECT is(get_auto_transfer_setting(pg_temp.id('a1'))->>'is_released', 'false', 'the mode off is not a release');

-- health
SELECT is(auto_bank_transfers_health(now()), true, 'off is healthy');
SELECT pg_temp.mode('record');
SELECT is(auto_bank_transfers_health(now()), true, 'the first run has 20 minutes after a mode change');
SELECT is(auto_bank_transfers_health(now() + interval '21 minutes'), false, 'no run in 20 minutes is a failure');
SELECT pg_temp.run(); SELECT pg_temp.run(r => 'b1');
SELECT is(auto_bank_transfers_health(now() + interval '19 minutes'), true, 'a run in the last 20 minutes is healthy');
SELECT is(auto_bank_transfers_health(now() + interval '21 minutes'), false, 'a job that stopped is a failure');
UPDATE auto_bank_transfer_runs SET last_run_at = now() + interval '20 minutes' WHERE restaurant_id = pg_temp.id('a1');
SELECT is(auto_bank_transfers_health(now() + interval '21 minutes'), false, 'one restaurant with no run is a failure');
DELETE FROM auto_bank_transfer_runs WHERE restaurant_id = pg_temp.id('b1');
SELECT is(auto_bank_transfers_health(now() + interval '21 minutes'), true, 'a restaurant that just linked its accounts is healthy');
UPDATE auto_bank_transfer_runs SET waiting_since = now() - interval '3 days';
SELECT is(auto_bank_transfers_health(now() + interval '9 minutes'), true, 'a failure from before the release does not count');
UPDATE auto_bank_transfer_runs SET waiting_since = now();
SELECT is(auto_bank_transfers_health(now() + interval '9 minutes'), true, 'pairs can wait for 10 minutes');
SELECT is(auto_bank_transfers_health(now() + interval '11 minutes'), false, 'pairs that wait more than 10 minutes are a failure');
DELETE FROM auto_bank_transfer_runs;

-- the gate counts in the mode record
SELECT pg_temp.pair(n) FROM generate_series(601, 607) n; SELECT pg_temp.pair(650, 'b1');
SELECT is(pg_temp.run() || ' ' || pg_temp.run(r => 'b1'), 'record/7/0/0 record/1/0/0', 'the mode record writes the rows');
SELECT is(pg_temp.gate('record'), '8/0/8/0/7', 'with no act of a person the pairs are not known');
SELECT is(pg_temp.gate('record', 'b1'), '1/0/1/0/1', 'the counts of one restaurant');
SELECT is(pg_temp.gate('on'), '0/0/0/0/0', 'the counts of one mode');
SELECT is(pg_temp.gate('record', p_start => now() + interval '1 minute'), '0/0/0/0/0', 'the counts of one window');
SELECT accept_bank_transfer(pg_temp.id('6011'), pg_temp.id('6012'));
SELECT is(pg_temp.gate('record', 'a1'), '7/0/6/0/7', 'a person who joins the pair makes it correct');
SELECT categorize_bank_transaction(pg_temp.id('6021'), (SELECT id FROM chart_of_accounts WHERE restaurant_id = pg_temp.id('a1') AND account_code = '6000'));
SELECT is(pg_temp.gate('record', 'a1'), '7/1/5/0/7', 'a person who gives a category makes it wrong');
SELECT exclude_bank_transaction(pg_temp.id('6031'), 'Personal');
SELECT is(pg_temp.gate('record', 'a1'), '7/2/4/0/7', 'a person who excludes a line makes it wrong');
UPDATE bank_transactions SET excluded_reason = bank_feed_void_reason() WHERE id = pg_temp.id('6041');
SELECT is(pg_temp.gate('record', 'a1'), '7/2/4/0/7', 'a cancel of the bank is not known');
SELECT pg_temp.act_as('1'); SELECT delete_bank_transaction(pg_temp.id('6011'), pg_temp.id('a1')); SELECT pg_temp.act_as(NULL);
SELECT is(pg_temp.gate('record', 'a1'), '7/3/4/0/7', 'a person who deletes a line makes it wrong, and the record stays');
SELECT is((SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(auto_bank_transfers_gate_report(now(), now(), NULL, 'on')) k),
  (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(punch_reminders_gate_report(now(), now(), NULL, 'on')) k), 'the report has the fields of the other report');

-- the gate counts in the mode on
SELECT pg_temp.mode('on');
SELECT is(pg_temp.run(), 'on/3/0/0', 'the pairs that are still clear post');
SELECT is(pg_temp.gate('on', 'a1'), '3/0/0/3/3', 'a posted pair is correct');
SELECT pg_temp.act_as('1'); SELECT undo_bank_transfer(pg_temp.id('6051'), 'test'); SELECT pg_temp.act_as(NULL);
SELECT is(pg_temp.gate('on', 'a1'), '3/1/0/3/3', 'an undo by a person makes it wrong');
INSERT INTO bank_feed_changes (bank_transaction_id, restaurant_id, reason, stripe_data, new_status, new_amount)
VALUES (pg_temp.id('6051'), pg_temp.id('a1'), 'transfer', '{}', 'void', 605);
SELECT is(pg_temp.gate('on', 'a1'), '3/0/1/3/3', 'an undo after a cancel of the bank is not known');
SELECT post_journal_entry(pg_temp.id('a1'), '2026-03-05', 'second entry', (SELECT jsonb_agg(jsonb_build_object('account_id', id,
  'debit', CASE account_code WHEN '1021' THEN 5 ELSE 0 END, 'credit', CASE account_code WHEN '1021' THEN 0 ELSE 5 END))
  FROM chart_of_accounts WHERE restaurant_id = pg_temp.id('a1') AND account_code IN ('1021', '1022')), 'bank_transaction', pg_temp.id('6061'));
SELECT is(pg_temp.gate('on', 'a1'), '3/1/1/3/3', 'a line with two entries is wrong');
SELECT pg_temp.act_as('1'); SELECT delete_bank_transaction(pg_temp.id('6072'), pg_temp.id('a1')); SELECT pg_temp.act_as(NULL);
SELECT is(pg_temp.gate('on', 'a1'), '3/2/1/3/3', 'a deleted line of a recorded transfer is wrong');
SELECT * FROM finish();
ROLLBACK;
