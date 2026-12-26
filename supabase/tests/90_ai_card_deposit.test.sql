-- A card deposit that waits for the register sales: docs/accounting/packages/10-ai.md. Invented data only.
-- Package 2 owns bank_line_waits_for_deposit. AI and rules must leave such a line.
BEGIN;
SELECT plan(9);
SET LOCAL role TO postgres;
INSERT INTO auth.users (id, email) VALUES ('98000000-0000-0000-0000-000000000001', 'aideposit-owner@example.com');
INSERT INTO restaurants (id, name, timezone) VALUES ('98000000-0000-0000-0000-0000000000a1', 'AI Deposit', 'America/Chicago');
INSERT INTO user_restaurants (user_id, restaurant_id, role) VALUES
  ('98000000-0000-0000-0000-000000000001', '98000000-0000-0000-0000-0000000000a1', 'owner')
ON CONFLICT (user_id, restaurant_id) DO UPDATE SET role = EXCLUDED.role;
INSERT INTO chart_of_accounts (id, restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance) VALUES
  ('98000000-0000-0000-0000-00000000ac01', '98000000-0000-0000-0000-0000000000a1', '1021', 'Checking One', 'asset', 'cash', 'debit'),
  ('98000000-0000-0000-0000-00000000ac02', '98000000-0000-0000-0000-0000000000a1', '1022', 'Checking Two', 'asset', 'cash', 'debit'),
  ('98000000-0000-0000-0000-00000000ac03', '98000000-0000-0000-0000-0000000000a1', '4000', 'Food Sales', 'revenue', 'food_sales', 'credit')
ON CONFLICT (restaurant_id, account_code) DO NOTHING;
INSERT INTO connected_banks (id, restaurant_id, stripe_financial_account_id, institution_name, ledger_account_id) VALUES
  ('98000000-0000-0000-0000-0000000000c1', '98000000-0000-0000-0000-0000000000a1', 'fa_aid_1', 'Test Bank', '98000000-0000-0000-0000-00000000ac01'),
  ('98000000-0000-0000-0000-0000000000c2', '98000000-0000-0000-0000-0000000000a1', 'fa_aid_2', 'Test Bank', '98000000-0000-0000-0000-00000000ac02');
INSERT INTO sales_posting_settings (restaurant_id, start_date) VALUES ('98000000-0000-0000-0000-0000000000a1', '2026-03-01');
INSERT INTO deposit_match_rules (restaurant_id, pos_source, rail, connected_bank_id, descriptor_pattern, settlement, lag_days_min, lag_days_max, fee_pct_min, fee_pct_max, source_config) VALUES
  ('98000000-0000-0000-0000-0000000000a1', 'toast', 'card', '98000000-0000-0000-0000-0000000000c1', 'DEMO DEP', 'net', 1, 3, 1, 4, '{"card_payment_type":"CREDIT"}');
CREATE FUNCTION pg_temp.id(n int) RETURNS uuid LANGUAGE sql AS $$ SELECT ('98000000-0000-0000-0000-00000001' || lpad(n::text, 4, '0'))::uuid $$;
CREATE FUNCTION pg_temp.txn(n int, bank int, amt numeric, dsc text, d text) RETURNS uuid LANGUAGE sql AS $$
  INSERT INTO bank_transactions (id, restaurant_id, connected_bank_id, stripe_transaction_id, transaction_date, description, amount)
  VALUES (pg_temp.id(n), '98000000-0000-0000-0000-0000000000a1', ('98000000-0000-0000-0000-0000000000c' || bank)::uuid, 'aid_' || n, (d || ' 12:00+00')::timestamptz, dsc, amt) RETURNING id $$;
CREATE FUNCTION pg_temp.propose(n int, extra jsonb) RETURNS int LANGUAGE sql AS $$
  SELECT save_bank_proposals('98000000-0000-0000-0000-0000000000a1', jsonb_build_array(jsonb_build_object('transaction_id', pg_temp.id(n), 'source', 'ai',
    'confidence', 'low', 'reason', 't', 'fingerprint', (SELECT bank_txn_fingerprint(b) FROM bank_transactions b WHERE b.id = pg_temp.id(n))) || extra)) $$;

-- The waiting deposit is the newest line, so it is first in each batch.
SELECT pg_temp.txn(1, 1, 97, 'DEMO DEP one', '2026-03-12');
SELECT pg_temp.txn(2, 1, 12, 'DEMO refund', '2026-03-10');
SELECT pg_temp.txn(3, 2, -97, 'OUT', '2026-03-09');
SELECT is(bank_line_waits_for_deposit(pg_temp.id(1)), true, 'the deposit waits for its match');
SELECT is(bank_line_waits_for_deposit(pg_temp.id(2)), false, 'the other line does not wait');
SELECT is((SELECT array_agg(l->>'id' ORDER BY l->>'id') FROM jsonb_array_elements(get_ai_categorization_context('98000000-0000-0000-0000-0000000000a1', 100)->'lines') l),
  ARRAY[pg_temp.id(2)::text, pg_temp.id(3)::text], 'AI does not see the waiting deposit');
SELECT is((SELECT l->'transfers' FROM jsonb_array_elements(get_ai_categorization_context('98000000-0000-0000-0000-0000000000a1', 100)->'lines') l WHERE l->>'id' = pg_temp.id(3)::text),
  '[]'::jsonb, 'the waiting deposit is not a transfer candidate');
SELECT is(pg_temp.propose(1, '{"action":"categorize","account_id":"98000000-0000-0000-0000-00000000ac03"}'), 0, 'the waiting deposit gets no proposal');
SELECT is(pg_temp.propose(3, jsonb_build_object('action', 'transfer', 'candidate_id', pg_temp.id(1))), 0, 'a transfer cannot take the waiting deposit');

-- Many waiting deposits must not fill the batch.
INSERT INTO categorization_rules (restaurant_id, rule_name, applies_to, description_pattern, description_match_type, category_id, auto_apply) VALUES
  ('98000000-0000-0000-0000-0000000000a1', 'Demo', 'bank_transactions', 'DEMO', 'contains', '98000000-0000-0000-0000-00000000ac03', true);
SELECT is((SELECT applied_count FROM apply_rules_to_bank_transactions_internal('98000000-0000-0000-0000-0000000000a1', 1)), 1, 'a batch of 1 posts the normal line');
SELECT is((SELECT array_agg(is_categorized ORDER BY id) FROM bank_transactions WHERE id IN (pg_temp.id(1), pg_temp.id(2))), ARRAY[false, true], 'the waiting deposit stays open');
SELECT is((SELECT rules_evaluated_at FROM bank_transactions WHERE id = pg_temp.id(1)), '-infinity'::timestamptz, 'a rule can take the deposit when the wait ends');
SELECT * FROM finish();
ROLLBACK;
