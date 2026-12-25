-- The sales tax worksheet: the register side, the ledger side and each
-- difference. The app does not file a return.
-- Design: docs/accounting/packages/11-tax-package.md.

-- The POS rows of a period, one class for each row. Internal.
-- The classes follow get_monthly_sales_metrics (20260814140000).
CREATE FUNCTION public.sales_tax_register_rows(p_restaurant_id uuid, p_start date, p_end date)
RETURNS TABLE (sale_date date, pos_system text, row_class text, amount numeric)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT x.sale_date, x.pos_system, x.row_class,
         sum(CASE WHEN x.row_class IN ('discount', 'refund') THEN abs(x.total_price) ELSE x.total_price END)
  FROM (
    SELECT us.sale_date, us.pos_system, us.total_price, CASE
      WHEN us.adjustment_type = 'tax' THEN 'tax'
      WHEN us.adjustment_type = 'discount' THEN 'discount'
      WHEN us.adjustment_type IS NOT NULL THEN NULL
      WHEN EXISTS (SELECT 1 FROM ledger_account_roles r WHERE r.restaurant_id = p_restaurant_id
                     AND r.role = 'sales_tax_payable' AND r.account_id = us.category_id)
        OR (coa.account_type = 'liability'
            AND (coa.account_subtype::text ILIKE '%tax%' OR coa.account_name ILIKE '%tax%')) THEN 'tax'
      WHEN coa.account_type IS NOT NULL AND coa.account_type <> 'revenue' THEN NULL
      WHEN lower(COALESCE(us.item_type, 'sale')) = 'sale' THEN 'sale'
      WHEN lower(us.item_type) = 'refund' THEN 'refund'
    END AS row_class
    FROM unified_sales us
    LEFT JOIN chart_of_accounts coa ON coa.id = us.category_id
    WHERE us.restaurant_id = p_restaurant_id AND us.sale_date BETWEEN p_start AND p_end
      AND NOT EXISTS (SELECT 1 FROM unified_sales child
                      WHERE child.parent_sale_id = us.id AND child.restaurant_id = p_restaurant_id)
  ) x
  WHERE x.row_class IS NOT NULL
  GROUP BY 1, 2, 3;
$$;

-- The lines of the sales tax accounts up to p_end. Internal.
-- A reversal subtracts from the side of its original entry. A register day has
-- the tax on sales (credit) and the tax that went back to customers (debit). In
-- each other entry a debit is tax paid, and a credit is a different change, for
-- example a refund from the state.
CREATE FUNCTION public.sales_tax_ledger_rows(p_restaurant_id uuid, p_end date)
RETURNS TABLE (entry_date date, entry_kind text, on_sales numeric, returned numeric, paid numeric, other numeric)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT je.entry_date, je.entry_kind,
         COALESCE(sum(x.credit) FILTER (WHERE x.is_register), 0), COALESCE(sum(x.debit) FILTER (WHERE x.is_register), 0),
         COALESCE(sum(x.debit) FILTER (WHERE NOT x.is_register), 0), COALESCE(sum(x.credit) FILTER (WHERE NOT x.is_register), 0)
  FROM journal_entry_lines l
  JOIN journal_entries je ON je.id = l.journal_entry_id
  CROSS JOIN LATERAL (
    SELECT je.reference_type IS NOT DISTINCT FROM 'pos_sales_day' AS is_register,
           CASE WHEN je.reverses_entry_id IS NULL THEN l.debit_amount ELSE -l.credit_amount END AS debit,
           CASE WHEN je.reverses_entry_id IS NULL THEN l.credit_amount ELSE -l.debit_amount END AS credit) x
  WHERE je.restaurant_id = p_restaurant_id AND je.entry_date <= p_end
    AND l.account_id IN (SELECT account_id FROM ledger_account_roles
                         WHERE restaurant_id = p_restaurant_id AND role = 'sales_tax_payable')
  GROUP BY 1, 2;
$$;

CREATE FUNCTION public.get_sales_tax_report(p_restaurant_id uuid, p_start date, p_end date)
RETURNS TABLE (line_order int, side text, line_key text, pos_system text,
               amount numeric, is_available boolean, note text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_has_account boolean;
BEGIN
  PERFORM ledger_assert_access(p_restaurant_id, 'view:financial_statements');
  v_has_account := EXISTS (SELECT 1 FROM ledger_account_roles r
    WHERE r.restaurant_id = p_restaurant_id AND r.role = 'sales_tax_payable');

  RETURN QUERY
  WITH reg AS MATERIALIZED (
    SELECT * FROM sales_tax_register_rows(p_restaurant_id, p_start, p_end)
  ), pos AS (
    SELECT r.pos_system AS p,
           COALESCE(sum(r.amount) FILTER (WHERE r.row_class = 'sale'), 0) AS gross,
           COALESCE(sum(r.amount) FILTER (WHERE r.row_class = 'discount'), 0) AS disc,
           COALESCE(sum(r.amount) FILTER (WHERE r.row_class = 'refund'), 0) AS refund,
           COALESCE(sum(r.amount) FILTER (WHERE r.row_class = 'tax'), 0) AS tax
    FROM reg r GROUP BY 1
  ), focus AS (
    -- Only the Focus check feed gives taxable sales. Each sales day needs its
    -- checks. The column is 0 when the feed has no value.
    SELECT (SELECT COALESCE(sum(fo.taxable_sales), 0) FROM focus_orders fo
            WHERE fo.restaurant_id = p_restaurant_id AND NOT fo.is_voided
              AND fo.business_date BETWEEN p_start AND p_end) AS taxable,
           NOT EXISTS (
             SELECT 1 FROM reg r WHERE r.pos_system = 'focus' AND r.row_class = 'sale'
               AND NOT EXISTS (SELECT 1 FROM focus_orders fo WHERE fo.restaurant_id = p_restaurant_id
                                 AND fo.business_date = r.sale_date AND NOT fo.is_voided)) AS complete
  ), src AS (
    SELECT pos.*, pos.gross - pos.disc - pos.refund AS net,
           CASE WHEN pos.p = 'focus' AND f.complete AND NOT (f.taxable = 0 AND pos.tax <> 0)
                     AND f.taxable <= pos.gross - pos.disc - pos.refund
                THEN f.taxable END AS taxable
    FROM pos CROSS JOIN focus f
  ), tot AS (
    SELECT s.p, s.gross, s.disc, s.refund, s.net, s.tax, s.taxable,
           CASE WHEN s.taxable IS NULL THEN initcap(s.p) || ' gives no taxable sales for all days of this period' ELSE '' END AS why
    FROM src s
    UNION ALL
    SELECT '', COALESCE(sum(s.gross), 0), COALESCE(sum(s.disc), 0), COALESCE(sum(s.refund), 0),
           COALESCE(sum(s.net), 0), COALESCE(sum(s.tax), 0),
           CASE WHEN count(*) > 0 AND count(*) = count(s.taxable) THEN sum(s.taxable) END,
           CASE WHEN count(*) = 0 THEN 'No POS sales in this period'
                WHEN count(*) > count(s.taxable) THEN 'No taxable sales from: '
                     || string_agg(initcap(s.p), ', ' ORDER BY s.p) FILTER (WHERE s.taxable IS NULL)
                ELSE '' END
    FROM src s
  ), moves AS (
    SELECT COALESCE(sum(l.on_sales - l.returned - l.paid + l.other) FILTER (WHERE l.entry_date < p_start OR l.entry_kind = 'opening'), 0) AS opening,
           COALESCE(sum(l.on_sales) FILTER (WHERE l.entry_date >= p_start AND l.entry_kind <> 'opening'), 0) AS on_sales,
           COALESCE(sum(l.returned) FILTER (WHERE l.entry_date >= p_start AND l.entry_kind <> 'opening'), 0) AS returned,
           COALESCE(sum(l.paid) FILTER (WHERE l.entry_date >= p_start AND l.entry_kind <> 'opening'), 0) AS paid,
           COALESCE(sum(l.other) FILTER (WHERE l.entry_date >= p_start AND l.entry_kind <> 'opening'), 0) AS other
    FROM sales_tax_ledger_rows(p_restaurant_id, p_end) l
  ), led AS (
    SELECT m.*, m.on_sales - m.returned AS collected FROM moves m
  ), lines AS (
    SELECT 100 + v.n AS o, 'register'::text AS s, v.k, t.p, v.a, v.why
    FROM tot t CROSS JOIN LATERAL (VALUES
      (1, 'gross_sales', t.gross, ''), (2, 'discounts', t.disc, ''), (3, 'refunds', t.refund, ''),
      (4, 'net_sales', t.net, ''), (5, 'taxable_sales', t.taxable, t.why),
      (6, 'sales_with_no_tax', t.net - t.taxable,
          CASE WHEN t.taxable IS NULL THEN t.why ELSE 'Net sales less the taxable sales from the POS' END),
      (7, 'tax_collected', t.tax, '')) v(n, k, a, why)
    UNION ALL
    SELECT 200 + v.n, v.s, v.k, '', CASE WHEN v_has_account THEN v.a END,
           CASE WHEN v_has_account THEN '' ELSE 'No account is set for sales_tax_payable' END
    FROM led CROSS JOIN tot t CROSS JOIN LATERAL (VALUES
      (1, 'ledger', 'opening_tax_owed', led.opening),
      (2, 'ledger', 'tax_on_sales', led.on_sales),
      (3, 'ledger', 'tax_returned', led.returned),
      (4, 'ledger', 'tax_collected', led.collected),
      (5, 'ledger', 'tax_paid', led.paid),
      (6, 'ledger', 'other_changes', led.other),
      (7, 'ledger', 'closing_tax_owed', led.opening + led.collected - led.paid + led.other),
      (101, 'difference', 'tax_register_less_ledger', t.tax - led.collected),
      (102, 'difference', 'tax_collected_less_paid', led.collected - led.paid)) v(n, s, k, a)
    WHERE t.p = ''
  )
  SELECT l.o, l.s, l.k, l.p, l.a, l.a IS NOT NULL, l.why FROM lines l ORDER BY l.o, l.p;
END $$;

-- The days that explain the difference between the register and the ledger.
CREATE FUNCTION public.get_sales_tax_differences(p_restaurant_id uuid, p_start date, p_end date)
RETURNS TABLE (day date, register_tax numeric, ledger_tax numeric, difference numeric)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  PERFORM ledger_assert_access(p_restaurant_id, 'view:financial_statements');
  RETURN QUERY
  SELECT d.d, sum(d.reg), sum(d.led), sum(d.reg) - sum(d.led)
  FROM (
    SELECT r.sale_date AS d, r.amount AS reg, 0::numeric AS led
    FROM sales_tax_register_rows(p_restaurant_id, p_start, p_end) r WHERE r.row_class = 'tax'
    UNION ALL
    SELECT l.entry_date, 0, l.on_sales - l.returned
    FROM sales_tax_ledger_rows(p_restaurant_id, p_end) l
    WHERE l.entry_date >= p_start AND l.entry_kind <> 'opening'
  ) d
  GROUP BY d.d HAVING sum(d.reg) <> sum(d.led) ORDER BY d.d;
END $$;

REVOKE ALL ON FUNCTION public.sales_tax_register_rows(uuid, date, date), public.sales_tax_ledger_rows(uuid, date)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.get_sales_tax_report(uuid, date, date), public.get_sales_tax_differences(uuid, date, date)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_sales_tax_report(uuid, date, date), public.get_sales_tax_differences(uuid, date, date)
  TO authenticated, service_role;
