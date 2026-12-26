-- Task 22. Query cost check for get_commission_lines (design D3).
--
-- Run each step on production with the read-only supabase-prod MCP
-- (mcp__supabase-prod__execute_sql). Run one statement for each call.
-- Every statement is a SELECT or an EXPLAIN of a STABLE function. No step writes data.
--
-- Replace the placeholders after step 2:
--   <RESTAURANT_ID>  the restaurant_id from step 2
--   <RULES_JSON>     the rules_json from step 3
--   <END_DATE>       the max_date from step 2
--   <OWNER_ID>       the user_id from step 2b
--
-- Warning: get_commission_lines is SECURITY INVOKER and checks
-- user_has_capability(..., 'view:payroll') with auth.uid(). The MCP role has
-- no auth.uid(), so a plain call raises "view:payroll is required".
-- Step 4 sets request.jwt.claims for one statement only (set_config with
-- is_local = true). The function then runs as the owner, with the owner's RLS.
-- The setting ends with the statement. It writes no data.

-- Step 1. Show the role. If bypass_rls is false, step 5 obeys RLS and can read 0 rows.
SELECT current_user, r.rolbypassrls AS bypass_rls
  FROM pg_roles r
 WHERE r.rolname = current_user;

-- Step 2. Find the largest Focus restaurant: the most item lines in the last 93 days.
SELECT foi.restaurant_id,
       count(*)               AS item_lines_93d,
       max(foi.business_date) AS max_date
  FROM public.focus_order_items foi
  JOIN public.focus_connections fc ON fc.restaurant_id = foi.restaurant_id
 WHERE foi.business_date >= current_date - 93
 GROUP BY foi.restaurant_id
 ORDER BY item_lines_93d DESC
 LIMIT 3;

-- Step 2b. Find an owner of that restaurant. Step 4 runs as this user.
SELECT ur.user_id
  FROM public.user_restaurants ur
 WHERE ur.restaurant_id = '<RESTAURANT_ID>'::uuid
   AND ur.role = 'owner'
 LIMIT 1;

-- Step 3. Make preview rules from the 25 top items of that restaurant.
-- A preview stops the early exit, so the full calculation runs.
-- 25 rules is more than a real restaurant sets up, so the cost is an upper bound.
SELECT jsonb_agg(jsonb_build_object('item_name', t.name,
                                    'rate_type', 'percent',
                                    'rate', 5)) AS rules_json
  FROM (SELECT min(foi.name) AS name
          FROM public.focus_order_items foi
         WHERE foi.restaurant_id = '<RESTAURANT_ID>'::uuid
           AND foi.business_date >= current_date - 93
           AND foi.parent_key IS NULL
           AND NOT foi.is_modifier
           AND foi.price > 0
           AND NOT public._focus_is_fee_item(foi.name)
         GROUP BY public.commission_item_key(foi.name)
         ORDER BY count(*) DESC
         LIMIT 25) t;

-- Step 4a. The full function, 14 days.
-- plpgsql hides the inner plan. This gives the total time and buffers.
EXPLAIN (ANALYZE, BUFFERS)
SELECT public.get_commission_lines(
  '<RESTAURANT_ID>'::uuid,
  '<END_DATE>'::date - 13,
  '<END_DATE>'::date,
  '<RULES_JSON>'::jsonb
)
  FROM (SELECT set_config('request.jwt.claims',
                          '{"sub":"<OWNER_ID>","role":"authenticated"}', true)) AS c;

-- Step 4b. The full function, 93 days.
EXPLAIN (ANALYZE, BUFFERS)
SELECT public.get_commission_lines(
  '<RESTAURANT_ID>'::uuid,
  '<END_DATE>'::date - 92,
  '<END_DATE>'::date,
  '<RULES_JSON>'::jsonb
)
  FROM (SELECT set_config('request.jwt.claims',
                          '{"sub":"<OWNER_ID>","role":"authenticated"}', true)) AS c;

-- Step 4c. The early exit: no preview and no commission_rules row.
-- Expect one index probe and a time under 1 ms.
EXPLAIN (ANALYZE, BUFFERS)
SELECT public.get_commission_lines(
  '<RESTAURANT_ID>'::uuid,
  '<END_DATE>'::date - 13,
  '<END_DATE>'::date
)
  FROM (SELECT set_config('request.jwt.claims',
                          '{"sub":"<OWNER_ID>","role":"authenticated"}', true)) AS c;

-- Step 5. The inner lines and groups query of D3, 93 days.
-- This shows the index use that step 4 hides. Change 92 to 13 for 14 days.
-- Expect an index scan on focus_order_items_rid_date_idx, a hash semi-join on
-- the rule keys, and a join to focus_orders on its unique key.
EXPLAIN (ANALYZE, BUFFERS)
WITH rules AS (
  SELECT DISTINCT public.commission_item_key(e->>'item_name') AS item_key
    FROM jsonb_array_elements('<RULES_JSON>'::jsonb) e
),
lines AS (
  SELECT foi.business_date,
         foi.pos_employee_id,
         public.commission_item_key(foi.name) AS item_key,
         GREATEST(foi.price - abs(COALESCE(foi.discount_amount, 0)), 0) AS net
    FROM public.focus_order_items foi
    JOIN public.focus_orders fo
      ON fo.restaurant_id  = foi.restaurant_id
     AND fo.business_date  = foi.business_date
     AND fo.focus_check_id = foi.focus_check_id
   WHERE foi.restaurant_id = '<RESTAURANT_ID>'::uuid
     AND foi.business_date BETWEEN '<END_DATE>'::date - 92 AND '<END_DATE>'::date
     AND public.commission_item_key(foi.name) IN (SELECT item_key FROM rules)
     AND NOT fo.is_voided
     AND NOT public._focus_is_fee_item(foi.name)
     AND lower(foi.name) IS DISTINCT FROM 'end of item'
     AND foi.parent_key IS NULL
     AND NOT foi.is_modifier
     AND foi.price IS NOT NULL
     AND foi.price > 0
)
SELECT business_date, pos_employee_id, item_key,
       count(*)                       AS line_count,
       sum(net)                       AS net_sum,
       count(*) FILTER (WHERE net > 0) AS paid_count
  FROM lines
 GROUP BY business_date, pos_employee_id, item_key;

-- The design sets no time limit. Put the Execution Time and the buffers of
-- steps 4a, 4b, 4c and 5 in the PR. A sequential scan on focus_order_items
-- in step 5 is a finding: record it in the PR for a decision.
