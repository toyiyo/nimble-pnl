-- The transfer and match steps of the proposals: docs/accounting/packages/10-ai.md. Invented data only.
BEGIN;
SELECT plan(53);
SET LOCAL role TO postgres;
INSERT INTO auth.users (id, email) VALUES ('97000000-0000-0000-0000-000000000001', 'aitransfer-owner@example.com');
INSERT INTO restaurants (id, name, timezone) VALUES ('97000000-0000-0000-0000-0000000000a1', 'AI Transfer', 'America/Chicago');
INSERT INTO user_restaurants (user_id, restaurant_id, role) VALUES
  ('97000000-0000-0000-0000-000000000001', '97000000-0000-0000-0000-0000000000a1', 'owner')
ON CONFLICT (user_id, restaurant_id) DO UPDATE SET role = EXCLUDED.role;
INSERT INTO chart_of_accounts (id, restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance) VALUES
  ('97000000-0000-0000-0000-00000000ac01', '97000000-0000-0000-0000-0000000000a1', '1021', 'Checking One', 'asset', 'cash', 'debit'),
  ('97000000-0000-0000-0000-00000000ac02', '97000000-0000-0000-0000-0000000000a1', '1022', 'Checking Two', 'asset', 'cash', 'debit'),
  ('97000000-0000-0000-0000-00000000ac03', '97000000-0000-0000-0000-0000000000a1', '4000', 'Food Sales', 'revenue', 'food_sales', 'credit'),
  ('97000000-0000-0000-0000-00000000ac04', '97000000-0000-0000-0000-0000000000a1', '5100', 'Food Cost', 'cogs', 'food_cost', 'debit'),
  ('97000000-0000-0000-0000-00000000ac05', '97000000-0000-0000-0000-0000000000a1', '3003', 'Owner Draws', 'equity', 'distributions', 'debit')
ON CONFLICT (restaurant_id, account_code) DO NOTHING;
INSERT INTO connected_banks (id, restaurant_id, stripe_financial_account_id, institution_name, account_mask, ledger_account_id) VALUES
  ('97000000-0000-0000-0000-0000000000c1', '97000000-0000-0000-0000-0000000000a1', 'fa_ait_1', 'Test Bank', '0001', '97000000-0000-0000-0000-00000000ac01'),
  ('97000000-0000-0000-0000-0000000000c2', '97000000-0000-0000-0000-0000000000a1', 'fa_ait_2', 'Test Bank', '0002', '97000000-0000-0000-0000-00000000ac02');
CREATE FUNCTION pg_temp.id(n int) RETURNS uuid LANGUAGE sql AS $$ SELECT ('97000000-0000-0000-0000-00000001' || lpad(n::text, 4, '0'))::uuid $$;
CREATE FUNCTION pg_temp.txn(n int, bank int, amt numeric, dsc text, d text DEFAULT '2026-03-05') RETURNS uuid LANGUAGE sql AS $$
  INSERT INTO bank_transactions (id, restaurant_id, connected_bank_id, stripe_transaction_id, transaction_date, description, amount)
  VALUES (pg_temp.id(n), '97000000-0000-0000-0000-0000000000a1', ('97000000-0000-0000-0000-0000000000c' || bank)::uuid, 'ait_' || n, (d || ' 12:00+00')::timestamptz, dsc, amt) RETURNING id $$;
CREATE FUNCTION pg_temp.line(n int) RETURNS jsonb LANGUAGE sql AS $$
  SELECT l FROM jsonb_array_elements(get_ai_categorization_context('97000000-0000-0000-0000-0000000000a1', 100)->'lines') l WHERE l->>'id' = pg_temp.id(n)::text $$;
CREATE FUNCTION pg_temp.propose(n int, act text, cand uuid) RETURNS int LANGUAGE sql AS $$
  SELECT save_bank_proposals('97000000-0000-0000-0000-0000000000a1', jsonb_build_array(jsonb_build_object(
    'transaction_id', pg_temp.id(n), 'source', act, 'action', act, 'candidate_id', cand, 'candidate_kind', CASE WHEN act = 'match' THEN 'pending_outflow' END,
    'confidence', 'high', 'reason', 't', 'fingerprint', (SELECT bank_txn_fingerprint(b) FROM bank_transactions b WHERE b.id = pg_temp.id(n))))) $$;
CREATE FUNCTION pg_temp.pid(n int) RETURNS uuid LANGUAGE sql AS $$
  SELECT id FROM bank_transaction_proposals WHERE transaction_id = pg_temp.id(n) ORDER BY (status IN ('pending', 'posted')) DESC, decided_at DESC LIMIT 1 $$;
CREATE FUNCTION pg_temp.bal(a text) RETURNS numeric LANGUAGE sql AS $$
  SELECT COALESCE(sum(debit_amount - credit_amount), 0) FROM journal_entry_lines WHERE account_id = ('97000000-0000-0000-0000-00000000' || a)::uuid $$;
SELECT set_config('request.jwt.claims', '{"sub":"97000000-0000-0000-0000-000000000001","role":"authenticated"}', true);

-- transfer: a deposit from the second account of the user
SELECT pg_temp.txn(1, 1, -500, 'ONLINE WITHDRAWAL');
SELECT pg_temp.txn(2, 2, 500, 'ONLINE DEPOSIT', '2026-03-06');
SELECT is(pg_temp.line(2)->'transfers'->0->>'id', pg_temp.id(1)::text, 'the deposit has the other side as a candidate');
SELECT is(pg_temp.line(2)->'transfers'->0->>'exact', 'true', 'one other side is exact');
SELECT is(pg_temp.line(1)->'transfers'->0->>'id', pg_temp.id(2)::text, 'the withdrawal has the deposit as a candidate');
SELECT is(pg_temp.propose(2, 'transfer', pg_temp.id(3)), 0, 'a transfer to an unknown line is not saved');
SELECT is(pg_temp.propose(2, 'transfer', pg_temp.id(1)), 1, 'the transfer proposal is saved');
SELECT is(pg_temp.propose(1, 'transfer', pg_temp.id(2)), 1, 'the other side has a proposal too');
SELECT accept_bank_proposal(pg_temp.pid(2));
SELECT is(pg_temp.bal('ac01') || '/' || pg_temp.bal('ac02'), '-500.00/500.00', 'the transfer moves the money between the two accounts');
SELECT is(pg_temp.bal('ac03'), 0::numeric, 'the deposit is not income');
SELECT is((SELECT entry_source FROM journal_entries WHERE id = (SELECT entry_id FROM ledger_bank_line_entries('97000000-0000-0000-0000-0000000000a1', pg_temp.id(2), pg_temp.id(1)))), 'ai', 'the entry of an accepted transfer has the label ai');
SELECT is((SELECT array_agg(status ORDER BY transaction_id) FROM bank_transaction_proposals WHERE transaction_id IN (pg_temp.id(1), pg_temp.id(2))), ARRAY['agreed', 'posted'], 'the other proposal is closed');
SELECT undo_bank_automation(pg_temp.pid(2));
SELECT is(pg_temp.bal('ac01') || '/' || pg_temp.bal('ac02'), '0.00/0.00', 'undo restores the ledger');
SELECT is((SELECT bool_and(NOT is_transfer AND NOT is_categorized AND automation_hold) FROM bank_transactions WHERE id IN (pg_temp.id(1), pg_temp.id(2))), true, 'undo opens both lines and holds them for a person');

-- two possible other sides
SELECT pg_temp.txn(4, 1, -70, 'A'); SELECT pg_temp.txn(5, 1, -70, 'B'); SELECT pg_temp.txn(6, 2, 70, 'C');
SELECT is(pg_temp.line(6)->'transfers'->0->>'exact', 'false', 'two other sides are not exact');

-- a rule does not post one side of an exact transfer
SELECT pg_temp.txn(7, 1, -900, 'DEMO MOVE'); SELECT pg_temp.txn(8, 2, 900, 'DEMO MOVE'); SELECT pg_temp.txn(9, 1, -33, 'DEMO MOVE');
INSERT INTO categorization_rules (restaurant_id, rule_name, applies_to, description_pattern, description_match_type, category_id, auto_apply) VALUES
  ('97000000-0000-0000-0000-0000000000a1', 'Move', 'bank_transactions', 'DEMO MOVE', 'contains', '97000000-0000-0000-0000-00000000ac03', true);
SELECT set_config('request.jwt.claims', '', true);
SELECT drain_categorization_backlog();
SELECT is((SELECT array_agg(is_categorized ORDER BY id) FROM bank_transactions WHERE id IN (pg_temp.id(7), pg_temp.id(8), pg_temp.id(9))), ARRAY[false, false, true], 'the job leaves an exact transfer and posts the other line');
SELECT set_config('request.jwt.claims', '{"sub":"97000000-0000-0000-0000-000000000001","role":"authenticated"}', true);

-- a line that waits for the other side
SELECT pg_temp.txn(10, 1, -44, 'WAIT');
UPDATE bank_transactions SET is_transfer = true, transfer_counter_bank_id = '97000000-0000-0000-0000-0000000000c2' WHERE id = pg_temp.id(10);
SELECT is(pg_temp.line(10), NULL, 'AI does not see a line that waits for its other side');
SELECT is(pg_temp.propose(10, 'transfer', pg_temp.id(6)), 0, 'a waiting line gets no proposal');

-- match
SELECT pg_temp.txn(11, 1, -120, 'SAMPLE PRODUCE');
INSERT INTO pending_outflows (id, restaurant_id, vendor_name, category_id, payment_method, amount, issue_date) VALUES
  ('97000000-0000-0000-0000-0000000000f1', '97000000-0000-0000-0000-0000000000a1', 'Sample Produce', '97000000-0000-0000-0000-00000000ac04', 'check', 120, '2026-03-03'),
  ('97000000-0000-0000-0000-0000000000f2', '97000000-0000-0000-0000-0000000000a1', 'Demo Owner', '97000000-0000-0000-0000-00000000ac05', 'check', 60, '2026-03-03'),
  ('97000000-0000-0000-0000-0000000000f3', '97000000-0000-0000-0000-0000000000a1', 'Near', '97000000-0000-0000-0000-00000000ac04', 'check', 121, '2026-03-03');
SELECT is(pg_temp.propose(11, 'match', '97000000-0000-0000-0000-0000000000f3'), 0, 'a match with a different amount is not saved');
SELECT is(pg_temp.propose(11, 'match', '97000000-0000-0000-0000-0000000000f1'), 1, 'the match proposal is saved');
SELECT accept_bank_proposal(pg_temp.pid(11));
SELECT is((SELECT status || '/' || linked_bank_transaction_id FROM pending_outflows WHERE id = '97000000-0000-0000-0000-0000000000f1'), 'cleared/' || pg_temp.id(11), 'the match closes the expense');
SELECT is(pg_temp.bal('ac04'), 120.00, 'the match posts the expense once');
SELECT is((SELECT entry_source FROM journal_entries WHERE id = (SELECT entry_id FROM ledger_bank_line_entries('97000000-0000-0000-0000-0000000000a1', pg_temp.id(11)))), 'ai', 'the entry of an accepted match has the label ai');
SELECT is((SELECT status FROM bank_transaction_proposals WHERE id = pg_temp.pid(11)), 'posted', 'the match proposal is posted');
SELECT undo_bank_automation(pg_temp.pid(11));
SELECT is(pg_temp.bal('ac04'), 0.00, 'undo of a match restores the ledger');
SELECT is((SELECT linked_bank_transaction_id FROM pending_outflows WHERE id = '97000000-0000-0000-0000-0000000000f1'), NULL, 'undo opens the expense again');
SELECT is((SELECT is_categorized FROM bank_transactions WHERE id = pg_temp.id(11)), false, 'undo opens the line again');

SELECT pg_temp.txn(12, 1, -60, 'DEMO OWNER');
SELECT is(pg_temp.propose(12, 'match', '97000000-0000-0000-0000-0000000000f2'), 1, 'a match can point to an expense with an equity account');
SELECT throws_ok($$SELECT accept_bank_proposal(pg_temp.pid(12))$$, 'LG008', NULL, 'a match is not a way around the account block');

-- the expense changes after the suggestion
SELECT pg_temp.txn(13, 1, -210, 'DEMO LINEN');
INSERT INTO pending_outflows (id, restaurant_id, vendor_name, category_id, payment_method, amount, issue_date) VALUES
  ('97000000-0000-0000-0000-0000000000f4', '97000000-0000-0000-0000-0000000000a1', 'Demo Linen', '97000000-0000-0000-0000-00000000ac04', 'check', 210, '2026-03-03'),
  ('97000000-0000-0000-0000-0000000000f5', '97000000-0000-0000-0000-0000000000a1', 'No Category', NULL, 'check', 210, '2026-03-03');
SELECT pg_temp.propose(13, 'match', '97000000-0000-0000-0000-0000000000f4');
UPDATE pending_outflows SET amount = 215.5 WHERE id = '97000000-0000-0000-0000-0000000000f4';
SELECT throws_ok($$SELECT accept_bank_proposal(pg_temp.pid(13))$$, 'LG009',
  'The expense is 215.50 and the bank line is 210.00. Match them by hand', 'a match with two amounts is refused and shows both');
SELECT is((SELECT status FROM bank_transaction_proposals WHERE id = pg_temp.pid(13)), 'pending', 'the proposal stays pending');
SELECT is((SELECT is_categorized FROM bank_transactions WHERE id = pg_temp.id(13)), false, 'the line stays open');
SELECT is((SELECT count(*)::int FROM ledger_bank_line_entries('97000000-0000-0000-0000-0000000000a1', pg_temp.id(13))), 0, 'the ledger does not change');
SELECT is(pg_temp.propose(13, 'match', '97000000-0000-0000-0000-0000000000f5'), 0, 'an expense with no category gets no match proposal');
UPDATE pending_outflows SET amount = 210, category_id = NULL WHERE id = '97000000-0000-0000-0000-0000000000f4';
SELECT throws_ok($$SELECT accept_bank_proposal(pg_temp.pid(13))$$, 'LG009', NULL, 'an expense that lost its category is refused');

-- a line whose transfer check did not run yet
SELECT pg_temp.txn(14, 1, -55, 'DEMO MOVE');
UPDATE bank_transactions SET is_transfer = true, transfer_check_pending = true WHERE id = pg_temp.id(14);
SELECT set_config('request.jwt.claims', '', true);
SELECT drain_categorization_backlog();
SELECT is((SELECT is_categorized FROM bank_transactions WHERE id = pg_temp.id(14)), false, 'no rule posts a line that waits for its transfer check');
SELECT set_config('request.jwt.claims', '{"sub":"97000000-0000-0000-0000-000000000001","role":"authenticated"}', true);
SELECT is(pg_temp.line(14), NULL, 'AI does not see a line that waits for its transfer check');
SELECT is(pg_temp.propose(14, 'transfer', pg_temp.id(6)), 0, 'that line gets no proposal');
SELECT set_config('request.jwt.claims', '', true);
SELECT resolve_pending_transfer_checks();
SELECT drain_categorization_backlog();
SELECT is((SELECT is_categorized FROM bank_transactions WHERE id = pg_temp.id(14)), true, 'the rule posts the line after the check');
SELECT set_config('request.jwt.claims', '{"sub":"97000000-0000-0000-0000-000000000001","role":"authenticated"}', true);

-- review 1: a live proposal on an open line, and one bad line
SELECT pg_temp.txn(20, 1, -301, 'STUCK'); SELECT pg_temp.txn(21, 1, -302, 'GOOD');
SELECT pg_temp.txn(22, 1, -303, 'BAD');
INSERT INTO bank_transaction_proposals (restaurant_id, transaction_id, source, action, candidate_id, confidence, fingerprint, direction, status)
VALUES ('97000000-0000-0000-0000-0000000000a1', pg_temp.id(20), 'match', 'match', gen_random_uuid(), 'high', 'x', 'debit', 'posted');
CREATE FUNCTION pg_temp.cat(n int) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object('transaction_id', pg_temp.id(n), 'source', 'ai', 'action', 'categorize', 'account_id', '97000000-0000-0000-0000-00000000ac04',
    'confidence', 'low', 'reason', 't', 'fingerprint', (SELECT bank_txn_fingerprint(b) FROM bank_transactions b WHERE b.id = pg_temp.id(n))) $$;
SELECT lives_ok($$SELECT save_bank_proposals('97000000-0000-0000-0000-0000000000a1', jsonb_build_array(
  pg_temp.cat(20), pg_temp.cat(22) || '{"confidence":"certain"}', pg_temp.cat(22) || '{"account_id":"not-a-uuid"}', pg_temp.cat(21)))$$, 'a bad line raises no error');
SELECT is((SELECT array_agg(transaction_id ORDER BY transaction_id) FROM bank_transaction_proposals WHERE status = 'pending'
  AND transaction_id IN (pg_temp.id(20), pg_temp.id(21), pg_temp.id(22))), ARRAY[pg_temp.id(20), pg_temp.id(21)], 'one bad line does not stop the others');
SELECT is((SELECT array_agg(status ORDER BY status) FROM bank_transaction_proposals WHERE transaction_id = pg_temp.id(20)), ARRAY['pending', 'undone'], 'a live posting on an open line is closed');

-- review 2: undo never reverses the entry of a person
CREATE FUNCTION pg_temp.match_line(n int, amt numeric) RETURNS void LANGUAGE plpgsql AS $$
DECLARE v uuid;
BEGIN
  PERFORM pg_temp.txn(n, 1, -amt, 'SAMPLE PRODUCE');
  INSERT INTO pending_outflows (restaurant_id, vendor_name, category_id, payment_method, amount, issue_date)
  VALUES ('97000000-0000-0000-0000-0000000000a1', 'Sample Produce', '97000000-0000-0000-0000-00000000ac04', 'check', amt, '2026-03-04') RETURNING id INTO v;
  PERFORM pg_temp.propose(n, 'match', v);
  PERFORM accept_bank_proposal(pg_temp.pid(n));
END $$;
INSERT INTO chart_of_accounts (id, restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance) VALUES
  ('97000000-0000-0000-0000-00000000ac06', '97000000-0000-0000-0000-0000000000a1', '6020', 'Rent', 'expense', 'rent', 'debit'),
  ('97000000-0000-0000-0000-00000000ac07', '97000000-0000-0000-0000-0000000000a1', '2500', 'Test Loan', 'liability', 'loan', 'credit');
SELECT pg_temp.match_line(23, 410);
SELECT categorize_bank_transaction(pg_temp.id(23), '97000000-0000-0000-0000-00000000ac06'::uuid, NULL::text);
SELECT throws_ok($$SELECT undo_bank_automation(pg_temp.pid(23))$$, 'LG009', NULL, 'undo after a person changed the category of a match is refused');
SELECT is((SELECT category_id FROM bank_transactions WHERE id = pg_temp.id(23)), '97000000-0000-0000-0000-00000000ac06'::uuid, 'the choice of the person stays');
SELECT pg_temp.match_line(24, 420);
SELECT split_bank_transaction(pg_temp.id(24), '[{"category_id":"97000000-0000-0000-0000-00000000ac04","amount":400},{"category_id":"97000000-0000-0000-0000-00000000ac06","amount":20}]');
SELECT throws_ok($$SELECT undo_bank_automation(pg_temp.pid(24))$$, 'LG009', NULL, 'undo after a person split the line is refused');
-- A loan payment posts new lines and keeps the category of the line.
SELECT pg_temp.match_line(25, 430);
SELECT post_bank_transaction_entry(pg_temp.id(25), '[{"account_id":"97000000-0000-0000-0000-00000000ac07","debit":400},{"account_id":"97000000-0000-0000-0000-00000000ac04","debit":30}]');
SELECT throws_ok($$SELECT undo_bank_automation(pg_temp.pid(25))$$, 'LG009', NULL, 'undo after a person posted different lines is refused');
-- A brand change posts the same accounts again. Undo still works.
SELECT pg_temp.match_line(26, 440);
SELECT post_bank_transaction_entry(pg_temp.id(26), '[{"account_id":"97000000-0000-0000-0000-00000000ac04","debit":440,"segment_id":null,"description":"a"}]');
INSERT INTO ledger_segments (id, restaurant_id, name) VALUES ('97000000-0000-0000-0000-0000000000d2', '97000000-0000-0000-0000-0000000000a1', 'Other Brand');
SELECT post_bank_transaction_entry(pg_temp.id(26), '[{"account_id":"97000000-0000-0000-0000-00000000ac04","debit":440,"segment_id":"97000000-0000-0000-0000-0000000000d2"}]');
SELECT lives_ok($$SELECT undo_bank_automation(pg_temp.pid(26))$$, 'undo works after a brand change');

-- review 3: accept of a transfer never reverses the entry of a person on the other line
SELECT pg_temp.txn(27, 1, -777, 'OUT'); SELECT pg_temp.txn(28, 2, 777, 'IN');
SELECT pg_temp.propose(28, 'transfer', pg_temp.id(27));
SELECT categorize_bank_transaction(pg_temp.id(27), '97000000-0000-0000-0000-00000000ac06'::uuid, NULL::text);
SELECT throws_ok($$SELECT accept_bank_proposal(pg_temp.pid(28))$$, 'LG009', NULL, 'accept is refused when a person posted the other line');
SELECT is((SELECT count(*)::int FROM ledger_bank_line_entries('97000000-0000-0000-0000-0000000000a1', pg_temp.id(27))), 1, 'the entry of the person stays');
SELECT pg_temp.txn(29, 1, -778, 'OUT'); SELECT pg_temp.txn(30, 2, 778, 'IN');
SELECT pg_temp.propose(30, 'transfer', pg_temp.id(29));
UPDATE bank_transactions SET description = 'CHANGED' WHERE id = pg_temp.id(29);
SELECT throws_ok($$SELECT accept_bank_proposal(pg_temp.pid(30))$$, 'LG009', NULL, 'accept is refused when the other line changed');

-- review 5: the match comes before the rule
SELECT pg_temp.txn(31, 1, -88, 'DEMO MOVE exact'); SELECT pg_temp.txn(32, 1, -89, 'DEMO MOVE other');
INSERT INTO pending_outflows (restaurant_id, vendor_name, category_id, payment_method, amount, issue_date, auto_link_suppressed_at)
VALUES ('97000000-0000-0000-0000-0000000000a1', 'Demo Move', '97000000-0000-0000-0000-00000000ac04', 'check', 88, '2026-03-04', now());
SELECT is(pg_temp.line(31)->'openItems'->0->>'exact', 'true', 'the context has the exact open expense');
-- review 6: a rule for a loan account
SELECT pg_temp.txn(33, 1, -640, 'DEMO LENDER');
INSERT INTO categorization_rules (restaurant_id, rule_name, applies_to, description_pattern, description_match_type, category_id, auto_apply) VALUES
  ('97000000-0000-0000-0000-0000000000a1', 'Lender', 'bank_transactions', 'DEMO LENDER', 'contains', '97000000-0000-0000-0000-00000000ac07', true);
SELECT set_config('request.jwt.claims', '', true);
SELECT drain_categorization_backlog();
SELECT is((SELECT array_agg(is_categorized ORDER BY id) FROM bank_transactions WHERE id IN (pg_temp.id(31), pg_temp.id(32))), ARRAY[false, true], 'the rule leaves a line with an exact open expense');
SELECT is((SELECT source || '/' || action || '/' || candidate_kind || '/' || status FROM bank_transaction_proposals WHERE transaction_id = pg_temp.id(33)), 'rule/ask/loan/pending', 'a rule for a loan account sends the line to the loan screen');
SELECT set_config('request.jwt.claims', '{"sub":"97000000-0000-0000-0000-000000000001","role":"authenticated"}', true);

-- the brand
SELECT is(get_ai_categorization_context('97000000-0000-0000-0000-0000000000a1', 1)->'accounts'->0->'brand', 'null'::jsonb, 'an account with no brand has a null brand');
INSERT INTO ledger_segments (id, restaurant_id, name) VALUES ('97000000-0000-0000-0000-0000000000d1', '97000000-0000-0000-0000-0000000000a1', 'Demo Brand');
UPDATE chart_of_accounts SET default_segment_id = '97000000-0000-0000-0000-0000000000d1' WHERE id = '97000000-0000-0000-0000-00000000ac04';
INSERT INTO ledger_segment_choices (restaurant_id, transaction_id, segment_id) VALUES
  ('97000000-0000-0000-0000-0000000000a1', pg_temp.id(6), '97000000-0000-0000-0000-0000000000d1');
SELECT is((SELECT a->>'brand' FROM jsonb_array_elements(get_ai_categorization_context('97000000-0000-0000-0000-0000000000a1', 1)->'accounts') a WHERE a->>'code' = '5100')
  || '/' || (pg_temp.line(6)->>'brand'), 'Demo Brand/Demo Brand', 'the context has the brand of the account and of the line');
SELECT * FROM finish();
ROLLBACK;
