-- Sales posting: the data that an owner needs before the start.
-- Design: docs/superpowers/specs/2026-12-26-sales-posting-clarity-design.md

-- 1. The accounts and the register categories. The new columns need a new function.
--    is_required, is_ready: the poster needs this account, and it can use it now.
--    example_items: the 3 most sold items of a category. Some registers send a category
--    with no name.
--    A saved category shows also with no sale in the 90 days, because its next sale uses it.
--    A register category with the name of a main row, for example 'fee', has the same key.
--    The main row then shows, and not a second row.
DROP FUNCTION public.suggest_sales_posting_accounts(uuid);
CREATE FUNCTION public.suggest_sales_posting_accounts(p_restaurant_id uuid)
RETURNS TABLE (sort_order int, role text, qualifier text, label text, allowed_types text[],
               account_id uuid, suggested_account_id uuid, can_add boolean,
               is_required boolean, is_ready boolean, example_items text[])
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  -- A tax preparer cannot read unified_sales, so this role gets no item name.
  v_show_items boolean := NOT COALESCE(p_restaurant_id = ANY (tax_preparer_restaurant_ids()), false);
BEGIN
  PERFORM ledger_assert_access(p_restaurant_id, 'view:chart_of_accounts');
  RETURN QUERY
  WITH items AS (
    -- One read of the 90 days for the categories and for the delivery fee.
    SELECT CASE WHEN us.adjustment_type IS NULL THEN NULLIF(us.pos_category, '') END AS pos_category,
           us.item_name, count(*) AS sold,
           bool_or(us.parent_sale_id IS NULL AND COALESCE(us.adjustment_type, us.item_type, 'sale') = 'fee') AS has_fee
    FROM unified_sales us
    WHERE us.restaurant_id = p_restaurant_id AND us.sale_date >= CURRENT_DATE - 90
    GROUP BY 1, 2
  ),
  categories AS (
    SELECT i.pos_category, array_agg(i.item_name ORDER BY i.sold DESC, i.item_name)
             FILTER (WHERE i.place <= 3 AND i.item_name <> '' AND v_show_items) AS examples
    FROM (SELECT items.*, row_number() OVER (PARTITION BY items.pos_category ORDER BY items.sold DESC, items.item_name) AS place
          FROM items WHERE items.pos_category IS NOT NULL) i
    GROUP BY i.pos_category
    UNION ALL
    SELECT lr.qualifier, NULL
    FROM ledger_account_roles lr
    WHERE lr.restaurant_id = p_restaurant_id AND lr.role = 'sales'
      AND NOT EXISTS (SELECT 1 FROM items WHERE items.pos_category = lr.qualifier)
  ),
  wanted AS (
    SELECT s.sort_order, s.role, s.qualifier, s.label, s.allowed_types, s.name_pattern, NULL::text AS subtype, true AS can_add,
      -- The delivery fees have no default account. The other qualifiers use the main one.
      s.qualifier = '' OR (s.qualifier = 'fee' AND EXISTS (
        SELECT 1 FROM items i
        WHERE (i.has_fee OR i.pos_category = 'fee')
          AND NOT is_driver_tip_item(i.item_name) AND NOT is_delivery_markup_item(i.item_name))) AS is_required,
      sales_role_account(p_restaurant_id, s.role, s.qualifier) IS NOT NULL AS is_ready,
      NULL::text[] AS examples
    FROM sales_posting_roles() s
    UNION ALL
    SELECT 100, 'sales', c.pos_category, c.pos_category, sales_role_allowed_types('sales', c.pos_category),
      CASE WHEN c.pos_category ~* 'gift' THEN 'gift' END,
      CASE WHEN c.pos_category ~* '(alcohol|beer|wine|liquor|cocktail)' THEN 'alcohol_sales'
           WHEN c.pos_category ~* '(beverage|drink|soda|coffee)' THEN 'beverage_sales'
           WHEN c.pos_category ~* 'cater' THEN 'catering_income' END, false,
      false, sales_role_account(p_restaurant_id, 'sales', c.pos_category) IS NOT NULL, c.examples
    FROM categories c
    WHERE c.pos_category NOT IN (SELECT s.qualifier FROM sales_posting_roles() s WHERE s.role = 'sales')
  )
  SELECT w.sort_order, w.role, w.qualifier, w.label, w.allowed_types, r.account_id,
    (SELECT a.id FROM chart_of_accounts a
     WHERE a.restaurant_id = p_restaurant_id AND a.is_active AND a.account_type::text = ANY (w.allowed_types)
       AND (a.account_name ~* w.name_pattern OR a.account_subtype::text = w.subtype)
       AND NOT is_gift_redemption_account(a.account_name, a.account_type::text)
     ORDER BY a.account_code LIMIT 1),
    w.can_add, w.is_required, w.is_ready, w.examples
  FROM wanted w
  LEFT JOIN ledger_account_roles r ON r.restaurant_id = p_restaurant_id AND r.role = w.role AND r.qualifier = w.qualifier
  ORDER BY w.sort_order, w.label;
END $$;

-- 2. Each register with sales, also before the start. The period begins 90 days ago,
--    or at the start date when that is earlier, with a maximum of 365 days.
--    is_on is NULL without a choice. shared_days counts the days on which a different
--    register also has sales.
CREATE OR REPLACE FUNCTION public.get_sales_posting_sources(p_restaurant_id uuid)
RETURNS TABLE (pos_source text, is_on boolean, days integer, shared_days integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_start   date;
  v_sources jsonb;
BEGIN
  PERFORM ledger_assert_access(p_restaurant_id, 'view:transactions');
  SELECT s.start_date, s.sources INTO v_start, v_sources
  FROM sales_posting_settings s WHERE s.restaurant_id = p_restaurant_id;
  RETURN QUERY
  WITH sold AS (
    SELECT us.pos_system AS src, us.sale_date AS d
    FROM unified_sales us
    WHERE us.restaurant_id = p_restaurant_id
      AND us.sale_date >= GREATEST(LEAST(v_start, CURRENT_DATE - 90), CURRENT_DATE - 365)
    GROUP BY 1, 2
  )
  SELECT x.src, (v_sources->>x.src)::boolean, count(*)::int, (count(*) FILTER (WHERE x.n > 1))::int
  FROM (SELECT sold.*, count(*) OVER (PARTITION BY sold.d) AS n FROM sold) x
  GROUP BY x.src ORDER BY x.src;
END $$;

-- 3. The one rule for "a deposit in a sales account". A split deposit has one row for
--    each part. Internal: it has no access check, so only the functions below call it.
CREATE FUNCTION public._deposits_in_sales_accounts(p_restaurant_id uuid, p_start_date date)
RETURNS TABLE (row_key uuid, bank_transaction_id uuid, entry_day date, description text, amount numeric,
               account_id uuid, account_name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT c.row_key, bt.id, x.day, bt.description, c.amount, a.id, a.account_name
  FROM restaurants r
  JOIN bank_transactions bt ON bt.restaurant_id = r.id AND bt.amount > 0
    AND bt.transaction_date >= p_start_date - 1
  CROSS JOIN LATERAL (SELECT bank_txn_entry_day(bt.transaction_date, r.timezone) AS day) x
  CROSS JOIN LATERAL (
    SELECT bt.id AS row_key, bt.category_id AS category_id, bt.amount AS amount WHERE bt.is_split IS NOT TRUE
    UNION ALL
    SELECT sp.id, sp.category_id, sp.amount FROM bank_transaction_splits sp WHERE bt.is_split AND sp.transaction_id = bt.id
  ) c
  JOIN chart_of_accounts a ON a.id = c.category_id AND a.restaurant_id = r.id AND a.account_type = 'revenue'
  WHERE r.id = p_restaurant_id AND x.day >= p_start_date
    AND bt.excluded_reason IS NULL AND bt.status <> 'void'
    -- Interest and rebates are income, but they are not sales.
    AND (a.account_subtype::text IN ('sales', 'food_sales', 'beverage_sales', 'alcohol_sales', 'catering_income')
      OR is_gift_redemption_account(a.account_name, a.account_type::text)
      OR EXISTS (SELECT 1 FROM ledger_account_roles lr
                 WHERE lr.restaurant_id = p_restaurant_id AND lr.role = 'sales' AND lr.account_id = a.id));
$$;

-- The same rows as before. The rule moved to the function above.
CREATE OR REPLACE FUNCTION public.get_deposits_categorized_as_sales(p_restaurant_id uuid)
RETURNS TABLE (row_key uuid, bank_transaction_id uuid, entry_day date, description text, amount numeric,
               account_id uuid, account_name text, match_status text, total_count bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  PERFORM ledger_assert_access(p_restaurant_id, 'view:transactions');
  RETURN QUERY
  SELECT d.row_key, d.bank_transaction_id, d.entry_day, d.description, d.amount, d.account_id, d.account_name,
         card_deposit_lines(d.bank_transaction_id)->>'status', count(*) OVER ()
  FROM sales_posting_settings s
  CROSS JOIN LATERAL _deposits_in_sales_accounts(s.restaurant_id, s.start_date) d
  WHERE s.restaurant_id = p_restaurant_id
  ORDER BY d.entry_day DESC, d.bank_transaction_id
  LIMIT 90;
END $$;

-- The deposits that can count two times when sales posting starts on this date.
CREATE FUNCTION public.count_deposits_in_sales_accounts(p_restaurant_id uuid, p_start_date date)
RETURNS TABLE (deposit_count bigint, deposit_total numeric)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  PERFORM ledger_assert_access(p_restaurant_id, 'view:transactions');
  IF p_start_date IS NULL THEN
    RAISE EXCEPTION 'Give a start date';
  END IF;
  RETURN QUERY
  SELECT count(DISTINCT d.bank_transaction_id), COALESCE(sum(d.amount), 0)
  FROM _deposits_in_sales_accounts(p_restaurant_id, p_start_date) d;
END $$;

-- 4. The first start, with the register choices, in one transaction. A change after the
--    start uses save_sales_posting_settings and save_sales_posting_source.
CREATE FUNCTION public.start_sales_posting(
  p_restaurant_id uuid, p_start_date date, p_difference_limit numeric DEFAULT 5.00, p_sources jsonb DEFAULT '{}'::jsonb)
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_choice record;
BEGIN
  -- The access comes first, so an outsider cannot learn if sales posting is on.
  PERFORM ledger_assert_access(p_restaurant_id, 'edit:chart_of_accounts');
  PERFORM ledger_assert_access(p_restaurant_id);
  IF jsonb_typeof(p_sources) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'Give the register choices as an object';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_each(p_sources) e WHERE jsonb_typeof(e.value) <> 'boolean') THEN
    RAISE EXCEPTION 'Give true or false for each register';
  END IF;
  -- The lock of save_sales_posting_settings. Two starts at the same time take turns,
  -- so the second one sees the settings of the first.
  BEGIN
    PERFORM set_config('lock_timeout', '3s', true);
    PERFORM pg_advisory_xact_lock(hashtextextended('sales_posting_setup:' || p_restaurant_id, 0));
  EXCEPTION WHEN lock_not_available THEN
    RAISE EXCEPTION 'The register sync is busy. Try again in one minute';
  END;
  IF EXISTS (SELECT 1 FROM sales_posting_settings WHERE restaurant_id = p_restaurant_id) THEN
    RAISE EXCEPTION 'Sales posting already started. Refresh the page';
  END IF;

  PERFORM save_sales_posting_settings(p_restaurant_id, p_start_date, p_difference_limit);
  FOR v_choice IN SELECT e.key, e.value::boolean AS is_on FROM jsonb_each(p_sources) e ORDER BY e.key LOOP
    PERFORM save_sales_posting_source(p_restaurant_id, v_choice.key, v_choice.is_on);
  END LOOP;
END $$;

-- 5. All register categories back in the main sales account, in one transaction.
--    p_choices is the list that the person confirmed: {category: account id}. When a saved
--    choice is different, the function deletes nothing. The main rows keep their account.
CREATE FUNCTION public.reset_sales_category_accounts(p_restaurant_id uuid, p_choices jsonb)
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_deleted jsonb;
BEGIN
  PERFORM ledger_assert_access(p_restaurant_id, 'edit:chart_of_accounts');
  IF sales_role_account(p_restaurant_id, 'sales') IS NULL THEN
    RAISE EXCEPTION 'Choose the Sales account first';
  END IF;
  -- The delete returns the newest rows, so a change of a different person at the same
  -- time also makes the comparison fail.
  WITH deleted AS (
    DELETE FROM ledger_account_roles lr
    WHERE lr.restaurant_id = p_restaurant_id AND lr.role = 'sales'
      AND lr.qualifier NOT IN (SELECT s.qualifier FROM sales_posting_roles() s WHERE s.role = 'sales')
    RETURNING lr.qualifier, lr.account_id
  )
  SELECT COALESCE(jsonb_object_agg(d.qualifier, d.account_id), '{}') INTO v_deleted FROM deleted d;
  IF v_deleted IS DISTINCT FROM p_choices THEN
    RAISE EXCEPTION 'The accounts of the categories changed. Look at the list again' USING ERRCODE = 'LG043';
  END IF;
END $$;

-- 6. Rights
REVOKE ALL ON FUNCTION public.suggest_sales_posting_accounts(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._deposits_in_sales_accounts(uuid, date) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.count_deposits_in_sales_accounts(uuid, date) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.start_sales_posting(uuid, date, numeric, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.reset_sales_category_accounts(uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._deposits_in_sales_accounts(uuid, date) TO service_role;
GRANT EXECUTE ON FUNCTION public.suggest_sales_posting_accounts(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.count_deposits_in_sales_accounts(uuid, date) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.start_sales_posting(uuid, date, numeric, jsonb) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.reset_sales_category_accounts(uuid, jsonb) TO authenticated, service_role;
