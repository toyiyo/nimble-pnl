-- The background job posts only a bank rule that the user turned on. Invented data only.
BEGIN;
SELECT plan(3);
SET LOCAL role TO postgres;
INSERT INTO restaurants (id, name) VALUES ('93000000-0000-0000-0000-0000000000a1', 'Auto Apply Test');
INSERT INTO chart_of_accounts (id, restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance) VALUES
  ('93000000-0000-0000-0000-00000000ac01', '93000000-0000-0000-0000-0000000000a1', '1000', 'Cash', 'asset', 'cash', 'debit'),
  ('93000000-0000-0000-0000-00000000ac02', '93000000-0000-0000-0000-0000000000a1', '6020', 'Rent', 'expense', 'rent', 'debit')
ON CONFLICT (restaurant_id, account_code) DO NOTHING;
INSERT INTO connected_banks (id, restaurant_id, stripe_financial_account_id, institution_name) VALUES
  ('93000000-0000-0000-0000-0000000000c1', '93000000-0000-0000-0000-0000000000a1', 'fa_autoapply_1', 'Test Bank');
INSERT INTO bank_transactions (id, restaurant_id, connected_bank_id, stripe_transaction_id, transaction_date, description, amount) VALUES
  ('93000000-0000-0000-0000-0000000000e1', '93000000-0000-0000-0000-0000000000a1', '93000000-0000-0000-0000-0000000000c1', 'autoapply_1', '2026-03-05 12:00+00', 'DEMO LANDLORD', -10),
  ('93000000-0000-0000-0000-0000000000e2', '93000000-0000-0000-0000-0000000000a1', '93000000-0000-0000-0000-0000000000c1', 'autoapply_2', '2026-03-05 12:00+00', 'DEMO LINEN', -10);
INSERT INTO categorization_rules (restaurant_id, rule_name, applies_to, description_pattern, description_match_type, category_id, auto_apply) VALUES
  ('93000000-0000-0000-0000-0000000000a1', 'On', 'bank_transactions', 'DEMO LANDLORD', 'contains', '93000000-0000-0000-0000-00000000ac02', true),
  ('93000000-0000-0000-0000-0000000000a1', 'Off', 'bank_transactions', 'DEMO LINEN', 'contains', '93000000-0000-0000-0000-00000000ac02', false);
SELECT set_config('request.jwt.claims', '', true);
SELECT drain_categorization_backlog();
SELECT is((SELECT is_categorized FROM bank_transactions WHERE stripe_transaction_id = 'autoapply_1'), true, 'the job posts the rule that is on');
SELECT is((SELECT is_categorized FROM bank_transactions WHERE stripe_transaction_id = 'autoapply_2'), false, 'the job does not post the rule that is off');
SELECT is((SELECT count(*)::int FROM journal_entries WHERE reference_id = '93000000-0000-0000-0000-0000000000e2'), 0, 'the rule that is off writes nothing to the ledger');
SELECT * FROM finish();
ROLLBACK;
