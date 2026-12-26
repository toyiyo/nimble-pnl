-- The Focus and Revel sync claims never take more rows than p_limit.
--
-- Design: docs/superpowers/specs/2026-12-26-claim-sync-batch-limit-design.md
--
-- The old form was UPDATE ... WHERE id IN (SELECT ... LIMIT n FOR UPDATE SKIP
-- LOCKED). Postgres can run that subquery again for each outer row. Each run
-- skips the rows that the statement changed before. It returns the next due
-- rows. A claim of 1 could take all due rows.
--
-- The CTE runs one time, with each plan. AS MATERIALIZED makes that explicit. Do
-- not put the subquery back in the WHERE clause.
--
-- The claim is still one statement. Two separate statements open the race that
-- SKIP LOCKED closes. last_sync_time is still the claim marker.

CREATE OR REPLACE FUNCTION public.claim_focus_sync_batch(p_limit integer DEFAULT 5)
RETURNS SETOF public.focus_connections
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  WITH picked AS MATERIALIZED (
    SELECT due.id
      FROM public.focus_connections due
     WHERE public._focus_connection_is_due(due)
     ORDER BY due.last_sync_time ASC NULLS FIRST
     LIMIT GREATEST(COALESCE(p_limit, 0), 0)
     FOR UPDATE SKIP LOCKED
  )
  UPDATE public.focus_connections fc
     SET last_sync_time = now()
    FROM picked
   WHERE fc.id = picked.id
  RETURNING fc.*;
$$;

CREATE OR REPLACE FUNCTION public.claim_revel_sync_batch(p_limit integer DEFAULT 5)
RETURNS SETOF public.revel_connections
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  WITH picked AS MATERIALIZED (
    SELECT due.id
      FROM public.revel_connections due
     WHERE public._revel_connection_is_due(due)
     ORDER BY due.last_sync_time ASC NULLS FIRST
     LIMIT GREATEST(COALESCE(p_limit, 0), 0)
     FOR UPDATE SKIP LOCKED
  )
  UPDATE public.revel_connections rc
     SET last_sync_time = now()
    FROM picked
   WHERE rc.id = picked.id
  RETURNING rc.*;
$$;

-- The rights stay the same: only the server can claim.
REVOKE ALL ON FUNCTION public.claim_focus_sync_batch(integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.claim_revel_sync_batch(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_focus_sync_batch(integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.claim_revel_sync_batch(integer) TO service_role;
