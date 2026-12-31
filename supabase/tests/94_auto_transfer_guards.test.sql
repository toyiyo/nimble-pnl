-- Automatic bank transfers: the columns that only the app writes, the file accounts and the cost of the search. Invented data only.
BEGIN;
SELECT plan(27);
SET LOCAL role TO postgres;
CREATE FUNCTION pg_temp.id(p text) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT ('94300000-0000-0000-0000-' || lpad(p, 12, '0'))::uuid $$;
INSERT INTO auth.users (id, email) VALUES (pg_temp.id('1'), '9430-owner@example.com');
INSERT INTO restaurants (id, name, timezone) VALUES
  (pg_temp.id('a1'), 'Auto Test A', 'America/Chicago'), (pg_temp.id('b1'), 'Auto Test B', 'America/Chicago');
INSERT INTO user_restaurants (user_id, restaurant_id, role) VALUES (pg_temp.id('1'), pg_temp.id('a1'), 'owner')
ON CONFLICT (user_id, restaurant_id) DO UPDATE SET role = EXCLUDED.role;
INSERT INTO chart_of_accounts (id, restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance)
SELECT pg_temp.id(r || 'd' || n), pg_temp.id(r), '102' || n, 'Test ' || n, 'asset', 'cash', 'debit'
FROM (VALUES ('a1'), ('b1')) x(r) CROSS JOIN generate_series(1, 3) n
ON CONFLICT (restaurant_id, account_code) DO NOTHING;
INSERT INTO connected_banks (id, restaurant_id, stripe_financial_account_id, institution_name, account_mask, ledger_account_id, status, transactions_synced_at, transactions_stored_at)
SELECT pg_temp.id(r || 'c' || n), pg_temp.id(r), 'fa_9430_' || r || n, 'Test Bank', '000' || n,
       (SELECT id FROM chart_of_accounts WHERE restaurant_id = pg_temp.id(r) AND account_code = '102' || n), 'connected', now(), now()
FROM (VALUES ('a1'), ('b1')) x(r) CROSS JOIN generate_series(1, 3) n;
CREATE FUNCTION pg_temp.line(p_id text, p_bank int, p_amount numeric, p_age interval DEFAULT '1 day') RETURNS void LANGUAGE sql AS $$
  INSERT INTO bank_transactions (id, restaurant_id, connected_bank_id, stripe_transaction_id, transaction_date, description, amount, created_at)
  VALUES (pg_temp.id(p_id), pg_temp.id('a1'), pg_temp.id('a1c' || p_bank), 'txn_9430_' || p_id, '2026-03-05 12:00+00', 'Online transfer 01', p_amount, now() - p_age) $$;
CREATE FUNCTION pg_temp.clear(n int) RETURNS boolean LANGUAGE sql AS $$
  SELECT EXISTS (SELECT 1 FROM clear_bank_transfers(pg_temp.id('a1'), 'on') WHERE amount = n) $$;

-- a file account has no sync, so the pair does not wait for it
SELECT pg_temp.line('1001', 1, -100, '1 hour'); SELECT pg_temp.line('1002', 2, 100, '1 hour');
UPDATE connected_banks SET transactions_synced_at = NULL, transactions_stored_at = NULL WHERE id = pg_temp.id('a1c3');
SELECT ok(NOT pg_temp.clear(100), 'the pair waits for a bank with no sync');
UPDATE connected_banks SET stripe_financial_account_id = 'csv_import_9430' WHERE id = pg_temp.id('a1c3');
SELECT ok(pg_temp.clear(100), 'the pair does not wait for a file account');
UPDATE connected_banks SET stripe_financial_account_id = 'manual_9430' WHERE id = pg_temp.id('a1c3');
SELECT ok(pg_temp.clear(100), 'the pair does not wait for a manual account');

-- the owner cannot write the columns that the app trusts
SELECT set_config('request.jwt.claims', json_build_object('sub', pg_temp.id('1'), 'role', 'authenticated')::text, true);
SET LOCAL role TO authenticated;
SELECT throws_ok(format('UPDATE connected_banks SET %s WHERE id = pg_temp.id(''a1c1'')', x), '42501', 'Use the banking functions for this change', 'the owner cannot write: ' || x)
FROM unnest(ARRAY['transactions_synced_at = ''infinity''', 'transactions_stored_at = ''infinity''', 'transactions_stored_at = NULL']) x;
SELECT throws_ok(format('INSERT INTO connected_banks (restaurant_id, stripe_financial_account_id, institution_name, status, %s) VALUES (pg_temp.id(''a1''), ''csv_import_9431'', ''Test'', ''connected'', now())', x),
  '42501', 'Use the banking functions for this change', 'the owner cannot add a bank with: ' || x) FROM unnest(ARRAY['transactions_synced_at', 'transactions_stored_at']) x;
SELECT throws_ok(format('UPDATE bank_transactions SET %s WHERE id = pg_temp.id(''1001'')', x), '42501', 'Use the banking functions for this change', 'the owner cannot write: ' || x)
FROM unnest(ARRAY['transfer_undone = true', 'automation_hold = true', 'description = ''Other transfer''']) x;
SELECT throws_ok(format('INSERT INTO bank_transactions (restaurant_id, connected_bank_id, stripe_transaction_id, transaction_date, description, amount, %s) VALUES (pg_temp.id(''a1''), pg_temp.id(''a1c3''), ''manual_9430_1'', now(), ''Test'', 5, true)', x),
  '42501', 'Use the banking functions for this change', 'the owner cannot add a line with: ' || x) FROM unnest(ARRAY['transfer_undone', 'automation_hold']) x;
-- the changes of the screens still pass
SELECT lives_ok($$INSERT INTO connected_banks (restaurant_id, stripe_financial_account_id, institution_name, status) VALUES (pg_temp.id('a1'), 'csv_import_9432', 'Test', 'connected')$$, 'the owner adds a file account');
SELECT lives_ok($$UPDATE connected_banks SET institution_name = 'Test Bank 2' WHERE id = pg_temp.id('a1c1')$$, 'the owner changes a bank name');
SELECT lives_ok($$INSERT INTO bank_transactions (id, restaurant_id, connected_bank_id, stripe_transaction_id, transaction_date, description, amount) VALUES (pg_temp.id('2001'), pg_temp.id('a1'), pg_temp.id('a1c3'), 'manual_9430_2', '2026-05-05', 'Test import', 7)$$, 'the owner adds a line of a file');
SELECT lives_ok($$UPDATE bank_transactions SET notes = 'Test note' WHERE id = pg_temp.id('1001')$$, 'the owner writes a note');
SELECT lives_ok($$SELECT accept_bank_transfer(pg_temp.id('1001'), pg_temp.id('1002'))$$, 'the owner records the transfer');
SELECT lives_ok($$SELECT undo_bank_transfer(pg_temp.id('1001'), 'test')$$, 'the owner undoes the transfer');
SELECT is((SELECT count(*)::int FROM bank_transactions WHERE id IN (pg_temp.id('1001'), pg_temp.id('1002')) AND transfer_undone), 2, 'the undo marks the two lines');
SELECT throws_ok($$UPDATE bank_transactions SET transfer_undone = false WHERE id = pg_temp.id('1001')$$, '42501', NULL, 'the owner cannot clear the mark');
SELECT throws_ok($$SELECT * FROM single_bank_transfer_pairs(pg_temp.id('a1'))$$, '42501', NULL, 'the owner cannot run the search of the job');
SET LOCAL role TO service_role; SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true);
SELECT lives_ok($$UPDATE connected_banks SET transactions_synced_at = now(), transactions_stored_at = now() WHERE id = pg_temp.id('a1c1')$$, 'the sync writes the two times');
SELECT lives_ok($$UPDATE bank_transactions SET description = 'Bank text 02' WHERE id = pg_temp.id('1001')$$, 'the sync writes the bank text');
SET LOCAL role TO postgres; SELECT set_config('request.jwt.claims', '', true);

-- the search of the job finds the pairs of suggest_bank_transfers that have no other match
SELECT setseed(0.42);
INSERT INTO bank_transactions (restaurant_id, connected_bank_id, stripe_transaction_id, transaction_date, description, amount, currency)
SELECT pg_temp.id('b1'), pg_temp.id('b1c' || 1 + floor(random() * 3)::int), 'txn_9430_r' || n, '2026-03-01 18:00+00'::timestamptz + floor(random() ^ 3 * 14) * interval '1 day',
       'Online transfer', (1 + floor(random() * 700)) * CASE WHEN random() < 0.5 THEN -1 ELSE 1 END, CASE WHEN random() < 0.1 THEN 'cad' ELSE 'usd' END
FROM generate_series(1, 1500) n;
SELECT cmp_ok((SELECT count(*)::int FROM single_bank_transfer_pairs(pg_temp.id('b1'))), '>', 20, 'the random lines have clear pairs');
SELECT set_eq($$SELECT outflow_id, inflow_id, entry_day, amount FROM single_bank_transfer_pairs(pg_temp.id('b1'))$$,
  $$SELECT outflow_id, inflow_id, outflow_date, amount FROM suggest_bank_transfers(pg_temp.id('b1'), 1000000) WHERE other_choices = 0 AND days_apart = 0$$,
  'the two searches agree');

-- many equal lines on one day do not make the job slow
INSERT INTO bank_transactions (restaurant_id, connected_bank_id, stripe_transaction_id, transaction_date, description, amount)
SELECT pg_temp.id('b1'), pg_temp.id('b1c' || k), 'txn_9430_m' || k || '_' || n, '2026-08-05 18:00+00', 'Online transfer', CASE k WHEN 1 THEN -500 ELSE 500 END
FROM generate_series(1, 2) k, generate_series(1, 3000) n;
ANALYZE bank_transactions;
SELECT performs_ok($$SELECT * FROM clear_bank_transfers(pg_temp.id('b1'), 'on')$$, 2000, 'the search is fast with 3,000 equal lines on each side');
SELECT * FROM finish();
ROLLBACK;
