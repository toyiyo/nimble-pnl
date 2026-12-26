-- Tests: a sync claim never takes more rows than p_limit, with the worst plan.
-- Migration: 20261226130000_claim_sync_batch_limit.sql
--
-- The old functions used UPDATE ... WHERE id IN (SELECT ... LIMIT n FOR UPDATE
-- SKIP LOCKED). A nested loop semi join with no Materialize node runs that
-- subquery again for each outer row. Each run skips the row that the statement
-- changed before, so it returns the next due row, and the claim continues.

BEGIN;
SELECT plan(19);

-- ── Fixtures ─────────────────────────────────────────────────────────────────
ALTER TABLE public.restaurants       DISABLE ROW LEVEL SECURITY;
ALTER TABLE public.focus_connections DISABLE ROW LEVEL SECURITY;
ALTER TABLE public.revel_connections DISABLE ROW LEVEL SECURITY;

DELETE FROM public.focus_connections WHERE restaurant_id::text LIKE 'c9200000-%';
DELETE FROM public.revel_connections WHERE restaurant_id::text LIKE 'c9200000-%';
DELETE FROM public.restaurants       WHERE id::text LIKE 'c9200000-%';

-- The claim reads the whole table. Take all other due rows out of the due set.
UPDATE public.focus_connections c SET next_attempt_at = now() + interval '1 day'
 WHERE public._focus_connection_is_due(c);
UPDATE public.revel_connections c SET next_attempt_at = now() + interval '1 day'
 WHERE public._revel_connection_is_due(c);

INSERT INTO public.restaurants (id, name)
SELECT ('c9200000-0000-0000-0000-00000000000' || n)::uuid, 'Claim Limit ' || n
  FROM generate_series(1, 5) n;

-- Row 1 is the oldest. The over-claim needs the oldest row first in the table.
INSERT INTO public.focus_connections
  (id, restaurant_id, store_id, api_key, api_secret_encrypted, initial_sync_done,
   is_active, last_sync_time, timezone)
SELECT ('c9200000-aaaa-0000-0000-00000000000' || n)::uuid,
       ('c9200000-0000-0000-0000-00000000000' || n)::uuid,
       'limit-' || n, 'key', 'enc', true, true, now() - (10 - n) * interval '1 hour', 'America/Chicago'
  FROM generate_series(1, 5) n ORDER BY n;

INSERT INTO public.revel_connections
  (id, restaurant_id, revel_instance, establishment_id, api_key_encrypted,
   initial_sync_done, is_active, last_sync_time)
SELECT ('c9200000-bbbb-0000-0000-00000000000' || n)::uuid,
       ('c9200000-0000-0000-0000-00000000000' || n)::uuid,
       'limit' || n, 'est', 'enc', true, true, now() - (10 - n) * interval '1 hour'
  FROM generate_series(1, 5) n ORDER BY n;

-- ── Force the bad plan ───────────────────────────────────────────────────────
-- enable_sort is necessary: without it, Postgres can sort the ids and read the
-- subquery one time.
SET LOCAL enable_material  = off;
SET LOCAL enable_hashjoin  = off;
SET LOCAL enable_hashagg   = off;
SET LOCAL enable_mergejoin = off;
SET LOCAL enable_sort      = off;

-- ── Focus ────────────────────────────────────────────────────────────────────
SELECT is((SELECT count(*)::int FROM public.claim_focus_sync_batch(0)), 0, 'focus: claim(0) takes no row');
SELECT is((SELECT count(*)::int FROM public.claim_focus_sync_batch(-1)), 0, 'focus: claim(-1) takes no row');
SELECT is((SELECT count(*)::int FROM public.claim_focus_sync_batch(NULL)), 0, 'focus: claim(NULL) takes no row');
SELECT is(
  (SELECT array_agg(right(c.id::text, 1) ORDER BY c.id) FROM public.claim_focus_sync_batch(1) c),
  ARRAY['1'], 'focus: claim(1) takes only the oldest due row');
SELECT is(
  (SELECT array_agg(right(c.id::text, 1) ORDER BY c.id) FROM public.claim_focus_sync_batch(2) c),
  ARRAY['2', '3'], 'focus: claim(2) takes only the next 2 rows');
SELECT is(
  (SELECT count(*)::int FROM public.focus_connections
    WHERE id::text LIKE 'c9200000-aaaa-%' AND last_sync_time = now()),
  3, 'focus: only the 3 claimed rows have the claim marker');

-- Control: the old statement takes rows 4 and 5 with a limit of 1. If this
-- fails and the tests above pass, the settings no longer make the bad plan.
WITH old_form AS (
  UPDATE public.focus_connections SET last_sync_time = now()
   WHERE id IN (
     SELECT fc.id FROM public.focus_connections fc
      WHERE public._focus_connection_is_due(fc)
      ORDER BY fc.last_sync_time ASC NULLS FIRST
      LIMIT 1 FOR UPDATE SKIP LOCKED)
  RETURNING id
)
SELECT is(count(*)::int, 2, 'focus control: the old statement exceeds its limit with this plan') FROM old_form;

-- ── Revel ────────────────────────────────────────────────────────────────────
SELECT is((SELECT count(*)::int FROM public.claim_revel_sync_batch(0)), 0, 'revel: claim(0) takes no row');
SELECT is((SELECT count(*)::int FROM public.claim_revel_sync_batch(-1)), 0, 'revel: claim(-1) takes no row');
SELECT is((SELECT count(*)::int FROM public.claim_revel_sync_batch(NULL)), 0, 'revel: claim(NULL) takes no row');
SELECT is(
  (SELECT array_agg(right(c.id::text, 1) ORDER BY c.id) FROM public.claim_revel_sync_batch(1) c),
  ARRAY['1'], 'revel: claim(1) takes only the oldest due row');
SELECT is(
  (SELECT array_agg(right(c.id::text, 1) ORDER BY c.id) FROM public.claim_revel_sync_batch(2) c),
  ARRAY['2', '3'], 'revel: claim(2) takes only the next 2 rows');
SELECT is(
  (SELECT count(*)::int FROM public.revel_connections
    WHERE id::text LIKE 'c9200000-bbbb-%' AND last_sync_time = now()),
  3, 'revel: only the 3 claimed rows have the claim marker');

WITH old_form AS (
  UPDATE public.revel_connections SET last_sync_time = now()
   WHERE id IN (
     SELECT rc.id FROM public.revel_connections rc
      WHERE public._revel_connection_is_due(rc)
      ORDER BY rc.last_sync_time ASC NULLS FIRST
      LIMIT 1 FOR UPDATE SKIP LOCKED)
  RETURNING id
)
SELECT is(count(*)::int, 2, 'revel control: the old statement exceeds its limit with this plan') FROM old_form;

-- ── Rights: only the server can claim ────────────────────────────────────────
SELECT ok(NOT has_function_privilege('authenticated', 'public.claim_focus_sync_batch(integer)', 'EXECUTE'),
  'authenticated cannot execute claim_focus_sync_batch');
SELECT ok(has_function_privilege('service_role', 'public.claim_focus_sync_batch(integer)', 'EXECUTE'),
  'service_role can execute claim_focus_sync_batch');
SELECT ok(NOT has_function_privilege('anon', 'public.claim_revel_sync_batch(integer)', 'EXECUTE'),
  'anon cannot execute claim_revel_sync_batch');
SELECT ok(NOT has_function_privilege('authenticated', 'public.claim_revel_sync_batch(integer)', 'EXECUTE'),
  'authenticated cannot execute claim_revel_sync_batch');
SELECT ok(has_function_privilege('service_role', 'public.claim_revel_sync_batch(integer)', 'EXECUTE'),
  'service_role can execute claim_revel_sync_batch');

SELECT * FROM finish();
ROLLBACK;
