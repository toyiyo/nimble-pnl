-- The income statement by brand, and the franchise export.
-- Design: docs/accounting/packages/09-brand.md.
-- The section and the sign of each account come from
-- get_income_statement_accounts (package 3). This file has no copy of them.

-- The sections that each total of the income statement adds. use_effect: add
-- the change of the income, not the amount of the line.
CREATE FUNCTION public.ledger_income_total_sections()
RETURNS TABLE (line_key text, sections text[], use_effect boolean)
LANGUAGE sql IMMUTABLE SET search_path TO 'public', 'pg_temp' AS $$
  VALUES
      ('net_sales',              ARRAY['sales'], false),
      ('total_cogs',             ARRAY['cogs'], false),
      ('gross_profit',           ARRAY['sales', 'cogs'], true),
      ('total_labor',            ARRAY['labor'], false),
      ('prime_cost',             ARRAY['cogs', 'labor'], false),
      ('total_controllable',     ARRAY['controllable'], false),
      ('total_non_controllable', ARRAY['non_controllable'], false),
      ('operating_income',       ARRAY['sales', 'cogs', 'labor', 'controllable', 'non_controllable'], true),
      ('total_other',            ARRAY['other'], false),
      ('net_income',             ARRAY['sales', 'cogs', 'labor', 'controllable', 'non_controllable', 'other'], true);
$$;
REVOKE ALL ON FUNCTION public.ledger_income_total_sections() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ledger_income_total_sections() TO service_role;

-- One statement makes all rows, in one snapshot (LedgerBrand_TwoSnapshots.cfg).
-- amount = direct_amount + shared_amount on each account and total row.
CREATE FUNCTION public.get_income_statement_by_segment(p_restaurant_id uuid, p_start date, p_end date)
RETURNS TABLE (
  line_order integer, section text, line_type text, line_key text,
  account_id uuid, account_code text, account_name text, is_active boolean, amount numeric,
  segment_id uuid, segment_name text, direct_amount numeric, shared_amount numeric,
  column_order integer, column_type text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
#variable_conflict use_column
BEGIN
  PERFORM ledger_assert_access(p_restaurant_id, 'view:financial_statements');
  IF p_start IS NULL OR p_end IS NULL OR p_end < p_start THEN
    RAISE EXCEPTION 'The period is not correct' USING ERRCODE = '22023';
  END IF;
  IF p_end >= p_start + interval '5 years' THEN
    RAISE EXCEPTION 'The period has a maximum of 5 years' USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
  WITH acc AS MATERIALIZED (
    SELECT a.*, coa.shared_segment_id
    FROM get_income_statement_accounts(p_restaurant_id) a
    JOIN chart_of_accounts coa ON coa.id = a.account_id
  ), statement AS MATERIALIZED (
    SELECT * FROM get_income_statement(p_restaurant_id, p_start, p_end)
  ), activity AS MATERIALIZED (
    -- Full calendar months: the share of a part of a month is the share of the month.
    SELECT date_trunc('month', je.entry_date)::date AS month, l.account_id, l.segment_id, a.section,
           sum(a.amount_sign * (l.credit_amount - l.debit_amount)) AS month_amount,
           COALESCE(sum(a.amount_sign * (l.credit_amount - l.debit_amount))
             FILTER (WHERE je.entry_date BETWEEN p_start AND p_end), 0) AS amt
    FROM journal_entries je
    JOIN journal_entry_lines l ON l.journal_entry_id = je.id
    JOIN acc a ON a.account_id = l.account_id
    WHERE je.restaurant_id = p_restaurant_id
      AND je.entry_date >= date_trunc('month', p_start)::date
      AND je.entry_date < (date_trunc('month', p_end) + interval '1 month')::date
    GROUP BY 1, 2, 3, 4
  ), segs AS MATERIALIZED (
    SELECT s.id, s.name, row_number() OVER (ORDER BY s.sort_order, s.name, s.id)::int AS pos
    FROM ledger_segments s
    WHERE s.restaurant_id = p_restaurant_id
      AND (s.is_active
        OR EXISTS (SELECT 1 FROM activity x WHERE x.segment_id = s.id AND (x.month_amount <> 0 OR x.amt <> 0))
        OR EXISTS (SELECT 1 FROM activity x JOIN acc a ON a.account_id = x.account_id
                   WHERE x.segment_id IS NULL AND x.amt <> 0 AND a.shared_segment_id = s.id))
  ), months AS (
    SELECT generate_series(date_trunc('month', p_start), date_trunc('month', p_end), interval '1 month')::date AS month
  ), net AS (
    SELECT m.month, s.id AS segment_id, s.pos,
           COALESCE((SELECT sum(x.month_amount) FROM activity x
                     WHERE x.month = m.month AND x.segment_id = s.id AND x.section = 'sales'), 0) AS net_sales
    FROM months m CROSS JOIN segs s
  ), shares AS MATERIALIZED (
    -- A brand with negative net sales has no share. A month with no positive
    -- total has no shares: NULL.
    SELECT n.month, n.segment_id, n.net_sales,
           CASE WHEN sum(n.net_sales) OVER w > 0
             THEN GREATEST(n.net_sales, 0) / sum(GREATEST(n.net_sales, 0)) OVER w END AS share,
           row_number() OVER (PARTITION BY n.month ORDER BY n.net_sales DESC, n.pos) AS rank
    FROM net n WINDOW w AS (PARTITION BY n.month)
  ), rounded AS (
    SELECT x.month, x.account_id, sh.segment_id, sh.rank, x.amt, round(x.amt * sh.share, 2) AS part
    FROM activity x
    JOIN shares sh ON sh.month = x.month AND sh.share IS NOT NULL
    JOIN acc a ON a.account_id = x.account_id AND a.shared_segment_id IS NULL
    WHERE x.segment_id IS NULL
  ), allocated AS (
    -- The owner gives all Shared amounts of this account to one brand.
    SELECT x.account_id, a.shared_segment_id AS segment_id, x.amt AS part
    FROM activity x JOIN acc a ON a.account_id = x.account_id
    WHERE x.segment_id IS NULL AND a.shared_segment_id IS NOT NULL
    UNION ALL
    -- The rest of the rounding goes to the brand with the largest share.
    SELECT account_id, segment_id,
           part + CASE WHEN rank = 1 THEN amt - sum(part) OVER (PARTITION BY month, account_id) ELSE 0 END AS part
    FROM rounded
  ), cols AS (
    SELECT pos AS ord, 'segment'::text AS type, id AS segment_id, name FROM segs
    UNION ALL SELECT (SELECT count(*)::int FROM segs) + 1, 'shared', NULL, 'Shared'
    UNION ALL SELECT (SELECT count(*)::int FROM segs) + 2, 'total', NULL, 'Total'
  ), parts AS (
    SELECT account_id, 'segment'::text AS type, segment_id, amt AS direct, 0::numeric AS shared FROM activity WHERE segment_id IS NOT NULL
    UNION ALL SELECT account_id, 'segment', segment_id, 0, part FROM allocated
    UNION ALL SELECT account_id, 'shared', NULL, amt, 0 FROM activity WHERE segment_id IS NULL
    UNION ALL SELECT account_id, 'shared', NULL, 0, -part FROM allocated
    UNION ALL SELECT account_id, 'total', NULL, amt, 0 FROM activity
  ), cells AS MATERIALIZED (
    SELECT account_id, type, segment_id, sum(direct) AS direct, sum(shared) AS shared
    FROM parts GROUP BY 1, 2, 3
  ), account_lines AS (
    -- An account that nets to zero still shows when a brand has an amount.
    SELECT a.section, a.account_id::text AS line_key,
           a.account_id, a.account_code, a.account_name, a.is_active
    FROM acc a
    LEFT JOIN statement st ON st.account_id = a.account_id AND st.line_type = 'account'
    WHERE st.account_id IS NOT NULL
       OR EXISTS (SELECT 1 FROM cells x WHERE x.account_id = a.account_id AND (x.direct <> 0 OR x.shared <> 0))
  ), column_sums AS (
    -- effect: the change of the income, whatever the sign of the section is.
    SELECT c.ord, a.section, sum(x.direct) AS direct, sum(x.shared) AS shared,
           sum(x.direct * a.amount_sign) AS direct_effect, sum(x.shared * a.amount_sign) AS shared_effect
    FROM cells x
    JOIN acc a ON a.account_id = x.account_id
    JOIN cols c ON c.type = x.type AND c.segment_id IS NOT DISTINCT FROM x.segment_id
    GROUP BY 1, 2
  ), total_lines AS (
    SELECT st.line_order, st.section, st.line_key, st.account_name, d.sections, d.use_effect
    FROM statement st
    JOIN ledger_income_total_sections() d ON d.line_key = st.line_key
    WHERE st.line_type = 'total'
  ), all_rows AS (
    SELECT 0 AS total_order, al.section, 'account'::text AS line_type, al.line_key, al.account_id, al.account_code,
           al.account_name, al.is_active, c.segment_id, c.name, COALESCE(x.direct, 0) AS direct,
           COALESCE(x.shared, 0) AS shared, c.ord, c.type, NULL::numeric AS fraction
    FROM account_lines al
    CROSS JOIN cols c
    LEFT JOIN cells x ON x.account_id = al.account_id AND x.type = c.type AND x.segment_id IS NOT DISTINCT FROM c.segment_id
    UNION ALL
    SELECT tl.line_order, tl.section, 'total', tl.line_key, NULL, NULL, tl.account_name, NULL, c.segment_id, c.name,
           COALESCE(sum(CASE WHEN tl.use_effect THEN cs.direct_effect ELSE cs.direct END), 0),
           COALESCE(sum(CASE WHEN tl.use_effect THEN cs.shared_effect ELSE cs.shared END), 0),
           c.ord, c.type, NULL
    FROM total_lines tl
    CROSS JOIN cols c
    LEFT JOIN column_sums cs ON cs.ord = c.ord AND cs.section = ANY (tl.sections)
    GROUP BY tl.line_order, tl.section, tl.line_key, tl.account_name, c.segment_id, c.name, c.ord, c.type
    UNION ALL
    SELECT 0, 'shares', 'share', 'share:' || to_char(m.month, 'YYYY-MM'), NULL, NULL,
           'Share of net sales ' || to_char(m.month, 'YYYY-MM')
             || CASE WHEN EXISTS (SELECT 1 FROM shares z WHERE z.month = m.month AND z.share IS NOT NULL) THEN '' ELSE ' (not divided)' END, NULL, c.segment_id, c.name,
           CASE c.type
             WHEN 'segment' THEN sh.net_sales
             ELSE COALESCE((SELECT sum(x.month_amount) FROM activity x WHERE x.month = m.month AND x.section = 'sales'
                            AND (c.type = 'total' OR x.segment_id IS NULL)), 0) END,
           0, c.ord, c.type,
           CASE c.type
             WHEN 'segment' THEN COALESCE(sh.share, 0)
             WHEN 'total' THEN 1
             ELSE CASE WHEN EXISTS (SELECT 1 FROM shares z WHERE z.month = m.month AND z.share IS NOT NULL) THEN 0 ELSE 1 END END
    FROM months m
    CROSS JOIN cols c
    LEFT JOIN shares sh ON sh.month = m.month AND sh.segment_id = c.segment_id
  )
  -- get_income_statement numbers only the lines that it shows, so its numbers
  -- do not fit here. The order of the sections comes from CONTRACTS.md.
  SELECT dense_rank() OVER (
           ORDER BY array_position(ARRAY['sales', 'cogs', 'labor', 'controllable', 'non_controllable', 'other', 'shares'], r.section),
                    r.total_order, r.account_code, r.line_key)::int,
         r.section, r.line_type, r.line_key, r.account_id, r.account_code, r.account_name, r.is_active,
         COALESCE(r.fraction, r.direct + r.shared), r.segment_id, r.name, r.direct, r.shared, r.ord, r.type
  FROM all_rows r
  ORDER BY 1, r.ord;
END $$;

-- ---------------------------------------------------------------------------
-- The export layouts
-- ---------------------------------------------------------------------------

CREATE FUNCTION public.ledger_is_uuid_list(p_list jsonb)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path TO 'public', 'pg_temp' AS $$
  SELECT CASE WHEN jsonb_typeof(p_list) = 'array' THEN NOT EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_list) e
    WHERE jsonb_typeof(e) <> 'string' OR (e #>> '{}') !~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$')
  ELSE false END;
$$;

-- NULL means that the layout is correct. The CHECK below calls this function.
CREATE FUNCTION public.ledger_export_layout_error(p_definition jsonb)
RETURNS text LANGUAGE plpgsql IMMUTABLE SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_row jsonb;
  v_ids text[] := '{}';
  v_sections text[] := '{}';
BEGIN
  IF length(p_definition::text) > 200000 THEN
    RETURN 'The layout is too large';
  END IF;
  IF jsonb_typeof(p_definition) IS DISTINCT FROM 'object' OR jsonb_typeof(p_definition -> 'rows') IS DISTINCT FROM 'array' THEN
    RETURN 'The layout has no rows';
  END IF;
  IF jsonb_array_length(p_definition -> 'rows') NOT BETWEEN 1 AND 500 THEN
    RETURN 'A layout has 1 to 500 rows';
  END IF;
  IF p_definition ? 'not_captured' THEN
    IF NOT ledger_is_uuid_list(p_definition -> 'not_captured') THEN
      RETURN 'The list of accounts that are not captured is not correct';
    END IF;
    v_ids := ARRAY(SELECT jsonb_array_elements_text(p_definition -> 'not_captured'));
  END IF;
  FOR v_row IN SELECT value FROM jsonb_array_elements(p_definition -> 'rows') LOOP
    IF jsonb_typeof(v_row) <> 'object'
       OR COALESCE(v_row ->> 'type', '') NOT IN ('heading', 'section', 'accounts', 'total', 'subtotal', 'result', 'shares', 'blank') THEN
      RETURN 'A row has an unknown type';
    END IF;
    IF length(COALESCE(v_row ->> 'label', '')) > 200 OR length(COALESCE(v_row ->> 'code', '')) > 50 THEN
      RETURN 'A label or a code is too long';
    END IF;
    IF v_row ->> 'type' IN ('heading', 'accounts', 'total', 'subtotal', 'result') AND btrim(COALESCE(v_row ->> 'label', '')) = '' THEN
      RETURN 'A row has no label';
    END IF;
    IF v_row ? 'negate' AND jsonb_typeof(v_row -> 'negate') <> 'boolean' THEN
      RETURN 'The value of negate is not true or false';
    END IF;
    IF v_row ->> 'type' = 'section' THEN
      IF COALESCE(v_row ->> 'section', '') NOT IN ('sales', 'cogs', 'labor', 'controllable', 'non_controllable', 'other') THEN
        RETURN 'A row has an unknown section';
      END IF;
      v_sections := v_sections || (v_row ->> 'section');
    ELSIF v_row ->> 'type' = 'total' THEN
      IF COALESCE(v_row ->> 'line_key', '') NOT IN ('net_sales', 'total_cogs', 'gross_profit', 'total_labor', 'prime_cost',
          'total_controllable', 'total_non_controllable', 'operating_income', 'total_other', 'net_income') THEN
        RETURN 'A row has an unknown total';
      END IF;
    ELSIF v_row ->> 'type' = 'accounts' THEN
      IF NOT ledger_is_uuid_list(v_row -> 'account_ids') THEN
        RETURN 'A row has an account list that is not correct';
      END IF;
      v_ids := v_ids || ARRAY(SELECT jsonb_array_elements_text(v_row -> 'account_ids'));
    END IF;
  END LOOP;
  IF (SELECT count(*) <> count(DISTINCT x) FROM unnest(v_ids) x) THEN
    RETURN 'An account is in the layout two times';
  END IF;
  IF (SELECT count(*) <> count(DISTINCT x) FROM unnest(v_sections) x) THEN
    RETURN 'A section is in the layout two times';
  END IF;
  RETURN NULL;
END $$;

CREATE TABLE public.ledger_export_layouts (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  name          text NOT NULL CHECK (btrim(name) <> '' AND length(name) <= 100),
  segment_id    uuid,  -- the chart of lines of one brand. NULL: one layout for all columns
  definition    jsonb NOT NULL CHECK (public.ledger_export_layout_error(definition) IS NULL),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (restaurant_id, name),
  UNIQUE (restaurant_id, segment_id),
  FOREIGN KEY (segment_id, restaurant_id) REFERENCES public.ledger_segments (id, restaurant_id)
);
CREATE INDEX idx_ledger_export_layouts_segment ON public.ledger_export_layouts (segment_id);
ALTER TABLE public.ledger_export_layouts ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Members view ledger export layouts" ON public.ledger_export_layouts FOR SELECT TO authenticated
  USING (public.user_has_capability(restaurant_id, 'view:financial_statements'));
CREATE POLICY "Editors manage ledger export layouts" ON public.ledger_export_layouts FOR ALL TO authenticated
  USING (public.user_has_capability(restaurant_id, 'edit:chart_of_accounts'))
  WITH CHECK (public.user_has_capability(restaurant_id, 'edit:chart_of_accounts'));
REVOKE ALL ON public.ledger_export_layouts FROM anon;

CREATE FUNCTION public.ledger_default_export_layout()
RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path TO 'public', 'pg_temp' AS $$
  SELECT '{"version": 1, "rows": [
    {"type": "heading", "label": "Sales"},
    {"type": "section", "section": "sales"},
    {"type": "total", "label": "Net sales", "line_key": "net_sales"},
    {"type": "heading", "label": "Cost of goods sold"},
    {"type": "section", "section": "cogs"},
    {"type": "total", "label": "Total cost of goods sold", "line_key": "total_cogs"},
    {"type": "total", "label": "Gross profit", "line_key": "gross_profit"},
    {"type": "heading", "label": "Labor"},
    {"type": "section", "section": "labor"},
    {"type": "total", "label": "Total labor", "line_key": "total_labor"},
    {"type": "total", "label": "Prime cost", "line_key": "prime_cost"},
    {"type": "heading", "label": "Controllable expenses"},
    {"type": "section", "section": "controllable"},
    {"type": "total", "label": "Total controllable expenses", "line_key": "total_controllable"},
    {"type": "heading", "label": "Non-controllable expenses"},
    {"type": "section", "section": "non_controllable"},
    {"type": "total", "label": "Total non-controllable expenses", "line_key": "total_non_controllable"},
    {"type": "total", "label": "Operating income", "line_key": "operating_income"},
    {"type": "heading", "label": "Other income and expenses"},
    {"type": "section", "section": "other"},
    {"type": "total", "label": "Total other", "line_key": "total_other"},
    {"type": "total", "label": "Net income", "line_key": "net_income"},
    {"type": "shares"}
  ]}'::jsonb;
$$;

-- Fill a layout. The page and the Excel file use the same rows. A layout of one
-- brand gives only the column of that brand. A stored layout ends with a
-- reconciliation: the net income in the books, each account that the layout
-- leaves out, and the result of the accounts in the layout. The result is the sum
-- of the accounts in the layout. The books and the other rows do not use it.
CREATE FUNCTION public.get_segment_export(p_restaurant_id uuid, p_start date, p_end date, p_layout_id uuid DEFAULT NULL)
RETURNS TABLE (
  row_order integer, row_type text, code text, label text, account_id uuid, line_key text,
  column_order integer, column_type text, segment_id uuid, segment_name text,
  amount numeric, direct_amount numeric)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
#variable_conflict use_column
DECLARE
  v_definition jsonb := ledger_default_export_layout();
  v_segment    uuid;
BEGIN
  PERFORM ledger_assert_access(p_restaurant_id, 'view:financial_statements');
  IF p_layout_id IS NOT NULL THEN
    SELECT l.definition, l.segment_id INTO v_definition, v_segment FROM ledger_export_layouts l
    WHERE l.id = p_layout_id AND l.restaurant_id = p_restaurant_id;
    IF v_definition IS NULL THEN
      RAISE EXCEPTION 'The export layout is not in this restaurant' USING ERRCODE = 'P0002';
    END IF;
  END IF;

  RETURN QUERY
  WITH report AS MATERIALIZED (
    SELECT * FROM get_income_statement_by_segment(p_restaurant_id, p_start, p_end) r
    WHERE v_segment IS NULL OR r.segment_id = v_segment
  ), cols AS MATERIALIZED (
    SELECT DISTINCT column_order, column_type, segment_id, segment_name FROM report
  ), layout AS MATERIALIZED (
    SELECT o.n, o.value ->> 'type' AS type,
           CASE WHEN o.value ->> 'type' = 'blank' THEN '' ELSE COALESCE(o.value ->> 'label', '') END AS label,
           o.value ->> 'code' AS code, o.value ->> 'section' AS section, o.value ->> 'line_key' AS line_key,
           CASE WHEN (o.value ->> 'negate')::boolean THEN -1 ELSE 1 END AS sign,
           CASE WHEN o.value ->> 'type' = 'accounts'
             THEN ARRAY(SELECT jsonb_array_elements_text(o.value -> 'account_ids'))::uuid[] END AS ids
    FROM jsonb_array_elements(v_definition -> 'rows') WITH ORDINALITY AS o(value, n)
  ), not_captured AS MATERIALIZED (
    SELECT jsonb_array_elements_text(COALESCE(v_definition -> 'not_captured', '[]'::jsonb))::uuid AS account_id
  ), placed AS MATERIALIZED (
    SELECT unnest(ids) AS account_id FROM layout
  ), detailed AS MATERIALIZED (
    SELECT DISTINCT r.section FROM report r JOIN placed x ON x.account_id = r.account_id
  ), accounts AS MATERIALIZED (
    -- effect: the change of the net income.
    SELECT r.*, r.amount * a.amount_sign AS effect, r.direct_amount * a.amount_sign AS direct_effect,
           CASE
             WHEN EXISTS (SELECT 1 FROM not_captured x WHERE x.account_id = r.account_id) THEN 'not_captured'
             WHEN EXISTS (SELECT 1 FROM placed x WHERE x.account_id = r.account_id) THEN 'placed'
             WHEN EXISTS (SELECT 1 FROM layout l WHERE l.type = 'section' AND l.section = r.section) THEN 'section'
             -- The total of the section holds the amount, if the layout has no
             -- row for an account of this section.
             WHEN NOT EXISTS (SELECT 1 FROM detailed d WHERE d.section = r.section)
              AND EXISTS (SELECT 1 FROM layout l WHERE l.type = 'total'
                          AND l.line_key = CASE r.section WHEN 'sales' THEN 'net_sales' ELSE 'total_' || r.section END) THEN 'total'
             ELSE 'not_in_layout' END AS place
    FROM report r
    JOIN get_income_statement_accounts(p_restaurant_id) a ON a.account_id = r.account_id
    WHERE r.line_type = 'account'
  ), left_out AS (
    SELECT * FROM accounts r
    WHERE r.place IN ('not_captured', 'not_in_layout')
      AND EXISTS (SELECT 1 FROM accounts z WHERE z.account_id = r.account_id AND (z.amount <> 0 OR z.direct_amount <> 0))
  ), excluded AS (
    -- The accounts that no total of the layout holds: the owner left them out,
    -- or the layout has rows for this section but not for this account.
    SELECT * FROM accounts r
    WHERE r.place = 'not_captured'
       OR (r.place = 'not_in_layout' AND EXISTS (SELECT 1 FROM detailed d WHERE d.section = r.section))
  ), account_rows AS MATERIALIZED (
    -- One row that adds some accounts. With no amount it still shows, with 0.
    SELECT l.n, 0 AS sub, NULL::text AS subcode, l.code, l.label, NULL::uuid AS account_id, NULL::text AS line_key, c.*,
           l.sign * COALESCE(sum(r.amount), 0) AS amount, l.sign * COALESCE(sum(r.direct_amount), 0) AS direct_amount
    FROM layout l
    CROSS JOIN cols c
    LEFT JOIN accounts r ON r.account_id = ANY (l.ids) AND r.column_order = c.column_order
    WHERE l.type = 'accounts'
    GROUP BY l.n, l.code, l.label, l.sign, c.column_order, c.column_type, c.segment_id, c.segment_name
    UNION ALL
    SELECT l.n, r.line_order, r.account_code, r.account_code, r.account_name, r.account_id, r.line_key,
           r.column_order, r.column_type, r.segment_id, r.segment_name, l.sign * r.amount, l.sign * r.direct_amount
    FROM layout l JOIN accounts r ON r.section = l.section AND r.place = 'section'
    WHERE l.type = 'section'
  ), filled AS (
    SELECT l.n, 0 AS sub, NULL::text AS subcode, l.type AS row_type, l.code, l.label, NULL::uuid AS account_id, NULL::text AS line_key,
           NULL::int AS column_order, NULL::text AS column_type, NULL::uuid AS segment_id, NULL::text AS segment_name,
           NULL::numeric AS amount, NULL::numeric AS direct_amount
    FROM layout l WHERE l.type IN ('heading', 'blank')
    UNION ALL
    SELECT a.n, a.sub, a.subcode, 'account', a.code, a.label, a.account_id, a.line_key,
           a.column_order, a.column_type, a.segment_id, a.segment_name, a.amount, a.direct_amount
    FROM account_rows a
    UNION ALL
    SELECT l.n, 0, NULL, 'total', l.code, l.label, NULL, r.line_key, r.column_order, r.column_type, r.segment_id, r.segment_name,
           l.sign * (r.amount - x.amount), l.sign * (r.direct_amount - x.direct_amount)
    FROM layout l
    JOIN report r ON r.line_type = 'total' AND r.line_key = l.line_key
    JOIN ledger_income_total_sections() t ON t.line_key = l.line_key
    CROSS JOIN LATERAL (
      SELECT COALESCE(sum(CASE WHEN t.use_effect THEN e.effect ELSE e.amount END), 0) AS amount,
             COALESCE(sum(CASE WHEN t.use_effect THEN e.direct_effect ELSE e.direct_amount END), 0) AS direct_amount
      FROM excluded e WHERE e.column_order = r.column_order AND e.section = ANY (t.sections)) x
    WHERE l.type = 'total'
    UNION ALL
    -- The account rows since the last title or subtotal.
    SELECT l.n, 0, NULL, 'total', l.code, l.label, NULL, 'subtotal', c.column_order, c.column_type, c.segment_id, c.segment_name,
           l.sign * COALESCE(sum(a.amount), 0), l.sign * COALESCE(sum(a.direct_amount), 0)
    FROM layout l
    CROSS JOIN cols c
    LEFT JOIN account_rows a ON a.column_order = c.column_order AND a.n < l.n
      AND a.n > COALESCE((SELECT max(p.n) FROM layout p WHERE p.type IN ('heading', 'subtotal') AND p.n < l.n), 0)
    WHERE l.type = 'subtotal'
    GROUP BY l.n, l.code, l.label, l.sign, c.column_order, c.column_type, c.segment_id, c.segment_name
    UNION ALL
    -- The result: as a row of the layout, and as the last row of the reconciliation.
    SELECT l.n, l.sub, NULL, l.row_type, l.code, l.label, NULL, 'franchise_result', c.column_order, c.column_type, c.segment_id, c.segment_name,
           l.sign * COALESCE(sum(a.effect), 0), l.sign * COALESCE(sum(a.direct_effect), 0)
    FROM (SELECT n, 0 AS sub, 'total' AS row_type, code, label, sign FROM layout WHERE type = 'result'
          UNION ALL SELECT 100002, 3, 'reconciliation', NULL, 'Result in the franchise report', 1 WHERE p_layout_id IS NOT NULL) l
    CROSS JOIN cols c
    LEFT JOIN accounts a ON a.column_order = c.column_order AND a.place IN ('placed', 'section', 'total')
    GROUP BY l.n, l.sub, l.row_type, l.code, l.label, l.sign, c.column_order, c.column_type, c.segment_id, c.segment_name
    UNION ALL
    -- The page always shows the percentages.
    SELECT COALESCE((SELECT min(l.n) FROM layout l WHERE l.type = 'shares'), 100001), r.line_order, NULL, 'share', NULL, r.account_name,
           NULL, r.line_key, r.column_order, r.column_type, r.segment_id, r.segment_name, r.amount, r.direct_amount
    FROM report r WHERE r.line_type = 'share'
    UNION ALL
    SELECT 100000, r.line_order, r.account_code, 'not_in_layout', r.account_code, r.account_name, r.account_id, r.line_key,
           r.column_order, r.column_type, r.segment_id, r.segment_name, r.amount, r.direct_amount
    FROM left_out r WHERE r.place = 'not_in_layout'
    UNION ALL
    SELECT 100002, 0, NULL, 'reconciliation', NULL, 'Net income in the books', NULL, 'book_net_income',
           r.column_order, r.column_type, r.segment_id, r.segment_name, r.amount, r.direct_amount
    FROM report r WHERE r.line_type = 'total' AND r.line_key = 'net_income' AND p_layout_id IS NOT NULL
    UNION ALL
    -- A cost that the layout leaves out increases the result.
    SELECT 100002, CASE r.place WHEN 'not_captured' THEN 1 ELSE 2 END, lpad(r.line_order::text, 6, '0') || r.account_code,
           'reconciliation', r.account_code, r.account_name, r.account_id, r.place,
           r.column_order, r.column_type, r.segment_id, r.segment_name, -r.effect, -r.direct_effect
    FROM left_out r WHERE p_layout_id IS NOT NULL
  )
  SELECT dense_rank() OVER (ORDER BY f.n, f.sub, f.subcode, f.account_id)::int, f.row_type, f.code, f.label, f.account_id, f.line_key,
         f.column_order, f.column_type, f.segment_id, f.segment_name, f.amount, f.direct_amount
  FROM filled f
  ORDER BY 1, f.column_order;
END $$;

-- The API returns a maximum of 1000 rows (max_rows). A report with many
-- accounts and brands is longer. One JSON value has no such limit.
CREATE FUNCTION public.get_income_statement_by_segment_json(p_restaurant_id uuid, p_start date, p_end date)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT COALESCE(jsonb_agg(to_jsonb(r) ORDER BY r.line_order, r.account_code, r.column_order), '[]'::jsonb)
  FROM get_income_statement_by_segment(p_restaurant_id, p_start, p_end) r;
$$;

CREATE FUNCTION public.get_segment_export_json(p_restaurant_id uuid, p_start date, p_end date, p_layout_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT COALESCE(jsonb_agg(to_jsonb(r) ORDER BY r.row_order, r.column_order), '[]'::jsonb)
  FROM get_segment_export(p_restaurant_id, p_start, p_end, p_layout_id) r;
$$;

-- All brand layouts in one snapshot, with a summary for the restaurant:
-- {"layouts": [{layout_id, name, segment_id, segment_name, rows}], "reconciliation": [rows]}.
-- The rows have the shape of get_segment_export.
CREATE FUNCTION public.get_franchise_export(p_restaurant_id uuid, p_start date, p_end date)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_result jsonb;
BEGIN
  PERFORM ledger_assert_access(p_restaurant_id, 'view:financial_statements');
  WITH exports AS MATERIALIZED (
    SELECT l.id, l.name, l.segment_id, s.name AS segment_name, s.sort_order,
           get_segment_export_json(p_restaurant_id, p_start, p_end, l.id) AS rows
    FROM ledger_export_layouts l JOIN ledger_segments s ON s.id = l.segment_id
    WHERE l.restaurant_id = p_restaurant_id
  ), results AS (
    SELECT e.segment_id, r.amount, r.direct_amount
    FROM exports e
    CROSS JOIN LATERAL jsonb_to_recordset(e.rows) AS r(row_type text, line_key text, amount numeric, direct_amount numeric)
    WHERE r.row_type = 'reconciliation' AND r.line_key = 'franchise_result'
  ), books AS MATERIALIZED (
    -- A brand with no layout, and the Shared column, have a result of 0.
    SELECT b.column_order, b.column_type, b.segment_id, b.segment_name, b.amount, b.direct_amount,
           CASE b.column_type WHEN 'segment' THEN COALESCE(r.amount, 0) WHEN 'total' THEN (SELECT COALESCE(sum(amount), 0) FROM results) ELSE 0 END AS result,
           CASE b.column_type WHEN 'segment' THEN COALESCE(r.direct_amount, 0) WHEN 'total' THEN (SELECT COALESCE(sum(direct_amount), 0) FROM results) ELSE 0 END AS direct_result
    FROM get_income_statement_by_segment(p_restaurant_id, p_start, p_end) b
    LEFT JOIN results r ON r.segment_id = b.segment_id
    WHERE b.line_type = 'total' AND b.line_key = 'net_income'
  ), summary AS (
    SELECT v.*, b.column_order, b.column_type, b.segment_id, b.segment_name, 'reconciliation' AS row_type,
           NULL::text AS code, NULL::uuid AS account_id
    FROM books b CROSS JOIN LATERAL (VALUES
      (1, 'book_net_income', 'Net income in the books', b.amount, b.direct_amount),
      (2, 'left_out', 'Not in a franchise report', b.result - b.amount, b.direct_result - b.direct_amount),
      (3, 'franchise_result', 'Result in the franchise reports', b.result, b.direct_result)
    ) v(row_order, line_key, label, amount, direct_amount)
  )
  SELECT jsonb_build_object(
    'layouts', COALESCE((SELECT jsonb_agg(jsonb_build_object('layout_id', e.id, 'name', e.name, 'segment_id', e.segment_id,
                 'segment_name', e.segment_name, 'rows', e.rows) ORDER BY e.sort_order, e.segment_name) FROM exports e), '[]'::jsonb),
    'reconciliation', COALESCE((SELECT jsonb_agg(to_jsonb(x) ORDER BY x.row_order, x.column_order) FROM summary x), '[]'::jsonb))
  INTO v_result;
  RETURN v_result;
END $$;

REVOKE ALL ON FUNCTION
  public.get_income_statement_by_segment(uuid, date, date),
  public.get_segment_export(uuid, date, date, uuid),
  public.get_income_statement_by_segment_json(uuid, date, date),
  public.get_segment_export_json(uuid, date, date, uuid),
  public.get_franchise_export(uuid, date, date),
  public.ledger_default_export_layout(),
  public.ledger_is_uuid_list(jsonb),
  public.ledger_export_layout_error(jsonb)
FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION
  public.get_income_statement_by_segment(uuid, date, date),
  public.get_segment_export(uuid, date, date, uuid),
  public.get_income_statement_by_segment_json(uuid, date, date),
  public.get_segment_export_json(uuid, date, date, uuid),
  public.get_franchise_export(uuid, date, date),
  public.ledger_default_export_layout(),
  public.ledger_is_uuid_list(jsonb),
  public.ledger_export_layout_error(jsonb)
TO authenticated, service_role;
