-- Vendor history, rule conditions and rule proposals: docs/accounting/packages/10-ai.md. Invented data only.
BEGIN;
SELECT plan(43);
SET LOCAL role TO postgres;

INSERT INTO auth.users (id, email) VALUES
  ('91000000-0000-0000-0000-000000000001', 'aihist-owner@example.com'),
  ('91000000-0000-0000-0000-000000000002', 'aihist-outsider@example.com'),
  ('91000000-0000-0000-0000-000000000003', 'aihist-staff@example.com'),
  ('91000000-0000-0000-0000-000000000004', 'aihist-accountant@example.com');
INSERT INTO restaurants (id, name, timezone) VALUES
  ('91000000-0000-0000-0000-0000000000a1', 'AI History A', 'America/Chicago'),
  ('91000000-0000-0000-0000-0000000000b1', 'AI History B', 'America/Chicago');
INSERT INTO user_restaurants (user_id, restaurant_id, role) VALUES
  ('91000000-0000-0000-0000-000000000001', '91000000-0000-0000-0000-0000000000a1', 'owner'),
  ('91000000-0000-0000-0000-000000000002', '91000000-0000-0000-0000-0000000000b1', 'owner'),
  ('91000000-0000-0000-0000-000000000003', '91000000-0000-0000-0000-0000000000a1', 'staff'),
  ('91000000-0000-0000-0000-000000000004', '91000000-0000-0000-0000-0000000000a1', 'collaborator_accountant')
ON CONFLICT (user_id, restaurant_id) DO UPDATE SET role = EXCLUDED.role;
INSERT INTO chart_of_accounts (id, restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance, description) VALUES
  ('91000000-0000-0000-0000-00000000ac01', '91000000-0000-0000-0000-0000000000a1', '1000', 'Cash', 'asset', 'cash', 'debit', NULL),
  ('91000000-0000-0000-0000-00000000ac02', '91000000-0000-0000-0000-0000000000a1', '5100', 'Food Cost', 'cogs', 'food_cost', 'debit', 'Ingredients for the menu'),
  ('91000000-0000-0000-0000-00000000ac03', '91000000-0000-0000-0000-0000000000a1', '6020', 'Rent', 'expense', 'rent', 'debit', NULL),
  ('91000000-0000-0000-0000-00000000ac04', '91000000-0000-0000-0000-0000000000a1', '3003', 'Owner Draws', 'equity', 'distributions', 'debit', NULL),
  ('91000000-0000-0000-0000-00000000ac05', '91000000-0000-0000-0000-0000000000a1', '9200', 'Uncategorized Expense', 'expense', 'other_expenses', 'debit', NULL),
  ('91000000-0000-0000-0000-00000000bc02', '91000000-0000-0000-0000-0000000000b1', '5100', 'Food Cost', 'cogs', 'food_cost', 'debit', NULL)
ON CONFLICT (restaurant_id, account_code) DO NOTHING;
INSERT INTO connected_banks (id, restaurant_id, stripe_financial_account_id, institution_name, account_mask) VALUES
  ('91000000-0000-0000-0000-0000000000c1', '91000000-0000-0000-0000-0000000000a1', 'fa_aihist_1', 'Test Bank', '0001'),
  ('91000000-0000-0000-0000-0000000000c2', '91000000-0000-0000-0000-0000000000a1', 'fa_aihist_2', 'Test Bank', '0002'),
  ('91000000-0000-0000-0000-0000000000c3', '91000000-0000-0000-0000-0000000000b1', 'fa_aihist_3', 'Test Bank', '0003');

-- txn(n): bank 1 or 2, amount, description, category (NULL = open)
CREATE FUNCTION pg_temp.txn(n int, d text, amt numeric, dsc text, cat text DEFAULT NULL, bank int DEFAULT 1) RETURNS uuid LANGUAGE sql AS $$
  INSERT INTO bank_transactions (id, restaurant_id, connected_bank_id, stripe_transaction_id, transaction_date, description, amount, category_id, is_categorized)
  VALUES (('91000000-0000-0000-0000-00000001' || lpad(n::text, 4, '0'))::uuid,
          CASE WHEN bank = 3 THEN '91000000-0000-0000-0000-0000000000b1' ELSE '91000000-0000-0000-0000-0000000000a1' END::uuid,
          ('91000000-0000-0000-0000-0000000000c' || bank)::uuid, 'aihist_' || n, d::timestamptz, dsc, amt,
          CASE WHEN cat IS NOT NULL THEN ('91000000-0000-0000-0000-00000000' || cat)::uuid END, cat IS NOT NULL)
  RETURNING id $$;
CREATE FUNCTION pg_temp.id(n int) RETURNS uuid LANGUAGE sql AS $$
  SELECT ('91000000-0000-0000-0000-00000001' || lpad(n::text, 4, '0'))::uuid $$;

-- 1. The vendor key. tests/unit/accountingAiVendorKey.test.ts holds the same cases.
SELECT is(bank_vendor_key('Sample Produce Co', 'ACH 99812 SAMPLE'), 'sample produce co', 'the merchant name wins');
SELECT is(bank_vendor_key(NULL, 'SAMPLE PRODUCE #1234 AUSTIN TX'), 'sample produce austin tx', 'a word with a digit is not in the key');
SELECT is(bank_vendor_key(NULL, 'Sample Produce #9876 Austin TX'), 'sample produce austin tx', 'the same vendor gives the same key');
SELECT is(bank_vendor_key('', 'POS DEBIT 04/12 DEMO-LINEN  SVC'), 'pos debit demo linen svc', 'an empty merchant name uses the description');
SELECT is(bank_vendor_key('  ', '12345 678'), NULL, 'only digits give no key');
SELECT is(bank_vendor_key(NULL, NULL), NULL, 'no text gives no key');

-- 2. The context for the AI.
SELECT pg_temp.txn(1, '2026-01-05 12:00+00', -50, 'SAMPLE PRODUCE #1', 'ac02');
SELECT pg_temp.txn(2, '2026-01-12 12:00+00', -90, 'SAMPLE PRODUCE #2', 'ac02');
SELECT pg_temp.txn(3, '2026-01-19 12:00+00', -70, 'SAMPLE PRODUCE #3', 'ac02', 2);
SELECT pg_temp.txn(4, '2026-01-20 12:00+00', 40, 'SAMPLE PRODUCE #4', 'ac03');
SELECT pg_temp.txn(5, '2026-01-21 12:00+00', -30, 'SAMPLE PRODUCE #5', 'ac05');
SELECT pg_temp.txn(6, '2026-01-21 12:00+00', -30, 'SAMPLE PRODUCE #6', 'bc02', 3);
SELECT pg_temp.txn(10, '2026-03-05 12:00+00', -80, 'SAMPLE PRODUCE #10');
CREATE TEMP TABLE ctx AS SELECT get_ai_categorization_context('91000000-0000-0000-0000-0000000000a1', 50) AS j;
CREATE TEMP VIEW l10 AS SELECT l FROM ctx, jsonb_array_elements(j->'lines') l WHERE l->>'id' = pg_temp.id(10)::text;

SELECT is((SELECT jsonb_array_length(j->'lines') FROM ctx), 2, 'an open line and a line in Uncategorized need a proposal');
SELECT is((SELECT jsonb_array_length(l->'history'->'groups') FROM l10), 2, 'the history has one group for each account and bank');
SELECT is((SELECT sum((g->>'count')::int)::int FROM l10, jsonb_array_elements(l->'history'->'groups') g), 3, 'the history leaves out the other direction, Uncategorized and other restaurants');
SELECT is((SELECT (g->>'minAmount')::numeric FROM l10, jsonb_array_elements(l->'history'->'groups') g WHERE g->>'bankId' LIKE '%c1'), 50::numeric, 'a group has the smallest amount');
SELECT is((SELECT (g->>'maxAmount')::numeric FROM l10, jsonb_array_elements(l->'history'->'groups') g WHERE g->>'bankId' LIKE '%c1'), 90::numeric, 'a group has the largest amount');
SELECT is((SELECT jsonb_array_length(l->'history'->'similar') FROM l10), 3, 'a line has a maximum of three similar lines');
SELECT is((SELECT a->>'needsPerson' FROM ctx, jsonb_array_elements(j->'accounts') a WHERE a->>'code' = '3003'), 'true', 'the context marks an account that needs a person');
SELECT is((SELECT a->>'description' FROM ctx, jsonb_array_elements(j->'accounts') a WHERE a->>'code' = '5100'), 'Ingredients for the menu', 'the context has the account description');
SELECT is((SELECT count(*)::int FROM ctx, jsonb_array_elements(j->'accounts') a WHERE a->>'code' = '9200'), 0, 'Uncategorized is not an account for a proposal');
SELECT is((SELECT l->>'bankName' FROM l10), 'Test Bank 0001', 'a line has the bank name');
SELECT ok(NOT has_function_privilege('authenticated', 'get_ai_categorization_context(uuid,integer)', 'execute')
      AND NOT has_function_privilege('anon', 'get_ai_categorization_context(uuid,integer)', 'execute'), 'only the edge function reads the context');

-- 3. The bank and the vendor as rule conditions.
INSERT INTO categorization_rules (id, restaurant_id, rule_name, applies_to, vendor_key, connected_bank_id, category_id) VALUES
  ('91000000-0000-0000-0000-0000000000f1', '91000000-0000-0000-0000-0000000000a1', 'Produce on bank 2', 'bank_transactions',
   'sample produce', '91000000-0000-0000-0000-0000000000c2', '91000000-0000-0000-0000-00000000ac03');
CREATE FUNCTION pg_temp.hit(t jsonb) RETURNS int LANGUAGE sql AS $$
  SELECT count(*)::int FROM find_matching_rules_for_bank_transaction('91000000-0000-0000-0000-0000000000a1', t) $$;
SELECT is(pg_temp.hit('{"description":"SAMPLE PRODUCE #7","amount":-5,"connected_bank_id":"91000000-0000-0000-0000-0000000000c2"}'), 1, 'the rule matches its vendor on its bank');
SELECT is(pg_temp.hit('{"description":"SAMPLE PRODUCE #7","amount":-5,"connected_bank_id":"91000000-0000-0000-0000-0000000000c1"}'), 0, 'the rule does not match a different bank');
SELECT is(pg_temp.hit('{"description":"OTHER VENDOR","amount":-5,"connected_bank_id":"91000000-0000-0000-0000-0000000000c2"}'), 0, 'the rule does not match a different vendor');
SELECT is(pg_temp.hit('{"description":"SAMPLE PRODUCE #7","amount":-5}'), 0, 'the rule does not match when the caller sends no bank');
SELECT throws_ok($$INSERT INTO categorization_rules (restaurant_id, rule_name, applies_to, connected_bank_id, category_id) VALUES
  ('91000000-0000-0000-0000-0000000000a1', 'x', 'bank_transactions', '91000000-0000-0000-0000-0000000000c3', '91000000-0000-0000-0000-00000000ac03')$$,
  '23503', NULL, 'a rule cannot use a bank of a different restaurant');
DELETE FROM categorization_rules WHERE id = '91000000-0000-0000-0000-0000000000f1';

-- 4. save_bank_proposals.
CREATE FUNCTION pg_temp.prop(n int, acct text, extra jsonb DEFAULT '{}') RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_array(jsonb_build_object(
    'transaction_id', pg_temp.id(n), 'source', 'ai', 'action', 'categorize',
    'account_id', '91000000-0000-0000-0000-00000000' || acct, 'confidence', 'low', 'reason', 'test',
    'fingerprint', (SELECT bank_txn_fingerprint(b) FROM bank_transactions b WHERE b.id = pg_temp.id(n))) || extra) $$;
SELECT is(save_bank_proposals('91000000-0000-0000-0000-0000000000a1', pg_temp.prop(10, 'ac02'), 'test-model'), 1, 'a proposal is saved');
SELECT is((SELECT suggested_category_id FROM bank_transactions WHERE id = pg_temp.id(10)), '91000000-0000-0000-0000-00000000ac02'::uuid, 'the line shows the proposal');
SELECT is((SELECT is_categorized FROM bank_transactions WHERE id = pg_temp.id(10)), false, 'a proposal does not post');
SELECT is((SELECT count(*)::int FROM journal_entries WHERE reference_id = pg_temp.id(10)), 0, 'a proposal writes nothing to the ledger');
SELECT is(save_bank_proposals('91000000-0000-0000-0000-0000000000a1', pg_temp.prop(10, 'ac04'), 'm'), 0, 'a proposal with an account that needs a person is not saved');
SELECT is(save_bank_proposals('91000000-0000-0000-0000-0000000000a1', pg_temp.prop(10, 'bc02'), 'm'), 0, 'a proposal with an account of a different restaurant is not saved');
SELECT is(save_bank_proposals('91000000-0000-0000-0000-0000000000a1', pg_temp.prop(10, 'ac02', '{"fingerprint":"old"}'), 'm'), 0, 'a proposal for an old version of the line is not saved');
SELECT is(save_bank_proposals('91000000-0000-0000-0000-0000000000a1', pg_temp.prop(1, 'ac03'), 'm'), 0, 'a line that has a category gets no proposal');
SELECT is((SELECT count(*)::int FROM bank_transaction_proposals WHERE transaction_id = pg_temp.id(10) AND status = 'pending'), 1, 'one proposal is pending');
SELECT ok(NOT has_function_privilege('authenticated', 'save_bank_proposals(uuid,jsonb,text)', 'execute'), 'only the edge function saves a proposal');

-- 5. Two equal corrections propose a rule.
-- Only this restaurant: a browser test can leave rows of its own.
CREATE TEMP VIEW my_rule_proposals AS SELECT * FROM categorization_rule_proposals WHERE restaurant_id = '91000000-0000-0000-0000-0000000000a1';
CREATE FUNCTION pg_temp.correct(n int, acct text) RETURNS void LANGUAGE sql AS $$
  UPDATE bank_transactions SET category_id = ('91000000-0000-0000-0000-00000000' || acct)::uuid, is_categorized = true WHERE id = pg_temp.id(n) $$;
SELECT set_config('request.jwt.claims', '{"sub":"91000000-0000-0000-0000-000000000001","role":"authenticated"}', true);
SELECT pg_temp.correct(10, 'ac03');
SELECT is((SELECT status FROM bank_transaction_proposals WHERE transaction_id = pg_temp.id(10)), 'corrected', 'a different choice is a correction');
SELECT is((SELECT count(*)::int FROM my_rule_proposals), 0, 'one correction proposes no rule');
UPDATE bank_transactions SET category_id = NULL, is_categorized = false WHERE id = pg_temp.id(10);
SELECT save_bank_proposals('91000000-0000-0000-0000-0000000000a1', pg_temp.prop(10, 'ac02'), 'm');
SELECT pg_temp.correct(10, 'ac03');
SELECT is((SELECT count(*)::int FROM my_rule_proposals), 0, 'two corrections of one line propose no rule');
SELECT pg_temp.txn(11, '2026-03-06 12:00+00', -80, 'SAMPLE PRODUCE #11');
SELECT save_bank_proposals('91000000-0000-0000-0000-0000000000a1', pg_temp.prop(11, 'ac02'), 'm');
SELECT pg_temp.correct(11, 'ac03');
SELECT is((SELECT array_agg(vendor_key || '/' || direction || '/' || status) FROM my_rule_proposals), ARRAY['sample produce/debit/open'], 'two equal corrections propose one rule');
SELECT is((SELECT count(*)::int FROM categorization_rules WHERE restaurant_id = '91000000-0000-0000-0000-0000000000a1'), 0, 'the rule does not exist before the user accepts it');

SELECT set_config('request.jwt.claims', '{"sub":"91000000-0000-0000-0000-000000000002","role":"authenticated"}', true);
SELECT throws_ok($$SELECT accept_rule_proposal((SELECT id FROM my_rule_proposals))$$, '42501', NULL, 'a user of a different restaurant cannot accept the rule');
SELECT set_config('request.jwt.claims', '{"sub":"91000000-0000-0000-0000-000000000003","role":"authenticated"}', true);
SELECT throws_ok($$SELECT accept_rule_proposal((SELECT id FROM my_rule_proposals))$$, '42501', NULL, 'a staff member cannot accept the rule');
SELECT set_config('request.jwt.claims', '{"sub":"91000000-0000-0000-0000-000000000004","role":"authenticated"}', true);
SELECT throws_ok($$SELECT accept_rule_proposal((SELECT id FROM my_rule_proposals), true)$$, '42501', NULL, 'an accountant cannot make a rule, as in the rules table');
SELECT throws_ok($$SELECT dismiss_rule_proposal((SELECT id FROM my_rule_proposals))$$, '42501', NULL, 'an accountant cannot dismiss a rule');
SELECT set_config('request.jwt.claims', '{"sub":"91000000-0000-0000-0000-000000000001","role":"authenticated"}', true);
SELECT accept_rule_proposal((SELECT id FROM my_rule_proposals));
SELECT is((SELECT vendor_key || '/' || transaction_type || '/' || auto_apply FROM categorization_rules WHERE restaurant_id = '91000000-0000-0000-0000-0000000000a1'),
  'sample produce/debit/false', 'the accepted rule does not post automatically');
SELECT ok(NOT has_function_privilege('anon', 'accept_rule_proposal(uuid,boolean)', 'execute'), 'an anonymous caller cannot accept a rule');

SELECT * FROM finish();
ROLLBACK;
