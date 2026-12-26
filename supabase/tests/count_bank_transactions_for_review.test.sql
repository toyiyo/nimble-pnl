-- pgTAP coverage for 20261226130000_count_bank_transactions_for_review.sql.
-- All data is invented and exists only in this transaction.
BEGIN;
SELECT plan(9);

INSERT INTO auth.users (id, email) VALUES
  ('cb700000-0000-4000-8000-000000000001', 'cbt-owner@example.test'),
  ('cb700000-0000-4000-8000-000000000002', 'cbt-chef@example.test'),
  ('cb700000-0000-4000-8000-000000000003', 'cbt-outsider@example.test');
INSERT INTO public.restaurants (id, name) VALUES
  ('cb700000-0000-4000-8000-0000000000a1', 'Count Restaurant A'),
  ('cb700000-0000-4000-8000-0000000000b1', 'Count Restaurant B');
INSERT INTO public.user_restaurants (user_id, restaurant_id, role) VALUES
  ('cb700000-0000-4000-8000-000000000001', 'cb700000-0000-4000-8000-0000000000a1', 'owner'),
  ('cb700000-0000-4000-8000-000000000002', 'cb700000-0000-4000-8000-0000000000a1', 'chef'),
  ('cb700000-0000-4000-8000-000000000003', 'cb700000-0000-4000-8000-0000000000b1', 'owner');

-- The triggers of the ledger are not part of this test.
SET LOCAL session_replication_role = replica;
INSERT INTO public.bank_transactions
  (restaurant_id, connected_bank_id, stripe_transaction_id, transaction_date, description, amount,
   is_categorized, is_split, excluded_reason)
SELECT r::uuid, gen_random_uuid(), 'cbt-' || n, now(), 'Invented', -1, categorized, split, excluded
FROM (VALUES
  (1, 'cb700000-0000-4000-8000-0000000000a1', false, false, NULL),
  (2, 'cb700000-0000-4000-8000-0000000000a1', false, false, NULL),
  (3, 'cb700000-0000-4000-8000-0000000000a1', true,  false, NULL),
  (4, 'cb700000-0000-4000-8000-0000000000a1', false, true,  NULL),
  (5, 'cb700000-0000-4000-8000-0000000000a1', false, false, 'duplicate'),
  (6, 'cb700000-0000-4000-8000-0000000000b1', false, false, NULL)
) AS t(n, r, categorized, split, excluded);
SET LOCAL session_replication_role = origin;

SELECT ok(NOT has_function_privilege('anon', 'public.count_bank_transactions_for_review(uuid)', 'EXECUTE'),
  'anon cannot call the function');
SELECT ok(has_function_privilege('authenticated', 'public.count_bank_transactions_for_review(uuid)', 'EXECUTE'),
  'a signed-in user can call the function');
SELECT ok((SELECT prosecdef FROM pg_proc WHERE oid = 'public.count_bank_transactions_for_review(uuid)'::regprocedure),
  'the function does not run the access policy for each row');

SET LOCAL ROLE authenticated;

SELECT set_config('request.jwt.claims', '{"sub":"cb700000-0000-4000-8000-000000000001","role":"authenticated"}', true);
SELECT is(public.count_bank_transactions_for_review('cb700000-0000-4000-8000-0000000000a1'), 2::bigint,
  'the count leaves out categorized, split and excluded rows');
SELECT is(
  public.count_bank_transactions_for_review('cb700000-0000-4000-8000-0000000000a1'),
  (SELECT count(*) FROM public.bank_transactions
    WHERE restaurant_id = 'cb700000-0000-4000-8000-0000000000a1'
      AND is_categorized = false AND is_split = false AND excluded_reason IS NULL),
  'the count is equal to the count through the access policy');
SELECT throws_ok(
  $$SELECT public.count_bank_transactions_for_review('cb700000-0000-4000-8000-0000000000b1')$$,
  '42501', NULL, 'an owner cannot count the rows of another restaurant');

SELECT set_config('request.jwt.claims', '{"sub":"cb700000-0000-4000-8000-000000000002","role":"authenticated"}', true);
SELECT throws_ok(
  $$SELECT public.count_bank_transactions_for_review('cb700000-0000-4000-8000-0000000000a1')$$,
  '42501', NULL, 'a chef cannot count the bank transactions');

SELECT set_config('request.jwt.claims', '{"sub":"cb700000-0000-4000-8000-000000000003","role":"authenticated"}', true);
SELECT is(public.count_bank_transactions_for_review('cb700000-0000-4000-8000-0000000000b1'), 1::bigint,
  'the owner of the other restaurant sees only their own rows');

SELECT throws_ok(
  $$SELECT public.count_bank_transactions_for_review(NULL)$$,
  '42501', NULL, 'a call with no restaurant fails');

RESET ROLE;
SELECT * FROM finish();
ROLLBACK;
