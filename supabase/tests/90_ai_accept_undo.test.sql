-- Accept, automatic rules and undo: docs/accounting/packages/10-ai.md. Invented data only.
-- Needs post_bank_transaction_entry and reverse_bank_transaction_entries (package 1).
BEGIN;
SELECT plan(57);
SET LOCAL role TO postgres;

INSERT INTO auth.users (id, email) VALUES
  ('92000000-0000-0000-0000-000000000001', 'aiundo-owner@example.com'),
  ('92000000-0000-0000-0000-000000000002', 'aiundo-outsider@example.com'),
  ('92000000-0000-0000-0000-000000000003', 'aiundo-staff@example.com');
INSERT INTO restaurants (id, name, timezone) VALUES
  ('92000000-0000-0000-0000-0000000000a1', 'AI Undo A', 'America/Chicago'),
  ('92000000-0000-0000-0000-0000000000b1', 'AI Undo B', 'America/Chicago');
INSERT INTO user_restaurants (user_id, restaurant_id, role) VALUES
  ('92000000-0000-0000-0000-000000000001', '92000000-0000-0000-0000-0000000000a1', 'owner'),
  ('92000000-0000-0000-0000-000000000002', '92000000-0000-0000-0000-0000000000b1', 'owner'),
  ('92000000-0000-0000-0000-000000000003', '92000000-0000-0000-0000-0000000000a1', 'staff')
ON CONFLICT (user_id, restaurant_id) DO UPDATE SET role = EXCLUDED.role;
INSERT INTO chart_of_accounts (id, restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance) VALUES
  ('92000000-0000-0000-0000-00000000ac01', '92000000-0000-0000-0000-0000000000a1', '1000', 'Cash', 'asset', 'cash', 'debit'),
  ('92000000-0000-0000-0000-00000000ac02', '92000000-0000-0000-0000-0000000000a1', '5100', 'Food Cost', 'cogs', 'food_cost', 'debit'),
  ('92000000-0000-0000-0000-00000000ac03', '92000000-0000-0000-0000-0000000000a1', '6020', 'Rent', 'expense', 'rent', 'debit'),
  ('92000000-0000-0000-0000-00000000ac04', '92000000-0000-0000-0000-0000000000a1', '3003', 'Owner Draws', 'equity', 'distributions', 'debit')
ON CONFLICT (restaurant_id, account_code) DO NOTHING;
INSERT INTO connected_banks (id, restaurant_id, stripe_financial_account_id, institution_name) VALUES
  ('92000000-0000-0000-0000-0000000000c1', '92000000-0000-0000-0000-0000000000a1', 'fa_aiundo_1', 'Test Bank');

CREATE FUNCTION pg_temp.id(n int) RETURNS uuid LANGUAGE sql AS $$
  SELECT ('92000000-0000-0000-0000-00000001' || lpad(n::text, 4, '0'))::uuid $$;
CREATE FUNCTION pg_temp.txn(n int, dsc text, amt numeric DEFAULT -80, d text DEFAULT '2026-03-05 12:00+00') RETURNS uuid LANGUAGE sql AS $$
  INSERT INTO bank_transactions (id, restaurant_id, connected_bank_id, stripe_transaction_id, transaction_date, description, amount)
  VALUES (pg_temp.id(n), '92000000-0000-0000-0000-0000000000a1', '92000000-0000-0000-0000-0000000000c1', 'aiundo_' || n, d::timestamptz, dsc, amt)
  RETURNING id $$;
CREATE FUNCTION pg_temp.propose(n int, extra jsonb DEFAULT '{}') RETURNS int LANGUAGE sql AS $$
  SELECT save_bank_proposals('92000000-0000-0000-0000-0000000000a1', jsonb_build_array(jsonb_build_object(
    'transaction_id', pg_temp.id(n), 'source', 'ai', 'action', 'categorize',
    'account_id', '92000000-0000-0000-0000-00000000ac02', 'confidence', 'high', 'reason', 'test',
    'fingerprint', (SELECT bank_txn_fingerprint(b) FROM bank_transactions b WHERE b.id = pg_temp.id(n))) || extra), 'm') $$;
CREATE FUNCTION pg_temp.pid(n int) RETURNS uuid LANGUAGE sql AS $$
  SELECT id FROM bank_transaction_proposals WHERE transaction_id = pg_temp.id(n) ORDER BY created_at DESC, id LIMIT 1 $$;
CREATE FUNCTION pg_temp.active(n int) RETURNS uuid LANGUAGE sql AS $$
  SELECT id FROM journal_entries WHERE reference_type = 'bank_transaction' AND reference_id = pg_temp.id(n)
    AND reversed_by_entry_id IS NULL AND reverses_entry_id IS NULL $$;
CREATE FUNCTION pg_temp.bal(a text) RETURNS numeric LANGUAGE sql AS $$
  SELECT COALESCE(sum(debit_amount - credit_amount), 0) FROM journal_entry_lines WHERE account_id = ('92000000-0000-0000-0000-00000000' || a)::uuid $$;
CREATE FUNCTION pg_temp.jwt(n int) RETURNS text LANGUAGE sql AS $$
  SELECT set_config('request.jwt.claims', format('{"sub":"92000000-0000-0000-0000-00000000000%s","role":"authenticated"}', n), true) $$;

SELECT pg_temp.txn(1, 'SAMPLE PRODUCE');
SELECT pg_temp.propose(1);
CREATE TEMP TABLE before1 AS SELECT to_jsonb(b) - 'updated_at' - 'automation_hold' - 'suggested_category_id' - 'ai_confidence' - 'ai_reasoning' - 'rules_evaluated_at' AS j
  FROM bank_transactions b WHERE id = pg_temp.id(1);

-- access
SELECT pg_temp.jwt(2);
SELECT throws_ok($$SELECT accept_bank_proposal(pg_temp.pid(1))$$, '42501', NULL, 'a user of a different restaurant cannot accept');
-- The answer must not tell if a proposal exists in a different restaurant.
CREATE FUNCTION pg_temp.answer(q text) RETURNS text LANGUAGE plpgsql AS $$
BEGIN EXECUTE q; RETURN 'no error'; EXCEPTION WHEN OTHERS THEN RETURN SQLSTATE || ' ' || SQLERRM; END $$;
SELECT is(pg_temp.answer(format('SELECT accept_bank_proposal(%L)', gen_random_uuid())), pg_temp.answer('SELECT accept_bank_proposal(pg_temp.pid(1))'), 'accept: an unknown id has the same answer as a different restaurant');
SELECT is(pg_temp.answer(format('SELECT undo_bank_automation(%L)', gen_random_uuid())), pg_temp.answer('SELECT undo_bank_automation(pg_temp.pid(1))'), 'undo: an unknown id has the same answer as a different restaurant');
SELECT throws_ok($$SELECT accept_rule_proposal(gen_random_uuid())$$, '42501', NULL, 'accept of an unknown rule proposal has the access error');
SELECT throws_ok($$SELECT dismiss_rule_proposal(gen_random_uuid())$$, '42501', NULL, 'dismiss of an unknown rule proposal has the access error');
SELECT pg_temp.jwt(3);
SELECT throws_ok($$SELECT accept_bank_proposal(pg_temp.pid(1))$$, '42501', NULL, 'a staff member cannot accept');
SELECT set_config('request.jwt.claims', '{"role":"anon"}', true);
SELECT throws_ok($$SELECT accept_bank_proposal(pg_temp.pid(1))$$, '42501', NULL, 'an anonymous caller cannot accept');
SELECT ok(NOT has_function_privilege('anon', 'accept_bank_proposal(uuid)', 'execute')
      AND NOT has_function_privilege('anon', 'undo_bank_automation(uuid)', 'execute'), 'anon has no execute right');
SELECT pg_temp.jwt(1);

-- accept
SELECT lives_ok($$SELECT accept_bank_proposal(pg_temp.pid(1))$$, 'the owner accepts the proposal');
SELECT is((SELECT entry_source FROM journal_entries WHERE id = pg_temp.active(1)), 'ai', 'the label of the entry is ai');
SELECT is((SELECT actor_id FROM ledger_history WHERE event_type = 'posted' AND entity_id = pg_temp.active(1)), '92000000-0000-0000-0000-000000000001'::uuid, 'the history has the user who approved');
SELECT is(pg_temp.bal('ac02'), 80.00, 'the expense has the amount');
SELECT is((SELECT category_id FROM bank_transactions WHERE id = pg_temp.id(1)), '92000000-0000-0000-0000-00000000ac02'::uuid, 'the line has the account');
SELECT is((SELECT status FROM bank_transaction_proposals WHERE id = pg_temp.pid(1)), 'posted', 'the proposal is posted');
SELECT throws_ok($$SELECT accept_bank_proposal(pg_temp.pid(1))$$, 'LG009', NULL, 'a second accept is refused');

-- undo
SELECT pg_temp.jwt(3);
SELECT throws_ok($$SELECT undo_bank_automation(pg_temp.pid(1))$$, '42501', NULL, 'a staff member cannot undo');
SELECT pg_temp.jwt(1);
SELECT lives_ok($$SELECT undo_bank_automation(pg_temp.pid(1))$$, 'the owner undoes the posting');
SELECT is(pg_temp.bal('ac02'), 0.00, 'the expense is back at zero');
SELECT is(pg_temp.bal('ac01'), 0.00, 'the bank account is back at zero');
SELECT is(pg_temp.active(1), NULL, 'no entry is active');
SELECT is((SELECT to_jsonb(b) - 'updated_at' - 'automation_hold' - 'suggested_category_id' - 'ai_confidence' - 'ai_reasoning' - 'rules_evaluated_at' FROM bank_transactions b WHERE id = pg_temp.id(1)),
  (SELECT j FROM before1), 'the line is the same as before');

-- a stale proposal
SELECT pg_temp.txn(2, 'SAMPLE PRODUCE');
SELECT pg_temp.propose(2);
UPDATE bank_transactions SET amount = -95 WHERE id = pg_temp.id(2);
SELECT throws_ok($$SELECT accept_bank_proposal(pg_temp.pid(2))$$, 'LG009', NULL, 'a proposal for a line that changed is refused');
SELECT is(pg_temp.active(2), NULL, 'a stale proposal posts nothing');

-- an account that became blocked after the proposal
SELECT pg_temp.txn(3, 'SAMPLE PRODUCE');
SELECT pg_temp.propose(3);
UPDATE bank_transaction_proposals SET account_id = '92000000-0000-0000-0000-00000000ac04' WHERE id = pg_temp.pid(3);
SELECT throws_ok($$SELECT accept_bank_proposal(pg_temp.pid(3))$$, 'LG008', NULL, 'a person must pick owner equity and cannot accept it');

-- a split
SELECT pg_temp.txn(4, 'DEMO MIXED');
SELECT pg_temp.propose(4, '{"action":"split","account_id":null,"split_lines":[{"account_id":"92000000-0000-0000-0000-00000000ac02","amount":50},{"account_id":"92000000-0000-0000-0000-00000000ac03","amount":30}]}');
SELECT accept_bank_proposal(pg_temp.pid(4));
SELECT is(pg_temp.bal('ac02') || '/' || pg_temp.bal('ac03'), '50.00/30.00', 'a split posts each part');
SELECT is((SELECT count(*)::int FROM bank_transaction_splits WHERE transaction_id = pg_temp.id(4)), 2, 'a split writes its parts');
SELECT undo_bank_automation(pg_temp.pid(4));
SELECT is((SELECT count(*)::int FROM bank_transaction_splits WHERE transaction_id = pg_temp.id(4)), 0, 'undo deletes the parts');
SELECT is(pg_temp.bal('ac02') || '/' || pg_temp.bal('ac03'), '0.00/0.00', 'undo of a split restores the ledger');

-- undo after a manual change, and undo in a closed month
SELECT pg_temp.txn(5, 'SAMPLE PRODUCE');
SELECT pg_temp.propose(5);
SELECT accept_bank_proposal(pg_temp.pid(5));
SELECT categorize_bank_transaction(pg_temp.id(5), '92000000-0000-0000-0000-00000000ac03'::uuid, 'I changed it'::text);
SELECT throws_ok($$SELECT undo_bank_automation(pg_temp.pid(5))$$, 'LG009', NULL, 'undo does not delete a later choice of a person');
SELECT is((SELECT status FROM bank_transaction_proposals WHERE id = pg_temp.pid(5)), 'corrected', 'a change after the posting is a correction');
SELECT pg_temp.txn(6, 'SAMPLE PRODUCE', -10, '2026-02-05 12:00+00');
SELECT pg_temp.propose(6);
SELECT accept_bank_proposal(pg_temp.pid(6));
INSERT INTO fiscal_periods (restaurant_id, period_start, period_end, is_closed, closed_at) VALUES
  ('92000000-0000-0000-0000-0000000000a1', '2026-02-01', '2026-02-28', true, now());
SELECT throws_ok($$SELECT undo_bank_automation(pg_temp.pid(6))$$, 'LG002',
  'This month is closed. Reopen the month, then undo the posting', 'undo in a closed month gives a clear message');
SELECT pg_temp.txn(7, 'SAMPLE PRODUCE', -10, '2026-02-06 12:00+00');
SELECT pg_temp.propose(7);
SELECT throws_ok($$SELECT accept_bank_proposal(pg_temp.pid(7))$$, 'LG002', NULL, 'accept in a closed month is refused');

-- rules
SELECT pg_temp.txn(8, 'DEMO LANDLORD');
SELECT pg_temp.txn(9, 'DEMO LINEN');
INSERT INTO categorization_rules (restaurant_id, rule_name, applies_to, description_pattern, description_match_type, category_id, auto_apply) VALUES
  ('92000000-0000-0000-0000-0000000000a1', 'Landlord', 'bank_transactions', 'DEMO LANDLORD', 'contains', '92000000-0000-0000-0000-00000000ac03', true),
  ('92000000-0000-0000-0000-0000000000a1', 'Linen', 'bank_transactions', 'DEMO LINEN', 'contains', '92000000-0000-0000-0000-00000000ac02', false);
SELECT set_config('request.jwt.claims', '', true);
SELECT drain_categorization_backlog();
SELECT is((SELECT entry_source FROM journal_entries WHERE id = pg_temp.active(8)), 'rule', 'the job posts a rule that is on, with the label rule');
SELECT is(pg_temp.active(9), NULL, 'the job does not post a rule that is off');
SELECT is((SELECT source || '/' || status FROM bank_transaction_proposals WHERE transaction_id = pg_temp.id(9)), 'rule/pending', 'a rule that is off gives a proposal');
SELECT pg_temp.jwt(1);
SELECT undo_bank_automation(pg_temp.pid(8));
SELECT is(pg_temp.active(8), NULL, 'undo works for a rule');
SELECT set_config('request.jwt.claims', '', true);
-- Make the line a candidate again, so that only the hold stops the job.
UPDATE bank_transactions SET rules_evaluated_at = '-infinity' WHERE id = pg_temp.id(8);
SELECT drain_categorization_backlog();
SELECT is(pg_temp.active(8), NULL, 'the job does not post again after an undo');
SELECT is((SELECT automation_hold FROM bank_transactions WHERE id = pg_temp.id(8)), true, 'the line has the hold');

-- a rule with a blocked account
SELECT pg_temp.txn(10, 'DEMO OWNER');
INSERT INTO categorization_rules (restaurant_id, rule_name, applies_to, description_pattern, description_match_type, category_id, auto_apply) VALUES
  ('92000000-0000-0000-0000-0000000000a1', 'Owner', 'bank_transactions', 'DEMO OWNER', 'contains', '92000000-0000-0000-0000-00000000ac04', true);
SELECT drain_categorization_backlog();
SELECT is(pg_temp.active(10), NULL, 'a rule does not post to owner equity');
SELECT is((SELECT is_categorized FROM bank_transactions WHERE id = pg_temp.id(10)), false, 'the line stays open');
SELECT set_config('request.jwt.claims', '{"sub":"92000000-0000-0000-0000-000000000001","role":"authenticated"}', true);
SELECT lives_ok($$SELECT categorize_bank_transaction(pg_temp.id(10), '92000000-0000-0000-0000-00000000ac04'::uuid, NULL::text)$$, 'a person can pick owner equity');

-- a transfer line, a line in Uncategorized, and the button "Apply rules"
SELECT pg_temp.txn(11, 'DEMO LANDLORD transfer');
UPDATE bank_transactions SET is_transfer = true WHERE id = pg_temp.id(11);
SELECT set_config('request.jwt.claims', '', true);
SELECT drain_categorization_backlog();
SELECT is(pg_temp.active(11), NULL, 'a rule does not post to a transfer line');
SELECT pg_temp.jwt(1);
SELECT apply_rules_to_bank_transactions('92000000-0000-0000-0000-0000000000a1', 100);
SELECT is((SELECT entry_source FROM journal_entries WHERE id = pg_temp.active(9)), 'rule', 'the user applies a rule that is off');
SELECT is((SELECT decided_by FROM bank_transaction_proposals WHERE transaction_id = pg_temp.id(9) AND status = 'posted'),
  '92000000-0000-0000-0000-000000000001'::uuid, 'that posting has the user who approved');
SELECT is(pg_temp.active(8), NULL, 'the user button also obeys the hold');

INSERT INTO chart_of_accounts (id, restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance) VALUES
  ('92000000-0000-0000-0000-00000000ac05', '92000000-0000-0000-0000-0000000000a1', '9200', 'Uncategorized Expense', 'expense', 'other_expenses', 'debit');
SELECT pg_temp.txn(12, 'NEW VENDOR', -44);
SELECT categorize_bank_transaction(pg_temp.id(12), '92000000-0000-0000-0000-00000000ac05'::uuid, NULL::text);
SELECT is(pg_temp.propose(12), 1, 'a line in Uncategorized gets a proposal');
SELECT accept_bank_proposal(pg_temp.pid(12));
SELECT is(pg_temp.bal('ac05'), 0.00, 'accept moves the amount out of Uncategorized');
SELECT undo_bank_automation(pg_temp.pid(12));
SELECT is(pg_temp.bal('ac05'), 44.00, 'undo moves the amount back to Uncategorized');
SELECT is((SELECT category_id FROM bank_transactions WHERE id = pg_temp.id(12)), '92000000-0000-0000-0000-00000000ac05'::uuid, 'the line is in Uncategorized again');
UPDATE bank_transactions SET is_reconciled = true WHERE id = pg_temp.id(9);
SELECT throws_ok($$SELECT undo_bank_automation((SELECT id FROM bank_transaction_proposals WHERE transaction_id = pg_temp.id(9) AND status = 'posted'))$$,
  'LG006', NULL, 'undo of a reconciled line is refused');

-- a split that a person changed
SELECT pg_temp.txn(13, 'DEMO MIXED TWO');
SELECT pg_temp.propose(13, '{"action":"split","account_id":null,"split_lines":[{"account_id":"92000000-0000-0000-0000-00000000ac02","amount":50},{"account_id":"92000000-0000-0000-0000-00000000ac03","amount":30}]}');
SELECT accept_bank_proposal(pg_temp.pid(13));
UPDATE bank_transaction_splits SET amount = CASE WHEN amount = 50 THEN 10 ELSE 70 END WHERE transaction_id = pg_temp.id(13);
SELECT throws_ok($$SELECT undo_bank_automation(pg_temp.pid(13))$$, 'LG009', NULL, 'undo does not delete a split that a person changed');

-- a person opens a line that a rule posted
SELECT pg_temp.txn(14, 'DEMO LANDLORD again');
SELECT set_config('request.jwt.claims', '', true);
SELECT drain_categorization_backlog();
SELECT pg_temp.jwt(1);
UPDATE bank_transactions SET category_id = NULL, is_categorized = false WHERE id = pg_temp.id(14);
SELECT is((SELECT automation_hold FROM bank_transactions WHERE id = pg_temp.id(14)), true, 'a rule does not post again after a person opens the line');

-- a note that a person wrote after the posting
SELECT pg_temp.txn(15, 'SAMPLE PRODUCE');
SELECT pg_temp.propose(15);
SELECT accept_bank_proposal(pg_temp.pid(15));
UPDATE bank_transactions SET notes = 'typed by a person' WHERE id = pg_temp.id(15);
SELECT undo_bank_automation(pg_temp.pid(15));
SELECT is((SELECT notes FROM bank_transactions WHERE id = pg_temp.id(15)), 'typed by a person', 'undo keeps a later note');

-- The normal path after an undo. The old writers change a reversed entry here;
-- this needs the writers of package 1.
SELECT categorize_bank_transaction(pg_temp.id(15), '92000000-0000-0000-0000-00000000ac03'::uuid, 'Rent'::text);
SELECT is((SELECT sum(l.debit_amount - l.credit_amount) FROM journal_entry_lines l JOIN journal_entries e ON e.id = l.journal_entry_id
  WHERE e.reference_id = pg_temp.id(15) AND l.account_id = '92000000-0000-0000-0000-00000000ac01'), -80.00, 'the bank account has the amount once after undo and a new choice');
SELECT is((SELECT COALESCE(sum(l.debit_amount - l.credit_amount), 0) FROM journal_entry_lines l JOIN journal_entries e ON e.id = l.journal_entry_id
  WHERE e.reference_id = pg_temp.id(15) AND l.account_id = '92000000-0000-0000-0000-00000000ac02'), 0.00, 'the undone account stays at zero');

-- a person clears a line that has no proposal
SELECT pg_temp.txn(16, 'DEMO LANDLORD by hand');
SELECT categorize_bank_transaction(pg_temp.id(16), '92000000-0000-0000-0000-00000000ac02'::uuid, NULL::text);
SELECT uncategorize_bank_transaction(pg_temp.id(16));
SELECT set_config('request.jwt.claims', '', true);
SELECT drain_categorization_backlog();
SELECT is(pg_temp.active(16), NULL, 'a rule does not post again after a person cleared a line with no proposal');
-- a job that clears a line sets no hold
SELECT pg_temp.txn(17, 'SAMPLE JOB');
UPDATE bank_transactions SET is_categorized = true, category_id = '92000000-0000-0000-0000-00000000ac02' WHERE id = pg_temp.id(17);
UPDATE bank_transactions SET is_categorized = false, category_id = NULL WHERE id = pg_temp.id(17);
SELECT is((SELECT automation_hold FROM bank_transactions WHERE id = pg_temp.id(17)), false, 'a job that clears a line sets no hold');

SELECT * FROM finish();
ROLLBACK;
