-- Card deposits: a deposit clears the card money to collect, and the card fee
-- goes to the fee account. It reuses the links of refresh_deposit_matches.
-- post_bank_transaction_entry comes from package 1 (docs/accounting/CONTRACTS.md).

-- The expected amount must use the same payments as the daily sales entry. If not,
-- the card fee holds a refund or a declined payment. Only these filters change:
-- Toast subtracts refunds, Revel leaves out declined payments, Focus leaves out
-- void checks and checks that are not a sale of the day. The grants stay, because the signature is the same.
CREATE OR REPLACE FUNCTION public.deposit_match_source_toast(p_restaurant_id uuid, p_start date, p_end date, p_config jsonb)
 RETURNS TABLE(business_date date, expected_amount numeric, row_count integer)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_payment_type text;
BEGIN
  IF NOT (p_config ? 'card_payment_type') THEN
    RAISE EXCEPTION 'deposit_match_source_toast: source_config is missing required key "card_payment_type"';
  END IF;
  -- source_config is arbitrary JSON, so a JSON null or an all-whitespace
  -- string can reach this point. Either one would make the filter below
  -- match zero rows and silently report an expected total of zero, rather
  -- than raising, so normalize and reject blank up front.
  v_payment_type := NULLIF(btrim(p_config->>'card_payment_type'), '');
  IF v_payment_type IS NULL THEN
    RAISE EXCEPTION 'deposit_match_source_toast: source_config key "card_payment_type" cannot be null or blank';
  END IF;

  RETURN QUERY
  SELECT x.day, SUM(x.amount)::numeric AS expected_amount, COUNT(*)::int AS row_count
  FROM (
    SELECT tp.payment_date AS day, tp.amount + COALESCE(tp.tip_amount, 0) AS amount
    FROM public.toast_payments tp
    WHERE tp.restaurant_id = p_restaurant_id
      AND tp.payment_date BETWEEN p_start AND p_end
      AND tp.payment_type = v_payment_type
      -- Only CAPTURED rows settle to the bank. DENIED, VOIDED, AUTHORIZED,
      -- CANCELLED, ERROR, OPEN, PROCESSING_VOID, and NULL rows do not.
      AND tp.payment_status = 'CAPTURED'
    UNION ALL
    -- A refund comes from the sales row. Its day is the day of the refund.
    SELECT us.sale_date, us.total_price
    FROM public.unified_sales us
    JOIN public.toast_payments tp ON tp.restaurant_id = us.restaurant_id AND tp.toast_order_guid = us.external_order_id
      AND us.external_item_id IN (tp.toast_payment_guid || '_refund', tp.toast_payment_guid || '_tip_refund')
    WHERE us.restaurant_id = p_restaurant_id AND us.pos_system = 'toast' AND us.parent_sale_id IS NULL
      AND us.sale_date BETWEEN p_start AND p_end
      AND tp.payment_type = v_payment_type AND tp.payment_status = 'CAPTURED'
  ) x
  GROUP BY x.day;
END;
$function$;

CREATE OR REPLACE FUNCTION public.deposit_match_source_revel(p_restaurant_id uuid, p_start date, p_end date, p_config jsonb)
 RETURNS TABLE(business_date date, expected_amount numeric, row_count integer)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_payment_types text[];
BEGIN
  v_payment_types := public.deposit_match_require_nonempty_array(
    p_config, 'card_payment_types', 'deposit_match_source_revel'
  );

  RETURN QUERY
  SELECT rp.payment_date, SUM(rp.amount + COALESCE(rp.tip_amount, 0))::numeric AS expected_amount,
         COUNT(*)::int AS row_count
  FROM public.revel_payments rp
  WHERE rp.restaurant_id = p_restaurant_id
    AND rp.payment_date BETWEEN p_start AND p_end
    AND (rp.raw_json->>'payment_type') = ANY(v_payment_types)
    AND lower(COALESCE(rp.payment_status, '')) <> 'declined'
  GROUP BY rp.payment_date;
END;
$function$;

CREATE OR REPLACE FUNCTION public.deposit_match_source_focus(p_restaurant_id uuid, p_start date, p_end date, p_config jsonb)
 RETURNS TABLE(business_date date, expected_amount numeric, row_count integer)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_tender_names text[];
BEGIN
  v_tender_names := public.deposit_match_require_nonempty_array(
    p_config, 'card_tender_names', 'deposit_match_source_focus'
  );

  RETURN QUERY
  SELECT fp.business_date, SUM(fp.amount)::numeric AS expected_amount, COUNT(*)::int AS row_count
  FROM public.focus_payments fp
  WHERE fp.restaurant_id = p_restaurant_id
    AND fp.business_date BETWEEN p_start AND p_end
    AND fp.name = ANY(v_tender_names)
    AND NOT EXISTS (SELECT 1 FROM public.focus_orders o
      WHERE o.restaurant_id = fp.restaurant_id AND o.business_date = fp.business_date
        AND o.focus_check_id = fp.focus_check_id AND (o.is_voided OR o.check_status <> 'counted'))
  GROUP BY fp.business_date;
END;
$function$;

-- Another job of the same restaurant waits, so the match cannot change between the
-- read and the commit of a post (model: MatchLock). Take it before a bank row.
CREATE FUNCTION public.deposit_match_lock_key(p_restaurant_id uuid)
RETURNS bigint LANGUAGE sql IMMUTABLE SET search_path TO 'public', 'pg_temp' AS $$
  SELECT hashtextextended('deposit_match:' || p_restaurant_id, 0);
$$;

-- True when nobody can change the entry of a bank line now.
CREATE FUNCTION public.card_deposit_is_frozen(p_transaction_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT bt.is_reconciled OR EXISTS (
    SELECT 1 FROM fiscal_periods f JOIN restaurants r ON r.id = f.restaurant_id
    WHERE f.restaurant_id = bt.restaurant_id AND f.is_closed
      AND bank_txn_entry_day(bt.transaction_date, r.timezone) BETWEEN f.period_start AND f.period_end)
  FROM bank_transactions bt WHERE bt.id = p_transaction_id;
$$;

-- True when the line has a final category. "Uncategorized" is not final, the same as in
-- bank_txn_is_open. If it counts as a choice, the sale is in the books two times.
CREATE FUNCTION public.bank_line_has_category(p_txn public.bank_transactions)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT COALESCE(p_txn.is_split, false) OR (COALESCE(p_txn.is_categorized, false) AND NOT EXISTS (
    SELECT 1 FROM chart_of_accounts a WHERE a.id = p_txn.category_id
      AND a.account_name IN ('Uncategorized Expense', 'Uncategorized Income')));
$$;

-- The card account that a sales day used. A new account applies to new days.
CREATE FUNCTION public.sales_day_card_account(p_restaurant_id uuid, p_pos_source text, p_sale_date date)
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT COALESCE((SELECT x.account_id FROM pos_sales_days d
                   JOIN journal_entries e ON e.id = d.journal_entry_id AND e.reversed_by_entry_id IS NULL
                   CROSS JOIN jsonb_to_recordset(d.posted_lines) AS x(kind text, account_id uuid)
                   WHERE d.restaurant_id = p_restaurant_id AND d.sale_date = p_sale_date
                     AND d.pos_source = p_pos_source AND x.kind = 'card' LIMIT 1),
                  sales_role_account(p_restaurant_id, 'card_receivable', p_pos_source));
$$;

-- What the days in p_parts are now, from the register rows and the given rule. It never
-- reads the match item: the refresh skips a rule that is off, so the item can be old
-- (model: ReadRegister). An error of the rule is no change of the sales.
CREATE FUNCTION public.card_deposit_parts_now(p_restaurant_id uuid, p_pos_source text, p_parts jsonb, p_rule jsonb)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  RETURN (SELECT jsonb_agg(jsonb_build_object('d', x.d, 'a', COALESCE((SELECT sum(s.expected_amount)
            FROM deposit_match_dispatch(p_pos_source, p_restaurant_id, x.d, x.d, p_rule->'source_config') s), 0)) ORDER BY x.d)
          FROM jsonb_to_recordset(p_parts) AS x(d date));
EXCEPTION WHEN query_canceled THEN
  RAISE;
WHEN OTHERS THEN
  RETURN p_parts;
END $$;

-- True while our entry is the category of the line.
CREATE FUNCTION public.card_deposit_is_ours(p_transaction_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT EXISTS (SELECT 1 FROM card_deposit_postings p JOIN bank_transactions bt ON bt.id = p.bank_transaction_id
                 WHERE p.bank_transaction_id = p_transaction_id AND bt.is_categorized AND NOT bt.is_split
                   AND bt.category_id = (p.lines->0->>'account_id')::uuid);
$$;

-- The lines that are not the bank line: {status, same, lines, fees, days}. status is
-- 'ready', or the reason why a person must look at the deposit. A posted deposit reads
-- the days that it paid. A different deposit reads its confirmed links.
-- same: no sale, refund or bank amount of the paid days changed.
CREATE FUNCTION public.card_deposit_lines(p_transaction_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_txn      record;
  v_ours     boolean;
  v_days     jsonb;
  v_linked   numeric;
  v_before   numeric;
  v_same     boolean;
  v_in_band  boolean;
  v_lines    jsonb;
  v_fees     jsonb;
  v_missing  boolean;
  v_inactive text;
  v_gone     boolean;
BEGIN
  SELECT bt.restaurant_id, bt.amount, s.start_date, s.sources,
         bt.is_transfer IS TRUE OR bt.excluded_reason IS NOT NULL OR bt.status = 'void' AS is_out,
         bank_txn_entry_day(bt.transaction_date, r.timezone) AS entry_day
    INTO v_txn
  FROM bank_transactions bt
  JOIN restaurants r ON r.id = bt.restaurant_id
  LEFT JOIN sales_posting_settings s ON s.restaurant_id = bt.restaurant_id
  WHERE bt.id = p_transaction_id;
  IF v_txn.start_date IS NULL OR v_txn.entry_day < v_txn.start_date THEN
    RETURN jsonb_build_object('status', 'before_start');
  END IF;
  IF v_txn.is_out THEN
    RETURN jsonb_build_object('status', 'excluded');
  END IF;
  v_ours := card_deposit_is_ours(p_transaction_id);

  -- One sales day can have two deposits. A deposit that is frozen, or that posted the
  -- amounts of now, keeps its fee and its refunds. The others share the rest of the fee
  -- in proportion. The running total keeps the cents exact.
  WITH paid AS (
    SELECT d.*, count(*) OVER () AS n FROM card_deposit_paid_days d WHERE d.bank_transaction_id = p_transaction_id AND v_ours
  ), mine AS (
    SELECT d.item_id, d.pos_source, d.sale_date, x.amount, x.parts, d.rule, d.fee, d.carried,
           x.parts = d.parts AND x.amount = d.amount AS is_same
    FROM paid d
    CROSS JOIN LATERAL (SELECT CASE WHEN d.n = 1 THEN v_txn.amount ELSE d.amount END AS amount,
      card_deposit_parts_now(d.restaurant_id, d.pos_source, d.parts, d.rule) AS parts) x
    UNION ALL
    SELECT i.id, r.pos_source, i.business_date, l.allocated_amount,
           -- An item with no register rows has the amount that a person or a test gave it.
           CASE WHEN i.source_row_count > 0 THEN card_deposit_parts_now(i.restaurant_id, r.pos_source, y.parts, to_jsonb(r)) ELSE y.parts END,
           to_jsonb(r), NULL, NULL, false
    FROM deposit_match_links l
    JOIN deposit_match_items i ON i.id = l.item_id
    JOIN deposit_match_rules r ON r.id = i.rule_id
    CROSS JOIN LATERAL (SELECT COALESCE(i.parts, jsonb_build_array(jsonb_build_object('d', i.business_date, 'a', i.expected_amount))) AS parts) y
    WHERE l.bank_transaction_id = p_transaction_id AND l.state = 'confirmed' AND NOT EXISTS (SELECT 1 FROM paid)
  ), others AS (
    SELECT m.pos_source, m.sale_date, d.bank_transaction_id AS id, d.amount, d.fee, d.carried,
           d.parts = m.parts OR card_deposit_is_frozen(d.bank_transaction_id) AS is_fixed
    FROM mine m
    JOIN card_deposit_paid_days d ON d.restaurant_id = v_txn.restaurant_id AND d.sale_date = m.sale_date AND d.pos_source = m.pos_source
      AND d.bank_transaction_id <> p_transaction_id
    UNION ALL
    SELECT m.pos_source, m.sale_date, l.bank_transaction_id, l.allocated_amount, 0, '{}', false
    FROM mine m
    JOIN deposit_match_items i ON i.restaurant_id = v_txn.restaurant_id AND i.business_date = m.sale_date
    JOIN deposit_match_rules r ON r.id = i.rule_id AND r.pos_source = m.pos_source
    JOIN deposit_match_links l ON l.item_id = i.id AND l.state = 'confirmed' AND l.bank_transaction_id <> p_transaction_id
    WHERE NOT EXISTS (SELECT 1 FROM card_deposit_paid_days d WHERE d.bank_transaction_id = l.bank_transaction_id
                        AND d.pos_source = m.pos_source AND d.sale_date = m.sale_date)
  ), sums AS (
    SELECT m.*, g.gross, g.gross - m.amount - o.amount AS diff, o.fixed_fee, o.open_before, m.amount + o.open_amount AS open_total,
           c.carried AS new_carried, u.settlement = 'net' AS is_net,
           g.gross * u.fee_pct_min / 100.0 - t.tolerance AS lo, g.gross * u.fee_pct_max / 100.0 + t.tolerance AS hi
    FROM mine m
    CROSS JOIN jsonb_to_record(m.rule) AS u(settlement text, fee_pct_min numeric, fee_pct_max numeric, amount_tolerance numeric, amount_tolerance_pct numeric)
    CROSS JOIN LATERAL (SELECT sum(x.a) AS gross FROM jsonb_to_recordset(m.parts) AS x(a numeric)) g
    CROSS JOIN LATERAL (SELECT GREATEST(u.amount_tolerance, g.gross * u.amount_tolerance_pct) AS tolerance) t
    CROSS JOIN LATERAL (
      SELECT COALESCE(sum(x.amount), 0) AS amount, COALESCE(sum(x.fee) FILTER (WHERE x.is_fixed), 0) AS fixed_fee,
             COALESCE(sum(x.amount) FILTER (WHERE NOT x.is_fixed), 0) AS open_amount,
             COALESCE(sum(x.amount) FILTER (WHERE NOT x.is_fixed AND x.id < p_transaction_id), 0) AS open_before
      FROM others x WHERE x.pos_source = m.pos_source AND x.sale_date = m.sale_date) o
    CROSS JOIN LATERAL (
      -- The refunds of earlier days. The first deposit of the day takes them.
      SELECT COALESCE(jsonb_object_agg(y.d, y.a) FILTER (WHERE y.a <> 0), '{}') AS carried FROM (
        SELECT x.d, x.a - COALESCE((SELECT sum((o2.carried->>x.d::text)::numeric) FROM others o2
                                    WHERE o2.pos_source = m.pos_source AND o2.sale_date = m.sale_date AND o2.is_fixed), 0) AS a
        FROM jsonb_to_recordset(m.parts) AS x(d date, a numeric) WHERE x.d <> m.sale_date) y) c
  ), done AS (
    SELECT s.item_id, s.pos_source, s.sale_date, s.amount, s.parts, s.rule, s.is_same,
           s.is_same OR s.diff BETWEEN s.lo AND s.hi AS in_band,
           CASE WHEN s.is_same THEN s.carried ELSE s.new_carried END AS carried,
           CASE WHEN s.is_same THEN s.fee
                ELSE round((f.total - s.fixed_fee) * (s.open_before + s.amount) / s.open_total, 2)
                   - round((f.total - s.fixed_fee) * s.open_before / s.open_total, 2) END AS fee
    FROM sums s CROSS JOIN LATERAL (SELECT CASE WHEN s.is_net THEN GREATEST(s.diff, 0) ELSE 0 END AS total) f
  )
  SELECT jsonb_agg(to_jsonb(d) - 'is_same' - 'in_band' ORDER BY d.sale_date, d.pos_source), sum(d.amount),
         sum(CASE WHEN d.sale_date < v_txn.start_date THEN d.amount
                  ELSE COALESCE((SELECT sum(c.value::numeric) FROM jsonb_each_text(d.carried) c WHERE c.key::date < v_txn.start_date), 0) END),
         bool_and(d.is_same), bool_and(d.in_band), jsonb_object_agg(d.item_id, d.fee)
    INTO v_days, v_linked, v_before, v_same, v_in_band, v_fees
  FROM done d;

  IF v_days IS NULL THEN
    RETURN jsonb_build_object('status', 'no_match');
  END IF;
  IF v_txn.amount <= 0 OR v_linked <> v_txn.amount THEN
    RETURN jsonb_build_object('status', 'check_match');
  END IF;
  IF v_before = v_linked THEN
    RETURN jsonb_build_object('status', 'before_start');
  END IF;
  -- Below zero: a refund from before the start date is in this deposit.
  IF v_before <> 0 THEN
    RETURN jsonb_build_object('status', 'crosses_start', 'before_start_amount', round(v_before, 2), 'after_start_amount', round(v_linked - v_before, 2));
  END IF;

  -- A register that is off, or a day that waits for the choice of the register. gone:
  -- the sales day has no entry, so there is no card money to clear.
  SELECT bool_or(e.id IS NULL) INTO v_gone
  FROM jsonb_to_recordset(v_days) AS x(pos_source text, sale_date date, carried jsonb)
  CROSS JOIN LATERAL (SELECT x.sale_date AS d UNION SELECT k::date FROM jsonb_object_keys(x.carried) k) y
  LEFT JOIN pos_sales_days d ON d.restaurant_id = v_txn.restaurant_id AND d.sale_date = y.d AND d.pos_source = x.pos_source
  LEFT JOIN journal_entries e ON e.id = d.journal_entry_id AND e.reversed_by_entry_id IS NULL
  WHERE (v_txn.sources->>x.pos_source)::boolean IS FALSE OR (d.status = 'waiting_source' AND e.id IS NULL);
  IF v_gone IS NOT NULL THEN
    RETURN jsonb_build_object('status', 'source_off', 'gone', v_gone);
  END IF;
  IF NOT v_in_band THEN
    RETURN jsonb_build_object('status', 'check_fee');
  END IF;

  WITH days AS (
    SELECT * FROM jsonb_to_recordset(v_days) AS x(pos_source text, sale_date date, amount numeric, fee numeric, carried jsonb)
  ), cards AS (
    SELECT d.pos_source, sales_day_card_account(v_txn.restaurant_id, d.pos_source, d.sale_date) AS account_id,
           d.amount + d.fee - COALESCE((SELECT sum(c.value::numeric) FROM jsonb_each_text(d.carried) c), 0) AS credit
    FROM days d
    UNION ALL
    -- A refund clears the card account of its own day.
    SELECT d.pos_source, sales_day_card_account(v_txn.restaurant_id, d.pos_source, c.key::date), c.value::numeric
    FROM days d CROSS JOIN LATERAL jsonb_each_text(d.carried) c
  ), lines AS (
    SELECT 1 AS n, 'card' AS kind, 'card_receivable' AS role, pos_source, account_id,
           GREATEST(-sum(credit), 0) AS debit, GREATEST(sum(credit), 0) AS credit, 'Card money collected' AS description
    FROM cards GROUP BY pos_source, account_id HAVING sum(credit) <> 0
    UNION ALL
    -- A fee below zero corrects a fee that a frozen deposit posted.
    SELECT 2, 'fee', 'card_fees', pos_source, sales_role_account(v_txn.restaurant_id, 'card_fees', pos_source),
           GREATEST(sum(fee), 0), GREATEST(-sum(fee), 0), 'Card fee'
    FROM days GROUP BY pos_source HAVING sum(fee) <> 0
  )
  -- The largest card receivable must be the first line: it becomes the bank category.
  SELECT jsonb_agg(jsonb_build_object('kind', l.kind, 'pos_source', l.pos_source, 'account_id', l.account_id, 'debit', l.debit, 'credit', l.credit,
                     'segment_id', resolve_segment(v_txn.restaurant_id, l.account_id),
                     'description', l.description) ORDER BY l.n, l.credit DESC, l.pos_source, l.account_id),
         bool_or(l.account_id IS NULL),
         (SELECT string_agg(DISTINCT a.account_name, ', ') FROM lines x JOIN chart_of_accounts a ON a.restaurant_id = v_txn.restaurant_id AND NOT a.is_active
          WHERE a.id = x.account_id OR (x.account_id IS NULL AND EXISTS (
            SELECT 1 FROM ledger_account_roles lr WHERE lr.restaurant_id = v_txn.restaurant_id AND lr.role = x.role
              AND lr.qualifier IN ('', x.pos_source) AND lr.account_id = a.id)))
    INTO v_lines, v_missing, v_inactive
  FROM lines l;
  IF v_inactive IS NOT NULL THEN
    RETURN jsonb_build_object('status', 'account_inactive', 'same', v_same, 'detail', v_inactive);
  END IF;
  IF v_missing THEN
    RETURN jsonb_build_object('status', 'no_account', 'same', v_same);
  END IF;
  RETURN jsonb_build_object('status', 'ready', 'same', v_same, 'lines', v_lines, 'fees', v_fees, 'days', v_days);
END $$;

-- The parts of the lines that must agree: the source, the kind, the amounts and the
-- card account of the sales day. A new fee account or a new brand is no reason to
-- change a posted entry.
CREATE FUNCTION public.card_deposit_amounts(p_lines jsonb)
RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path TO 'public', 'pg_temp' AS $$
  SELECT jsonb_agg(x.part ORDER BY x.part)
  FROM jsonb_to_recordset(p_lines) AS l(kind text, pos_source text, account_id uuid, debit numeric, credit numeric)
  CROSS JOIN LATERAL (SELECT jsonb_build_array(l.kind, l.pos_source, CASE WHEN l.kind = 'card' THEN l.account_id END,
    round(l.debit, 2), round(l.credit, 2)) AS part) x;
$$;

-- What to do with one deposit: {action, status, reason, lines, fees, days}. It writes nothing.
--   post     post, or replace the entry
--   reverse  the amounts no longer agree
--   forget   a person chose a category, or took it away
--   none     store the status only
-- The rule: a posted deposit changes only when a sale, a refund, the fee or the bank
-- line of the days that it paid changed, and never when it is reconciled. The match
-- engine has no say after the post: a new limit, a different range, a deleted rule or an
-- absent link is no reason. A choice of a person stays, also the choice to clear the category.
CREATE FUNCTION public.card_deposit_plan(p_transaction_id uuid, p_source text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_txn      bank_transactions%ROWTYPE;
  v_posting  card_deposit_postings%ROWTYPE;
  v_built    jsonb;
  v_status   text;
  v_action   text := 'none';
  v_set      boolean;
  v_disagree boolean;
  v_moved    boolean;
  v_waits    boolean;
BEGIN
  SELECT * INTO v_txn FROM bank_transactions WHERE id = p_transaction_id;
  SELECT * INTO v_posting FROM card_deposit_postings WHERE bank_transaction_id = p_transaction_id;
  v_set    := bank_line_has_category(v_txn);
  v_built  := card_deposit_lines(p_transaction_id);
  v_status := v_built->>'status';

  IF card_deposit_is_ours(p_transaction_id) THEN
    -- The sales changed, but an account is not set. The entry stays until the account is set.
    v_waits := v_status IN ('no_account', 'account_inactive') AND NOT (v_built->>'same')::boolean;
    v_disagree := v_waits OR v_status IN ('check_match', 'check_fee', 'excluded') OR (v_status = 'source_off' AND (v_built->>'gone')::boolean)
      OR (v_status = 'ready' AND card_deposit_amounts(v_built->'lines') <> card_deposit_amounts(v_posting.lines))
      OR v_txn.amount <> (SELECT sum(x.credit - x.debit) FROM jsonb_to_recordset(v_posting.lines) AS x(debit numeric, credit numeric));
    -- The bank corrected the date or the account of the line. The lines stay.
    v_moved := NOT v_disagree AND (v_posting.connected_bank_id IS DISTINCT FROM v_txn.connected_bank_id
      OR v_posting.entry_day <> (SELECT bank_txn_entry_day(v_txn.transaction_date, r.timezone) FROM restaurants r WHERE r.id = v_txn.restaurant_id));
    IF NOT v_txn.is_reconciled THEN
      v_action := CASE WHEN v_moved THEN 'post' WHEN NOT v_disagree OR v_waits THEN 'none' WHEN v_status = 'ready' THEN 'post' ELSE 'reverse' END;
    END IF;
    IF v_moved AND v_status <> 'ready' THEN
      v_built := v_built || jsonb_build_object('lines', v_posting.lines, 'fees', v_posting.fees);
    END IF;
    v_status := CASE WHEN v_action = 'reverse' THEN 'amount_changed' WHEN (v_disagree OR v_moved) AND v_txn.is_reconciled THEN 'reconciled'
                     WHEN v_waits THEN v_status ELSE 'posted' END;
  ELSIF v_set AND p_source = 'system' AND NOT card_deposit_set_by_rule(p_transaction_id) THEN
    v_status := 'person_chose';
    v_action := 'forget';
  ELSIF NOT v_set AND p_source = 'system'
    AND (v_txn.automation_hold OR v_posting.lines IS NOT NULL OR v_posting.status = 'person_cleared') THEN
    v_status := 'person_cleared';
    v_action := 'forget';
  ELSIF v_status = 'ready' AND NOT v_txn.is_reconciled AND (NOT v_txn.is_split OR p_source = 'system') THEN
    v_status := 'posted';
    v_action := 'post';
  ELSIF v_status = 'ready' THEN
    v_status := CASE WHEN v_txn.is_reconciled THEN 'reconciled' ELSE 'split' END;
  END IF;
  RETURN v_built || jsonb_build_object('action', v_action, 'status', v_status, 'reason', v_built->>'status',
    -- A click that does not post must not hide why the line waits.
    'keep_status', NOT v_set AND v_action = 'none' AND v_posting.status IN ('amount_changed', 'person_cleared'));
END $$;

-- True when a bank rule or the AI made each active entry, and no person applied or
-- accepted it. A category that a person accepted is the choice of that person.
CREATE FUNCTION public.card_deposit_set_by_rule(p_transaction_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT COALESCE(bool_and(e.entry_source IN ('rule', 'ai') AND e.created_by IS NULL), false)
  FROM bank_transactions bt
  CROSS JOIN LATERAL ledger_bank_line_entries(bt.restaurant_id, bt.id, bt.transfer_pair_id) x
  JOIN journal_entries e ON e.id = x.entry_id
  WHERE bt.id = p_transaction_id;
$$;

-- Do the plan for one deposit. The caller holds the match lock, locks the bank rows
-- and refreshes the balances. p_source 'system' never changes the category that a
-- person chose.
CREATE FUNCTION public._post_card_deposit(p_transaction_id uuid, p_source text)
RETURNS text LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_txn     bank_transactions%ROWTYPE;
  v_plan    jsonb;
  v_action  text;
  v_account uuid;
  v_entry   uuid;
BEGIN
  -- Read the plan after the lock: a person can reconcile or categorize the line first.
  SELECT * INTO v_txn FROM bank_transactions WHERE id = p_transaction_id FOR UPDATE;
  v_plan   := card_deposit_plan(p_transaction_id, p_source);
  v_action := v_plan->>'action';

  CASE v_action
  WHEN 'post' THEN
    PERFORM post_bank_transaction_entry(p_transaction_id, v_plan->'lines', NULL, p_source, true);
    v_account := (v_plan->'lines'->0->>'account_id')::uuid;
    DELETE FROM bank_transaction_splits WHERE v_txn.is_split AND transaction_id = p_transaction_id;
    UPDATE bank_transactions SET category_id = v_account, is_categorized = true, is_split = false, updated_at = now()
    WHERE id = p_transaction_id AND (category_id IS DISTINCT FROM v_account OR is_categorized IS NOT TRUE OR is_split);
  WHEN 'reverse' THEN
    FOR v_entry IN
      SELECT e.entry_id FROM ledger_bank_line_entries(v_txn.restaurant_id, p_transaction_id, NULL) e ORDER BY 1
    LOOP
      PERFORM ledger_reverse_bank_entry(v_entry, 'The deposit and the sales no longer agree', p_source, true);
    END LOOP;
    UPDATE bank_transactions SET category_id = NULL, is_categorized = false, updated_at = now()
    WHERE id = p_transaction_id;
  ELSE
    NULL;
  END CASE;

  IF v_action IN ('reverse', 'forget') THEN
    -- The days are open again. The refresh can match them.
    WITH gone AS (DELETE FROM card_deposit_paid_days WHERE bank_transaction_id = p_transaction_id RETURNING restaurant_id, sale_date)
    INSERT INTO deposit_match_due (restaurant_id, sale_date) SELECT restaurant_id, sale_date FROM gone;
  ELSIF v_plan ? 'days' AND (v_action = 'post' OR (v_plan->>'status' = 'posted' AND NOT (v_plan->>'same')::boolean)) THEN
    DELETE FROM card_deposit_paid_days WHERE bank_transaction_id = p_transaction_id;
    INSERT INTO card_deposit_paid_days (bank_transaction_id, restaurant_id, pos_source, sale_date, item_id, amount, fee, parts, carried, rule)
    SELECT p_transaction_id, v_txn.restaurant_id, x.pos_source, x.sale_date, x.item_id, x.amount, x.fee, x.parts, x.carried, x.rule
    FROM jsonb_to_recordset(v_plan->'days') AS x(pos_source text, sale_date date, item_id uuid, amount numeric, fee numeric, parts jsonb, carried jsonb, rule jsonb);
  END IF;

  -- One row for each deposit that a run read. needs_check goes last: the update of the
  -- bank line above sets it. The locks of the caller stop each other change.
  INSERT INTO card_deposit_postings AS p (bank_transaction_id, restaurant_id, status, message, lines, fees, entry_day, connected_bank_id)
  SELECT p_transaction_id, v_txn.restaurant_id, v_plan->>'status', v_plan->>'detail',
         CASE WHEN v_action = 'post' THEN v_plan->'lines' END, COALESCE(v_plan->'fees', '{}'),
         bank_txn_entry_day(v_txn.transaction_date, r.timezone), v_txn.connected_bank_id
  FROM restaurants r WHERE r.id = v_txn.restaurant_id
  ON CONFLICT (bank_transaction_id) DO UPDATE SET
    status = CASE WHEN (v_plan->>'keep_status')::boolean THEN p.status ELSE EXCLUDED.status END,
    -- 'none' keeps the lines. After a reversal the row stays, so that the owner sees the deposit.
    lines = CASE v_action WHEN 'post' THEN EXCLUDED.lines WHEN 'none' THEN p.lines END,
    fees = CASE WHEN v_action = 'post' THEN EXCLUDED.fees ELSE p.fees END,
    entry_day = CASE WHEN v_action = 'post' THEN EXCLUDED.entry_day ELSE p.entry_day END,
    connected_bank_id = CASE WHEN v_action = 'post' THEN EXCLUDED.connected_bank_id ELSE p.connected_bank_id END,
    needs_check = false, message = EXCLUDED.message, last_attempt_at = clock_timestamp();
  RETURN v_plan->>'status';
END $$;

-- Each account that an entry of these bank lines ever used.
CREATE FUNCTION public.refresh_card_deposit_balances(p_transaction_ids uuid[])
RETURNS void LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT ledger_refresh_balances(ARRAY(
    SELECT DISTINCT l.account_id FROM journal_entries e JOIN journal_entry_lines l ON l.journal_entry_id = e.id
    WHERE e.reference_type = 'bank_transaction' AND e.reference_id = ANY (p_transaction_ids)));
$$;

-- The user action. The labels of each status are in src/lib/salesPostingUi.ts.
CREATE FUNCTION public.post_card_deposits(p_restaurant_id uuid, p_transaction_ids uuid[])
RETURNS TABLE (bank_transaction_id uuid, status text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_id  uuid;
  v_ids uuid[];
BEGIN
  PERFORM ledger_assert_access(p_restaurant_id);
  IF cardinality(p_transaction_ids) > 100 THEN
    RAISE EXCEPTION 'Choose a maximum of 100 deposits';
  END IF;
  BEGIN
    PERFORM set_config('lock_timeout', '3s', true);
    PERFORM pg_advisory_xact_lock_shared(deposit_match_lock_key(p_restaurant_id));
    PERFORM set_config('lock_timeout', '0', true);
  EXCEPTION WHEN lock_not_available THEN
    RAISE EXCEPTION 'The deposit match is busy. Try again in one minute';
  END;
  v_ids := ARRAY(SELECT bt.id FROM bank_transactions bt
                 WHERE bt.id = ANY (p_transaction_ids) AND bt.restaurant_id = p_restaurant_id);
  PERFORM ledger_lock_bank_lines(v_ids);
  FOR v_id IN SELECT DISTINCT x FROM unnest(p_transaction_ids) x ORDER BY x LOOP
    bank_transaction_id := v_id;
    IF NOT v_id = ANY (v_ids) THEN
      status := 'not_found';
    ELSE
      BEGIN
        status := _post_card_deposit(v_id, 'user');
      EXCEPTION WHEN SQLSTATE 'LG002' THEN
        status := 'closed_month';
      END;
    END IF;
    RETURN NEXT;
  END LOOP;
  PERFORM refresh_card_deposit_balances(v_ids);
END $$;

-- Two registers can suggest the same deposit. A person confirms one match: the rule whose
-- sales fit the deposit best. The list shows the sales of this rule.
CREATE FUNCTION public.deposit_suggested_rule(p_transaction_id uuid)
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT r.id
  FROM deposit_match_links l
  JOIN deposit_match_items i ON i.id = l.item_id
  JOIN deposit_match_rules r ON r.id = i.rule_id
  WHERE l.bank_transaction_id = p_transaction_id AND l.state = 'suggested'
  GROUP BY r.id
  ORDER BY abs(sum(i.expected_amount) * (1 - (r.fee_pct_min + r.fee_pct_max) / 200.0) - sum(l.allocated_amount)), r.id LIMIT 1;
$$;

-- The person confirms the match that the refresh suggested, and the deposit posts. A
-- line with no suggestion takes the open day, or the 2 or 3 days, that it fits best.
-- The link becomes manual, so a later refresh keeps it. A group of days and deposits
-- is one suggestion, so all its links become confirmed.
CREATE FUNCTION public.confirm_card_deposit_match(p_restaurant_id uuid, p_transaction_id uuid)
RETURNS text LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_links uuid[];
  v_items uuid[];
  v_total numeric;
  v_rule  uuid;
  v_reconciled boolean;
  v_first date;
  v_last  date;
BEGIN
  PERFORM ledger_assert_access(p_restaurant_id);
  PERFORM ledger_assert_access(p_restaurant_id, 'edit:banking');
  BEGIN
    PERFORM set_config('lock_timeout', '3s', true);
    PERFORM pg_advisory_xact_lock(deposit_match_lock_key(p_restaurant_id));
    PERFORM set_config('lock_timeout', '0', true);
  EXCEPTION WHEN lock_not_available THEN
    RAISE EXCEPTION 'The deposit match is busy. Try again in one minute';
  END;

  -- Read these after the lock: a second session can confirm a match first.
  SELECT bt.is_reconciled INTO v_reconciled FROM bank_transactions bt WHERE bt.id = p_transaction_id AND bt.restaurant_id = p_restaurant_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'The deposit does not exist';
  ELSIF v_reconciled THEN
    RAISE EXCEPTION 'This deposit is reconciled. Undo the reconciliation first';
  END IF;

  v_rule := deposit_suggested_rule(p_transaction_id);
  WITH RECURSIVE rule_links AS MATERIALIZED (
    SELECT l.id, l.item_id, l.bank_transaction_id FROM deposit_match_links l JOIN deposit_match_items i ON i.id = l.item_id
    WHERE i.restaurant_id = p_restaurant_id AND i.rule_id = v_rule AND l.state = 'suggested'
  ), part AS (
    SELECT l.id, l.item_id, l.bank_transaction_id FROM rule_links l WHERE l.bank_transaction_id = p_transaction_id
    UNION
    SELECT o.id, o.item_id, o.bank_transaction_id FROM part p
    JOIN rule_links o ON o.item_id = p.item_id OR o.bank_transaction_id = p.bank_transaction_id
  )
  SELECT array_agg(p.id), min(i.business_date), max(i.business_date) INTO v_links, v_first, v_last
  FROM part p JOIN deposit_match_items i ON i.id = p.item_id;
  IF v_links IS NULL AND NOT EXISTS (SELECT 1 FROM deposit_match_links l WHERE l.bank_transaction_id = p_transaction_id) THEN
    -- The engine suggested a different deposit for the day, or none. The person chooses this one.
    SELECT array_agg(b.id ORDER BY b.business_date), sum(b.expected_amount), min(b.business_date), max(b.business_date)
      INTO v_items, v_total, v_first, v_last
    FROM (SELECT * FROM deposit_open_days(p_transaction_id) o ORDER BY o.days, o.gap, o.item_id LIMIT 1) o
    JOIN deposit_match_items a ON a.id = o.item_id AND a.restaurant_id = p_restaurant_id
    JOIN deposit_match_items b ON b.rule_id = a.rule_id AND b.business_date BETWEEN a.business_date AND a.business_date + o.days - 1;
    IF v_items IS NULL THEN
      RAISE EXCEPTION 'This deposit has no open sales day. A different deposit can already have it. Refresh the list';
    END IF;
    DELETE FROM deposit_match_links WHERE item_id = ANY (v_items) AND state = 'suggested';
    -- Each day gets its part of the deposit. The running total keeps the cents exact.
    INSERT INTO deposit_match_links (restaurant_id, item_id, bank_transaction_id, allocated_amount, method, state)
    SELECT p_restaurant_id, x.id, bt.id,
           round(bt.amount * x.to_here / v_total, 2) - round(bt.amount * (x.to_here - x.expected_amount) / v_total, 2), 'manual', 'confirmed'
    FROM bank_transactions bt
    CROSS JOIN (SELECT i.id, i.expected_amount, sum(i.expected_amount) OVER (ORDER BY i.business_date) AS to_here
                FROM deposit_match_items i WHERE i.id = ANY (v_items)) x
    WHERE bt.id = p_transaction_id;
    PERFORM _refresh_deposit_matches(p_restaurant_id, v_first, v_last);
  ELSIF v_links IS NOT NULL THEN
    IF EXISTS (SELECT 1 FROM deposit_match_links s JOIN deposit_match_links o ON o.item_id = s.item_id AND o.state = 'confirmed'
               WHERE s.id = ANY (v_links) AND o.bank_transaction_id <> s.bank_transaction_id) THEN
      RAISE EXCEPTION 'A different deposit already has this sales day. Refresh the list';
    END IF;
    DELETE FROM deposit_match_links o WHERE o.state = 'suggested' AND NOT o.id = ANY (v_links)
      AND o.bank_transaction_id IN (SELECT l.bank_transaction_id FROM deposit_match_links l WHERE l.id = ANY (v_links));
    UPDATE deposit_match_links SET state = 'confirmed', method = 'manual' WHERE id = ANY (v_links);
    -- The refresh sets the received amount and the fee of these days.
    PERFORM _refresh_deposit_matches(p_restaurant_id, v_first, v_last);
  END IF;
  RETURN (SELECT c.status FROM post_card_deposits(p_restaurant_id, ARRAY[p_transaction_id]) c);
END $$;

-- The cron job. It posts a matched deposit that has no category, or the category of
-- a rule. It corrects or reverses a deposit of this package when the amounts changed.
CREATE FUNCTION public.post_due_card_deposits(p_limit integer DEFAULT 100)
RETURNS integer LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_id      uuid;
  v_ids     uuid[];
  v_locked  uuid[];
  v_done    uuid[] := '{}';
  v_action  text;
  v_started timestamptz := clock_timestamp();
BEGIN
  -- Only the deposits that changed, and the matched lines that no run read yet.
  SELECT array_agg(x.id ORDER BY x.turn, x.id) INTO v_ids FROM (
    SELECT c.id, row_number() OVER (PARTITION BY c.restaurant_id ORDER BY c.last_attempt_at NULLS FIRST, c.id) AS turn
    FROM (
      SELECT p.bank_transaction_id AS id, p.restaurant_id, p.last_attempt_at
      FROM card_deposit_postings p
      WHERE (p.needs_check AND p.status <> 'error')
        OR (p.status IN ('error', 'no_account', 'account_inactive') AND p.last_attempt_at < now() - interval '1 hour')
      UNION ALL
      SELECT DISTINCT l.bank_transaction_id, l.restaurant_id, NULL::timestamptz
      FROM deposit_match_links l
      WHERE l.state = 'confirmed'
        AND NOT EXISTS (SELECT 1 FROM card_deposit_postings p WHERE p.bank_transaction_id = l.bank_transaction_id)
    ) c
    JOIN sales_posting_settings s ON s.restaurant_id = c.restaurant_id
    JOIN restaurants r ON r.id = c.restaurant_id
    JOIN bank_transactions bt ON bt.id = c.id
    WHERE NOT EXISTS (SELECT 1 FROM fiscal_periods f WHERE f.restaurant_id = c.restaurant_id AND f.is_closed
                        AND bank_txn_entry_day(bt.transaction_date, r.timezone) BETWEEN f.period_start AND f.period_end)
    ORDER BY 2, 1 LIMIT p_limit
  ) x;

  -- Leave a restaurant whose match refresh runs now. The next run takes it.
  v_ids := ARRAY(
    SELECT bt.id FROM bank_transactions bt
    JOIN (SELECT q.restaurant_id, pg_try_advisory_xact_lock_shared(deposit_match_lock_key(q.restaurant_id)) AS free
          FROM (SELECT DISTINCT b.restaurant_id FROM bank_transactions b WHERE b.id = ANY (v_ids) ORDER BY 1 OFFSET 0) q
          OFFSET 0) k ON k.restaurant_id = bt.restaurant_id AND k.free
    WHERE bt.id = ANY (v_ids));

  -- Lock all source rows before the first post. Leave a row that a person uses.
  v_locked := ARRAY(SELECT bt.id FROM bank_transactions bt WHERE bt.id = ANY (v_ids) ORDER BY bt.id FOR UPDATE SKIP LOCKED);
  FOREACH v_id IN ARRAY v_locked LOOP
    EXIT WHEN clock_timestamp() - v_started > interval '5 seconds';
    BEGIN
      v_action := card_deposit_plan(v_id, 'system')->>'action';
      PERFORM _post_card_deposit(v_id, 'system');
      IF v_action IN ('post', 'reverse') THEN
        v_done := v_done || v_id;
      END IF;
    EXCEPTION WHEN query_canceled OR OTHERS THEN
      RAISE WARNING 'post_due_card_deposits: %: %', v_id, SQLERRM;
      INSERT INTO card_deposit_postings (bank_transaction_id, restaurant_id, status, message)
      SELECT v_id, bt.restaurant_id, 'error', SQLERRM FROM bank_transactions bt WHERE bt.id = v_id
      ON CONFLICT ON CONSTRAINT card_deposit_postings_pkey DO UPDATE
        SET status = 'error', message = EXCLUDED.message, last_attempt_at = clock_timestamp();
    END;
  END LOOP;
  IF cardinality(v_done) > 0 THEN
    PERFORM refresh_card_deposit_balances(v_done);
  END IF;
  RETURN cardinality(v_done);
END $$;

-- Deposits after the start date that a person or a rule put in a sales account.
CREATE FUNCTION public.get_deposits_categorized_as_sales(p_restaurant_id uuid)
RETURNS TABLE (row_key uuid, bank_transaction_id uuid, entry_day date, description text, amount numeric,
               account_id uuid, account_name text, match_status text, total_count bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  PERFORM ledger_assert_access(p_restaurant_id, 'view:transactions');
  RETURN QUERY
  SELECT c.row_key, bt.id, x.day, bt.description, c.amount, a.id, a.account_name, card_deposit_lines(bt.id)->>'status',
         count(*) OVER ()
  FROM sales_posting_settings s
  JOIN restaurants r ON r.id = s.restaurant_id
  JOIN bank_transactions bt ON bt.restaurant_id = s.restaurant_id AND bt.amount > 0
    AND bt.transaction_date >= s.start_date - 1
  CROSS JOIN LATERAL (SELECT bank_txn_entry_day(bt.transaction_date, r.timezone) AS day) x
  CROSS JOIN LATERAL (
    SELECT bt.id AS row_key, bt.category_id AS category_id, bt.amount AS amount WHERE bt.is_split IS NOT TRUE
    UNION ALL
    SELECT sp.id, sp.category_id, sp.amount FROM bank_transaction_splits sp WHERE bt.is_split AND sp.transaction_id = bt.id
  ) c
  JOIN chart_of_accounts a ON a.id = c.category_id AND a.account_type = 'revenue'
  WHERE s.restaurant_id = p_restaurant_id AND x.day >= s.start_date
    AND bt.excluded_reason IS NULL AND bt.status <> 'void'
    -- Interest and rebates are income, but they are not sales.
    AND (a.account_subtype::text IN ('sales', 'food_sales', 'beverage_sales', 'alcohol_sales', 'catering_income')
      OR is_gift_redemption_account(a.account_name, a.account_type::text)
      OR EXISTS (SELECT 1 FROM ledger_account_roles lr
                 WHERE lr.restaurant_id = p_restaurant_id AND lr.role = 'sales' AND lr.account_id = a.id))
  ORDER BY x.day DESC, bt.id
  LIMIT 90;
END $$;

-- Each deposit that the owner must check: each line that waits (is_waiting), and each
-- posted line that needs a decision. The set comes from bank_line_waits_for_deposit
-- itself, so a line cannot wait with no message (model: ListFromWait). Reasons:
--   reconciled       the amounts changed after the reconcile. The entry stays.
--   amount_changed   the entry is reversed. The deposit needs a new match.
--   person_cleared   a person cleared the category. The job does not post again.
--   closed_month     a post or a correction waits for the month.
--   crosses_start    a part belongs to days before the start date.
--   before_start     all of it belongs to days before the start date.
--   source_off       the register is off, or the day waits for the choice.
--   account_inactive an account is not active. detail has its name.
--   suggested        more than one match fits. A person must confirm one.
--   fits_day, fits_days  it fits an open sales day, or 2 or 3 days, but has no match.
--   fits_no_day      it has the text of the deposit rule, but no sales day fits.
--   next_run         the next run of the job posts it.
--   checking         it is new. The next refresh reads it, 1 day at most.
--   check_fee, check_match, no_account, error
-- action: confirm (confirm_card_deposit_match), post (post_card_deposits), or category
-- (a person chooses a category on the Banks page).
CREATE FUNCTION public.get_card_deposits_to_check(p_restaurant_id uuid)
RETURNS TABLE (bank_transaction_id uuid, entry_day date, description text, amount numeric, reason text, detail text, action text,
               is_waiting boolean, posted_amount numeric, expected_amount numeric, before_start_amount numeric, total_count bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  PERFORM ledger_assert_access(p_restaurant_id, 'view:transactions');
  RETURN QUERY
  WITH banks AS MATERIALIZED (
    SELECT DISTINCT r.connected_bank_id AS id FROM deposit_match_rules r WHERE r.restaurant_id = p_restaurant_id AND r.active
  ), states AS MATERIALIZED (
    SELECT bt.id, bt.transaction_date, bt.description, bt.amount, x.is_set, r.timezone, p.status, p.lines, p.fees, p.needs_check, p.message,
           -- Only a line of a matched bank, or a line with a posting row, can wait.
           NOT x.is_set AND (bt.connected_bank_id IN (SELECT b.id FROM banks b) OR p.status IS NOT NULL)
             AND bank_line_waits_for_deposit(bt.id) AS waits
    FROM sales_posting_settings s
    JOIN restaurants r ON r.id = s.restaurant_id
    JOIN bank_transactions bt ON bt.restaurant_id = s.restaurant_id AND bt.amount > 0 AND bt.transaction_date >= s.start_date - 1
      AND bt.excluded_reason IS NULL
    LEFT JOIN card_deposit_postings p ON p.bank_transaction_id = bt.id
    CROSS JOIN LATERAL (SELECT bank_line_has_category(bt) AS is_set OFFSET 0) x
    WHERE s.restaurant_id = p_restaurant_id
      AND (NOT x.is_set OR p.needs_check OR p.status NOT IN ('posted', 'person_chose'))
  ), lines AS MATERIALIZED (
    SELECT t.*, k.is_confirmed, k.has_link, card_deposit_plan(t.id, 'system') AS plan,
           d.item_id AS open_day, d.days AS open_days, CASE WHEN k.is_confirmed IS NOT TRUE THEN deposit_suggested_rule(t.id) END AS rule_id
    FROM states t
    CROSS JOIN LATERAL (SELECT bool_or(l.state = 'confirmed') AS is_confirmed, bool_or(true) AS has_link
                        FROM deposit_match_links l WHERE l.bank_transaction_id = t.id) k
    LEFT JOIN LATERAL (SELECT o.item_id, o.days FROM deposit_open_days(t.id) o WHERE t.waits AND k.has_link IS NULL
                       ORDER BY o.days, o.gap, o.item_id LIMIT 1) d ON true
    WHERE t.waits OR t.needs_check OR t.status IS NOT NULL OR k.is_confirmed
  ), reasons AS (
    SELECT x.*, card_deposit_is_frozen(x.id) AS is_frozen, CASE
        WHEN x.plan->>'status' = 'person_chose' THEN NULL
        WHEN x.plan->>'status' = 'reconciled' AND (x.lines IS NOT NULL OR x.waits) THEN 'reconciled'
        WHEN x.plan->>'status' = 'person_cleared' AND (x.waits OR x.is_confirmed) THEN 'person_cleared'
        WHEN x.plan->>'action' IN ('post', 'reverse') AND card_deposit_is_frozen(x.id) THEN 'closed_month'
        WHEN x.plan->>'action' IN ('post', 'reverse') AND x.status = 'error' THEN 'error'
        WHEN x.plan->>'status' IN ('no_account', 'account_inactive') THEN x.plan->>'status'
        WHEN x.is_set AND x.lines IS NOT NULL THEN NULL
        WHEN x.plan->>'action' = 'post' AND x.waits THEN 'next_run'
        WHEN x.status = 'amount_changed' AND NOT x.is_set THEN 'amount_changed'
        WHEN x.lines IS NULL AND x.plan->>'reason' IN ('crosses_start', 'check_fee', 'check_match', 'source_off') THEN x.plan->>'reason'
        WHEN NOT x.is_set AND x.is_confirmed AND x.plan->>'reason' = 'before_start' THEN 'before_start'
        WHEN NOT x.waits THEN NULL
        WHEN x.has_link THEN 'suggested'
        WHEN x.open_days = 1 THEN 'fits_day'
        WHEN x.open_days > 1 THEN 'fits_days'
        WHEN bank_line_is_unread(x.id) THEN 'checking'
        ELSE 'fits_no_day'
      END AS why
    FROM lines x
  )
  SELECT x.id, bank_txn_entry_day(x.transaction_date, x.timezone), x.description, x.amount, x.why,
         CASE WHEN x.why IN ('account_inactive', 'error') THEN COALESCE(x.plan->>'detail', x.message) END,
         CASE WHEN x.is_set THEN 'category'
              WHEN x.is_confirmed AND x.plan->>'reason' = 'ready' AND NOT x.is_frozen THEN 'post'
              WHEN x.is_confirmed IS NOT TRUE AND (x.has_link OR x.open_day IS NOT NULL) THEN 'confirm'
              ELSE 'category' END,
         x.waits,
         -- A person can clear the category before the job reads the row again.
         (SELECT sum(y.credit - y.debit) FROM jsonb_to_recordset(CASE WHEN x.is_set THEN x.lines END) AS y(kind text, debit numeric, credit numeric) WHERE y.kind = 'card'),
         (SELECT sum(i.expected_amount) FROM deposit_match_items i
          WHERE i.id IN (SELECT b.id FROM deposit_match_items a JOIN deposit_match_items b ON b.rule_id = a.rule_id AND b.business_date BETWEEN a.business_date AND a.business_date + x.open_days - 1
                         WHERE a.id = x.open_day
                         UNION SELECT l.item_id FROM deposit_match_links l JOIN deposit_match_items y ON y.id = l.item_id
                         WHERE l.bank_transaction_id = x.id AND (l.state = 'confirmed' OR y.rule_id = x.rule_id)
                         UNION SELECT k::uuid FROM jsonb_object_keys(COALESCE(x.fees, '{}')) k)),
         (x.plan->>'before_start_amount')::numeric, count(*) OVER ()
  FROM reasons x WHERE x.why IS NOT NULL
  ORDER BY x.transaction_date DESC, x.id
  LIMIT 90;
END $$;

-- ---------------------------------------------------------------------------
-- A change makes the deposit due
-- ---------------------------------------------------------------------------

CREATE FUNCTION public.mark_card_deposit_check()
RETURNS trigger LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  IF TG_TABLE_NAME = 'bank_transactions' THEN
    UPDATE card_deposit_postings SET needs_check = true WHERE bank_transaction_id = NEW.id AND NOT needs_check;
    -- The undo of a reconciliation: the other deposits of the same day can change too.
    IF OLD.is_reconciled AND NOT NEW.is_reconciled THEN
      INSERT INTO deposit_match_due (restaurant_id, sale_date)
      SELECT d.restaurant_id, d.sale_date FROM card_deposit_paid_days d WHERE d.bank_transaction_id = NEW.id;
    END IF;
  ELSIF TG_TABLE_NAME = 'deposit_match_items' THEN
    UPDATE card_deposit_postings p SET needs_check = true
    FROM deposit_match_links l
    WHERE l.item_id = NEW.id AND p.bank_transaction_id = l.bank_transaction_id AND NOT p.needs_check;
  ELSE
    UPDATE card_deposit_postings SET needs_check = true
    WHERE bank_transaction_id = COALESCE(NEW.bank_transaction_id, OLD.bank_transaction_id) AND NOT needs_check;
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER mark_card_deposit_check AFTER UPDATE ON public.bank_transactions
  FOR EACH ROW WHEN ((OLD.category_id, OLD.is_categorized, OLD.is_split, OLD.is_transfer, OLD.amount, OLD.status, OLD.excluded_reason, OLD.is_reconciled, OLD.transaction_date, OLD.connected_bank_id)
    IS DISTINCT FROM (NEW.category_id, NEW.is_categorized, NEW.is_split, NEW.is_transfer, NEW.amount, NEW.status, NEW.excluded_reason, NEW.is_reconciled, NEW.transaction_date, NEW.connected_bank_id))
  EXECUTE FUNCTION public.mark_card_deposit_check();
CREATE TRIGGER mark_card_deposit_check AFTER UPDATE ON public.deposit_match_items
  FOR EACH ROW WHEN ((OLD.expected_amount, OLD.received_amount, OLD.fee_amount, OLD.status, OLD.parts)
    IS DISTINCT FROM (NEW.expected_amount, NEW.received_amount, NEW.fee_amount, NEW.status, NEW.parts))
  EXECUTE FUNCTION public.mark_card_deposit_check();
CREATE TRIGGER mark_card_deposit_check AFTER INSERT OR UPDATE OR DELETE ON public.deposit_match_links
  FOR EACH ROW EXECUTE FUNCTION public.mark_card_deposit_check();

-- A month opens again: the deposits that share a sales day with a deposit of that month
-- are due. The queue only: the open and the close hold the period lock.
CREATE FUNCTION public.mark_deposits_of_open_month()
RETURNS trigger LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  INSERT INTO deposit_match_due (restaurant_id, sale_date)
  SELECT DISTINCT i.restaurant_id, i.business_date
  FROM bank_transactions bt
  JOIN deposit_match_links l ON l.bank_transaction_id = bt.id AND l.state = 'confirmed'
  JOIN deposit_match_items i ON i.id = l.item_id
  WHERE bt.restaurant_id = NEW.restaurant_id AND bt.transaction_date >= NEW.period_start AND bt.transaction_date < NEW.period_end + 2
    AND EXISTS (SELECT 1 FROM deposit_match_links o WHERE o.item_id = l.item_id AND o.id <> l.id AND o.state = 'confirmed');
  RETURN NULL;
END $$;
CREATE TRIGGER mark_deposits_of_open_month AFTER UPDATE ON public.fiscal_periods
  FOR EACH ROW WHEN (OLD.is_closed AND NOT NEW.is_closed) EXECUTE FUNCTION public.mark_deposits_of_open_month();

-- A card account goes out of use. Its posted days have card money that no deposit can
-- clear, so the days are due: they move to the card account of now. A day that a
-- deposit paid is clear, and a day of a closed month cannot change.
CREATE FUNCTION public.mark_days_of_inactive_account()
RETURNS trigger LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  INSERT INTO pos_sales_day_changes (restaurant_id, sale_date, pos_source)
  SELECT d.restaurant_id, d.sale_date, d.pos_source
  FROM pos_sales_days d
  WHERE d.restaurant_id = NEW.restaurant_id AND d.journal_entry_id IS NOT NULL
    AND d.posted_lines @> jsonb_build_array(jsonb_build_object('kind', 'card', 'account_id', NEW.id))
    AND NOT EXISTS (SELECT 1 FROM card_deposit_paid_days p WHERE p.restaurant_id = d.restaurant_id AND p.pos_source = d.pos_source
                      AND p.sale_date >= d.sale_date AND p.parts @> jsonb_build_array(jsonb_build_object('d', d.sale_date)))
    AND NOT EXISTS (SELECT 1 FROM fiscal_periods f WHERE f.restaurant_id = d.restaurant_id AND f.is_closed
                      AND d.sale_date BETWEEN f.period_start AND f.period_end);
  RETURN NULL;
END $$;
CREATE TRIGGER mark_days_of_inactive_account AFTER UPDATE OF is_active ON public.chart_of_accounts
  FOR EACH ROW WHEN (OLD.is_active AND NOT NEW.is_active) EXECUTE FUNCTION public.mark_days_of_inactive_account();

-- ---------------------------------------------------------------------------
-- The match refresh and the bank rules must respect a posted deposit
-- ---------------------------------------------------------------------------

-- The links that the refresh must keep: the links of each posted deposit, and the links
-- of the days and deposits that share a day with it. It also adds an absent link again,
-- because a paid day must not go to a second deposit.
CREATE FUNCTION public.keep_posted_deposit_links(p_rule_id uuid, p_items uuid[])
RETURNS uuid[] LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  DELETE FROM deposit_match_links l
  WHERE l.item_id = ANY (p_items) AND l.state = 'suggested'
    AND EXISTS (SELECT 1 FROM card_deposit_paid_days d WHERE d.bank_transaction_id = l.bank_transaction_id);
  INSERT INTO deposit_match_links (restaurant_id, item_id, bank_transaction_id, allocated_amount, method, state, match_reason)
  SELECT d.restaurant_id, i.id, d.bank_transaction_id, d.amount, 'auto', 'confirmed', 'posted'
  FROM deposit_match_items i
  JOIN deposit_match_rules r ON r.id = i.rule_id
  JOIN card_deposit_paid_days d ON d.restaurant_id = i.restaurant_id AND d.pos_source = r.pos_source AND d.sale_date = i.business_date
  JOIN bank_transactions bt ON bt.id = d.bank_transaction_id
  WHERE i.rule_id = p_rule_id AND i.id = ANY (p_items) AND d.amount <= bt.amount - (
      SELECT COALESCE(sum(l.allocated_amount), 0) FROM deposit_match_links l WHERE l.bank_transaction_id = bt.id AND l.state = 'confirmed')
    AND NOT EXISTS (SELECT 1 FROM deposit_match_links l WHERE l.item_id = i.id AND l.bank_transaction_id = bt.id);

  RETURN ARRAY(
    WITH RECURSIVE rule_links AS MATERIALIZED (
      SELECT l.id, l.item_id, l.bank_transaction_id FROM deposit_match_links l WHERE l.item_id = ANY (p_items) AND l.state = 'confirmed'
    ), walk AS (
      SELECT l.item_id FROM rule_links l WHERE EXISTS (SELECT 1 FROM card_deposit_paid_days d WHERE d.bank_transaction_id = l.bank_transaction_id)
      UNION
      SELECT b.item_id FROM walk w
      JOIN rule_links a ON a.item_id = w.item_id
      JOIN rule_links b ON b.bank_transaction_id = a.bank_transaction_id
    )
    SELECT l.id FROM rule_links l WHERE l.item_id IN (SELECT item_id FROM walk));
END $$;

-- The open sales days that a bank line fits: one day, or 2 or 3 days in a row. This is
-- the same test as in the refresh. item_id is the first day. gap 0 is the middle of the
-- fee limits.
CREATE FUNCTION public.deposit_open_days(p_transaction_id uuid)
RETURNS TABLE (item_id uuid, days integer, gap numeric)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_txn   bank_transactions%ROWTYPE;
  v_start date;
  r       deposit_match_rules%ROWTYPE;
BEGIN
  -- Read the line and the rule first. Then the search reads the items of 30 days only.
  SELECT * INTO v_txn FROM bank_transactions WHERE id = p_transaction_id AND amount > 0;
  SELECT s.start_date INTO v_start FROM sales_posting_settings s WHERE s.restaurant_id = v_txn.restaurant_id;
  IF v_start IS NULL THEN
    RETURN;
  END IF;
  FOR r IN
    SELECT * FROM deposit_match_rules x WHERE x.restaurant_id = v_txn.restaurant_id AND x.connected_bank_id = v_txn.connected_bank_id AND x.active
      AND (x.descriptor_pattern IS NULL OR v_txn.description ~* x.descriptor_pattern)
  LOOP
    RETURN QUERY
    WITH open_items AS MATERIALIZED (
      SELECT i.id, i.business_date, i.expected_amount,
             v_txn.transaction_date >= deposit_match_lag_window_start(i.business_date, r.lag_days_min) AS can_start,
             v_txn.transaction_date < deposit_match_lag_window_end(i.business_date, r.lag_days_max) AS can_end
      FROM deposit_match_items i
      WHERE i.restaurant_id = r.restaurant_id AND i.rule_id = r.id AND i.expected_amount > 0
        AND i.business_date BETWEEN v_txn.transaction_date::date - 30 AND v_txn.transaction_date::date + 2
        AND NOT EXISTS (SELECT 1 FROM deposit_match_links l WHERE l.item_id = i.id AND l.state = 'confirmed')
    )
    SELECT a.id, n + 1, abs(g.total * (1 - (r.fee_pct_min + r.fee_pct_max) / 200.0) - v_txn.amount)
    FROM open_items a
    CROSS JOIN generate_series(0, 2) AS n
    CROSS JOIN LATERAL (SELECT count(*) AS n_days, sum(b.expected_amount) AS total, bool_or(b.can_end AND b.business_date = a.business_date + n) AS can_end
                        FROM open_items b WHERE b.business_date BETWEEN a.business_date AND a.business_date + n) g
    WHERE a.can_start AND g.can_end AND g.n_days = n + 1 AND a.business_date + n >= v_start
      AND CASE WHEN r.settlement = 'gross'
            THEN abs(g.total - v_txn.amount) <= GREATEST(r.amount_tolerance, g.total * r.amount_tolerance_pct)
            ELSE g.total - v_txn.amount BETWEEN g.total * r.fee_pct_min / 100.0 AND g.total * r.fee_pct_max / 100.0 END;
    -- Two deposits can pay one day. When one of them is absent, the day has an unpaid rest.
    -- A day whose deposits are already in the fee limits has none.
    RETURN QUERY
    SELECT i.id, 1, abs(x.rest - i.expected_amount * (r.fee_pct_min + r.fee_pct_max) / 200.0 - v_txn.amount)
    FROM deposit_match_items i
    CROSS JOIN LATERAL (SELECT i.expected_amount - sum(l.allocated_amount) AS rest FROM deposit_match_links l
                        WHERE l.item_id = i.id AND l.state = 'confirmed') x
    CROSS JOIN LATERAL (SELECT GREATEST(r.amount_tolerance, i.expected_amount * r.amount_tolerance_pct) AS tolerance) t
    WHERE i.restaurant_id = r.restaurant_id AND i.rule_id = r.id AND i.business_date >= v_start
      AND i.business_date BETWEEN v_txn.transaction_date::date - 30 AND v_txn.transaction_date::date
      AND x.rest > i.expected_amount * r.fee_pct_max / 100.0 + t.tolerance
      AND x.rest - v_txn.amount BETWEEN i.expected_amount * r.fee_pct_min / 100.0 - t.tolerance AND i.expected_amount * r.fee_pct_max / 100.0 + t.tolerance
      AND v_txn.transaction_date >= deposit_match_lag_window_start(i.business_date, r.lag_days_min)
      AND v_txn.transaction_date < deposit_match_lag_window_end(i.business_date, r.lag_days_max);
  END LOOP;
END $$;

-- True when no refresh read this line yet, 1 day at most.
CREATE FUNCTION public.bank_line_is_unread(p_transaction_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT EXISTS (
    SELECT 1 FROM bank_transactions bt
    JOIN deposit_match_rules r ON r.restaurant_id = bt.restaurant_id AND r.connected_bank_id = bt.connected_bank_id AND r.active
      AND (r.descriptor_pattern IS NULL OR bt.description ~* r.descriptor_pattern)
    CROSS JOIN LATERAL (
      -- The sales days whose window has this line.
      SELECT bool_or(i.computed_at > bt.created_at) AS is_read
      FROM deposit_match_items i
      WHERE i.restaurant_id = r.restaurant_id AND i.rule_id = r.id AND i.business_date BETWEEN bt.transaction_date::date - 30 AND bt.transaction_date::date
        AND bt.transaction_date >= deposit_match_lag_window_start(i.business_date, r.lag_days_min)
        AND bt.transaction_date < deposit_match_lag_window_end(i.business_date, r.lag_days_max)) d
    WHERE bt.id = p_transaction_id AND bt.created_at > now() - interval '1 day'
      AND NOT COALESCE(d.is_read,
        -- No sales day is near: a later refresh of any day read the line.
        EXISTS (SELECT 1 FROM deposit_match_items i WHERE i.rule_id = r.id AND i.computed_at > bt.created_at)));
$$;

-- True while a deposit rule can still match this bank line, or while a person must look
-- at it. A bank rule and the AI leave it: the sale is already in the books. The owner
-- list shows each such line. The line waits when
--   its entry reversed, or a person cleared it.
--   it has a match with a day from the start date.
--   it fits open sales days, or the unpaid rest of a day.
--   it has the text of the deposit rule, but it fits no day.
--   no refresh read it yet, 1 day at most.
CREATE FUNCTION public.bank_line_waits_for_deposit(p_transaction_id uuid)
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER COST 10000 SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_txn     bank_transactions%ROWTYPE;
  v_start   date;
  v_text    boolean;
  v_matched boolean;
BEGIN
  SELECT * INTO v_txn FROM bank_transactions WHERE id = p_transaction_id;
  IF v_txn.id IS NULL OR v_txn.amount <= 0 OR v_txn.is_transfer OR v_txn.excluded_reason IS NOT NULL OR v_txn.status = 'void' THEN
    RETURN false;
  END IF;
  SELECT s.start_date INTO v_start FROM sales_posting_settings s JOIN restaurants r ON r.id = s.restaurant_id
  WHERE s.restaurant_id = v_txn.restaurant_id AND bank_txn_entry_day(v_txn.transaction_date, r.timezone) >= s.start_date;
  IF v_start IS NULL THEN
    RETURN false;
  END IF;
  IF EXISTS (SELECT 1 FROM card_deposit_postings p WHERE p.bank_transaction_id = p_transaction_id AND p.status IN ('amount_changed', 'person_cleared')) THEN
    RETURN true;
  END IF;
  -- v_text: a rule names this line. NULL: no rule has this bank and this line.
  SELECT bool_or(r.descriptor_pattern IS NOT NULL) INTO v_text FROM deposit_match_rules r
  WHERE r.restaurant_id = v_txn.restaurant_id AND r.connected_bank_id = v_txn.connected_bank_id AND r.active
    AND (r.descriptor_pattern IS NULL OR v_txn.description ~* r.descriptor_pattern);
  IF v_text IS NULL THEN
    RETURN false;
  END IF;
  -- A match with days before the start only: no sales day can take the line.
  SELECT bool_or(i.business_date >= v_start) INTO v_matched
  FROM deposit_match_links l JOIN deposit_match_items i ON i.id = l.item_id WHERE l.bank_transaction_id = p_transaction_id;
  IF v_matched IS NOT NULL THEN
    RETURN v_matched OR EXISTS (SELECT 1 FROM deposit_open_days(p_transaction_id));
  END IF;
  RETURN v_text OR bank_line_is_unread(p_transaction_id) OR EXISTS (SELECT 1 FROM deposit_open_days(p_transaction_id));
END $$;

-- The owner turns a deposit rule off, or changes it. The rule sweep must read the lines
-- that waited for it again.
CREATE FUNCTION public.free_lines_of_deposit_rule()
RETURNS trigger LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  UPDATE bank_transactions SET rules_evaluated_at = '-infinity'
  WHERE id IN (
    SELECT bt.id FROM bank_transactions bt
    WHERE bt.restaurant_id = OLD.restaurant_id AND bt.connected_bank_id = OLD.connected_bank_id AND bt.amount > 0
      AND bt.is_categorized IS NOT TRUE AND bt.is_split IS NOT TRUE AND bt.rules_evaluated_at > '-infinity'
    ORDER BY bt.id FOR NO KEY UPDATE SKIP LOCKED);
  RETURN NULL;
END $$;
CREATE TRIGGER free_lines_of_deposit_rule AFTER DELETE ON public.deposit_match_rules
  FOR EACH ROW EXECUTE FUNCTION public.free_lines_of_deposit_rule();
CREATE TRIGGER free_lines_of_changed_deposit_rule AFTER UPDATE ON public.deposit_match_rules
  FOR EACH ROW WHEN ((OLD.active, OLD.descriptor_pattern, OLD.connected_bank_id) IS DISTINCT FROM (NEW.active, NEW.descriptor_pattern, NEW.connected_bank_id))
  EXECUTE FUNCTION public.free_lines_of_deposit_rule();

-- The expected deposits of a rule. A day with more refunds than card sales gives a
-- negative amount, and the processor takes it from the next deposit. So the next day
-- with enough sales takes the refunds, and the refund day has 0.
--   The result of a day does not depend on the range: the read starts 90 days before
--   and ends 45 days after it. A refund waits for 45 days at most.
--   is_linked: a day outside the range that shares a refund with a day in the range.
--   A day that a posted deposit paid keeps the days that it paid, with the saved rule.
--   A refund that came later goes to the next day that no deposit paid.
CREATE FUNCTION public.deposit_match_expected(p_pos_source text, p_restaurant_id uuid, p_start date, p_end date, p_config jsonb)
RETURNS TABLE (business_date date, expected_amount numeric, row_count integer, parts jsonb, is_linked boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_day   record;
  v_part  record;
  v_paid  date[] := '{}';
  v_carry numeric := 0;
  v_held  jsonb := '[]';
BEGIN
  FOR v_day IN
    SELECT DISTINCT ON (d.sale_date) d.sale_date, d.parts, d.rule FROM card_deposit_paid_days d
    WHERE d.restaurant_id = p_restaurant_id AND d.pos_source = p_pos_source AND d.sale_date BETWEEN p_start - 90 AND p_end + 90
    ORDER BY d.sale_date, d.bank_transaction_id
  LOOP
    v_paid := v_paid || ARRAY(SELECT x.d FROM jsonb_to_recordset(v_day.parts) AS x(d date));
    CONTINUE WHEN NOT EXISTS (SELECT 1 FROM jsonb_to_recordset(v_day.parts) AS x(d date) WHERE x.d BETWEEN p_start AND p_end);
    business_date := v_day.sale_date; expected_amount := 0; row_count := 0; parts := '[]'; is_linked := true;
    FOR v_part IN
      SELECT x.d, COALESCE(sum(s.expected_amount), 0) AS a, COALESCE(sum(s.row_count), 0)::integer AS n
      FROM jsonb_to_recordset(v_day.parts) AS x(d date)
      LEFT JOIN LATERAL deposit_match_dispatch(p_pos_source, p_restaurant_id, x.d, x.d, v_day.rule->'source_config') s ON true
      GROUP BY x.d ORDER BY x.d
    LOOP
      expected_amount := expected_amount + v_part.a;
      parts := parts || jsonb_build_object('d', v_part.d, 'a', v_part.a);
      IF v_part.d = v_day.sale_date THEN
        row_count := v_part.n;
      ELSE
        RETURN QUERY SELECT v_part.d, 0::numeric, v_part.n, NULL::jsonb, true;
      END IF;
    END LOOP;
    IF jsonb_array_length(parts) = 1 THEN
      parts := NULL;
    END IF;
    RETURN NEXT;
  END LOOP;

  FOR v_day IN
    SELECT d.* FROM deposit_match_dispatch(p_pos_source, p_restaurant_id, p_start - 90, p_end + 45, p_config) d
    WHERE NOT d.business_date = ANY (v_paid) ORDER BY d.business_date
  LOOP
    -- A refund that no day took in 45 days stays on its own day.
    RETURN QUERY SELECT x.d, x.a, x.n, NULL::jsonb, false FROM jsonb_to_recordset(v_held) AS x(d date, a numeric, n integer) WHERE x.d < v_day.business_date - 45;
    SELECT COALESCE(jsonb_agg(jsonb_build_object('d', x.d, 'a', x.a, 'n', x.n) ORDER BY x.d), '[]'), COALESCE(sum(x.a), 0) INTO v_held, v_carry
    FROM jsonb_to_recordset(v_held) AS x(d date, a numeric, n integer) WHERE x.d >= v_day.business_date - 45;

    IF v_day.expected_amount + v_carry < 0 THEN
      v_held := v_held || jsonb_build_object('d', v_day.business_date, 'a', v_day.expected_amount, 'n', v_day.row_count);
      CONTINUE;
    END IF;
    business_date := v_day.business_date; expected_amount := v_day.expected_amount + v_carry; row_count := v_day.row_count;
    parts := NULL; is_linked := false;
    IF v_held <> '[]' THEN
      is_linked := v_day.business_date BETWEEN p_start AND p_end
        OR EXISTS (SELECT 1 FROM jsonb_to_recordset(v_held) AS x(d date) WHERE x.d BETWEEN p_start AND p_end);
      parts := (SELECT jsonb_agg(jsonb_build_object('d', x.d, 'a', x.a) ORDER BY x.d) FROM jsonb_to_recordset(v_held) AS x(d date, a numeric))
        || jsonb_build_object('d', v_day.business_date, 'a', v_day.expected_amount);
      RETURN QUERY SELECT x.d, 0::numeric, x.n, NULL::jsonb, is_linked FROM jsonb_to_recordset(v_held) AS x(d date, n integer);
    END IF;
    RETURN NEXT;
    v_carry := 0;
    v_held  := '[]';
  END LOOP;
  -- No later day took these refunds yet.
  RETURN QUERY SELECT x.d, x.a, x.n, NULL::jsonb, false FROM jsonb_to_recordset(v_held) AS x(d date, a numeric, n integer);
END $$;

DO $$
DECLARE
  f constant regprocedure := 'public.refresh_deposit_matches(uuid, date, date)';
BEGIN
  PERFORM replace_in_function(f, $o$  v_piece           numeric;
$o$, $n$  v_piece           numeric;
  v_keep            uuid[];
  v_held            uuid[];
  v_read_dates      date[];
$n$);
  -- The body has no check of the user. refresh_deposit_matches below has it. Only the cron
  -- job and confirm_card_deposit_match call the body, after their own checks.
  PERFORM replace_in_function(f, $o$  IF NOT (
    public.user_has_capability(p_restaurant_id, 'view:banking')
    AND public.user_has_capability(p_restaurant_id, 'view:pos_sales')
  ) THEN
    RAISE EXCEPTION
      'refresh_deposit_matches: caller lacks view:banking and view:pos_sales for restaurant %',
      p_restaurant_id;
  END IF;
$o$, '');
  PERFORM replace_in_function(f, $o$  FOR v_rule IN
    SELECT * FROM public.deposit_match_rules$o$, $n$  PERFORM pg_advisory_xact_lock(public.deposit_match_lock_key(p_restaurant_id));
  PERFORM set_config('deposit_match.failed', '', true);
  -- Lock the bank lines in id order, as each other writer does. Without this, the
  -- links below lock them in the order of the match.
  PERFORM 1 FROM public.bank_transactions bt
  WHERE bt.restaurant_id = p_restaurant_id AND bt.amount > 0
    AND bt.connected_bank_id IN (SELECT r.connected_bank_id FROM public.deposit_match_rules r WHERE r.restaurant_id = p_restaurant_id AND r.active)
    AND bt.transaction_date >= p_start_date - 10 AND bt.transaction_date < p_end_date + 60
  ORDER BY bt.id FOR KEY SHARE;
  -- The lines that the rule sweep skipped, because they wait.
  v_held := ARRAY(
    SELECT bt.id FROM public.bank_transactions bt
    WHERE bt.restaurant_id = p_restaurant_id AND bt.amount > 0 AND bt.is_categorized IS NOT TRUE AND bt.is_split IS NOT TRUE
      AND bt.rules_evaluated_at > '-infinity'
      AND bt.transaction_date >= p_start_date - 10 AND bt.transaction_date < p_end_date + 60
      AND public.bank_line_waits_for_deposit(bt.id));

  FOR v_rule IN
    SELECT * FROM public.deposit_match_rules$n$);
  PERFORM replace_in_function(f, $o$      DELETE FROM public.deposit_match_links l
      USING public.deposit_match_items i$o$, $n$      -- A bank that is offline sends no new lines, so its links stay. The links of a
      -- posted deposit stay: only a change of its own sales reverses it.
      v_keep := public.keep_posted_deposit_links(v_rule.id, v_scope_items);
      DELETE FROM public.deposit_match_links l
      USING public.deposit_match_items i$n$);
  PERFORM replace_in_function(f, $o$        AND i.id = ANY(v_scope_items)
        AND l.method = 'auto';$o$, $n$        AND i.id = ANY(v_scope_items)
        AND l.method = 'auto'
        AND v_bank.status = 'connected' AND v_bank.data_current_through IS NOT NULL
        AND NOT (l.id = ANY(v_keep));$n$);
  PERFORM replace_in_function(f, $o$FROM public.deposit_match_dispatch($o$, $n$FROM public.deposit_match_expected($n$);
  -- A refund and the day that takes it change together, also outside the range.
  PERFORM replace_in_function(f, $o$      FOR v_src IN
        SELECT * FROM$o$, $n$      v_read_dates := '{}';
      FOR v_src IN
        SELECT * FROM$n$);
  PERFORM replace_in_function(f, $o$          OR v_src.business_date = ANY(COALESCE(v_scope_dates, '{}'))
        );$o$, $n$          OR v_src.business_date = ANY(COALESCE(v_scope_dates, '{}'))
          OR v_src.is_linked
        );
        v_read_dates := v_read_dates || v_src.business_date;$n$);
  PERFORM replace_in_function(f, $o$source_row_count, computed_at, status)$o$, $n$source_row_count, computed_at, status, parts)$n$);
  PERFORM replace_in_function(f, $o$v_src.row_count, now(), 'pending')$o$, $n$v_src.row_count, now(), 'pending', v_src.parts)$n$);
  PERFORM replace_in_function(f, $o$            source_row_count = EXCLUDED.source_row_count,
$o$, $n$            source_row_count = EXCLUDED.source_row_count,
            parts = EXCLUDED.parts,
$n$);
  -- A day whose card sales went away must not keep its old amount: a deposit can match it.
  PERFORM replace_in_function(f, $o$      -- Add the items that Step 1 just created in the margins.$o$, $n$      UPDATE public.deposit_match_items
      SET expected_amount = 0, parts = NULL, source_row_count = 0, computed_at = now()
      WHERE id = ANY(v_scope_items) AND source_row_count > 0 AND NOT (business_date = ANY(v_read_dates));

      -- Add the items that Step 1 just created in the margins.$n$);
  PERFORM replace_in_function(f, $o$        SELECT i.id FROM public.deposit_match_items i
        WHERE i.rule_id = v_rule.id
          AND i.business_date BETWEEN p_start_date - 2 AND p_end_date + 2
      ) x;$o$, $n$        SELECT i.id FROM public.deposit_match_items i
        WHERE i.rule_id = v_rule.id
          AND (i.business_date BETWEEN p_start_date - 2 AND p_end_date + 2 OR i.business_date = ANY(v_read_dates))
      ) x;$n$);
  PERFORM replace_in_function(f, $o$        IF v_received > 0 THEN
          IF v_diff BETWEEN$o$, $n$        IF v_received = 0 AND v_item.expected_amount = 0 THEN
          v_status := 'matched'; v_reason := 'refund_carried'; v_fee := 0;
        ELSIF v_received > 0 THEN
          IF v_diff BETWEEN$n$);
  PERFORM replace_in_function(f, $o$      SET status = 'incomplete', status_reason = 'rule_error', computed_at = now()
      WHERE rule_id = v_rule.id
        AND (id = ANY(v_scope_items)
             OR (v_scope_items IS NULL AND business_date BETWEEN p_start_date AND p_end_date));
    END;
  END LOOP;
$o$, $n$      SET status = 'incomplete', status_reason = 'rule_error', computed_at = now()
      WHERE rule_id = v_rule.id
        AND (id = ANY(v_scope_items)
             OR (v_scope_items IS NULL AND business_date BETWEEN p_start_date AND p_end_date));
      RAISE WARNING 'refresh_deposit_matches: rule %: %', v_rule.id, SQLERRM;
      -- The cron job reads this, and keeps the days in its queue.
      PERFORM set_config('deposit_match.failed', 'yes', true);
    END;
  END LOOP;

  -- The wait of these lines ended. The rule sweep must read them again.
  UPDATE public.bank_transactions SET rules_evaluated_at = '-infinity'
  WHERE id IN (
    SELECT bt.id FROM public.bank_transactions bt
    WHERE bt.id = ANY(v_held) AND bt.is_categorized IS NOT TRUE AND NOT public.bank_line_waits_for_deposit(bt.id)
    ORDER BY bt.id FOR NO KEY UPDATE SKIP LOCKED);
$n$);

  -- Package 1 owns these two functions. Only one condition is new in each.
  PERFORM replace_in_function('public.apply_rules_to_bank_transactions_internal(uuid, integer, boolean)'::regprocedure,
    $o$      AND bt.rules_evaluated_at < v_rules_changed_at
$o$, $n$      AND bt.rules_evaluated_at < v_rules_changed_at
      AND NOT public.bank_line_waits_for_deposit(bt.id)
$n$);
  PERFORM replace_in_function('public.post_bank_transaction_entry(uuid, jsonb, text, text, boolean)'::regprocedure,
    $o$  v_accounts := ledger_bank_line_accounts(ARRAY[p_transaction_id]);$o$,
    $n$  IF p_source IN ('rule', 'ai') AND bank_line_waits_for_deposit(p_transaction_id) THEN
    RAISE EXCEPTION 'This deposit waits for its match with the register sales. A person can change it' USING ERRCODE = 'LG042';
  END IF;

  v_accounts := ledger_bank_line_accounts(ARRAY[p_transaction_id]);$n$);
END $$;
DROP FUNCTION public.replace_in_function(regprocedure, text, text);

ALTER FUNCTION public.refresh_deposit_matches(uuid, date, date) RENAME TO _refresh_deposit_matches;
CREATE FUNCTION public.refresh_deposit_matches(p_restaurant_id uuid, p_start_date date, p_end_date date)
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  -- No user: ledger_assert_access permits only the service role and a cron job.
  IF auth.uid() IS NULL THEN
    PERFORM ledger_assert_access(p_restaurant_id, 'view:banking');
  ELSIF NOT (user_has_capability(p_restaurant_id, 'view:banking') AND user_has_capability(p_restaurant_id, 'view:pos_sales')) THEN
    RAISE EXCEPTION 'refresh_deposit_matches: caller lacks view:banking and view:pos_sales for restaurant %', p_restaurant_id
      USING ERRCODE = '42501';
  END IF;
  PERFORM _refresh_deposit_matches(p_restaurant_id, p_start_date, p_end_date);
END $$;

-- The cron job for new matches. It reads the last 14 sales days of each restaurant
-- that posts its sales, the days of an outage, and each day that posted again.
-- The oldest refresh goes first.
CREATE FUNCTION public.refresh_due_deposit_matches()
RETURNS integer LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_restaurant uuid;
  v_from       date;
  v_day        date;
  v_last       date;
  v_days       date[];
  v_due        date[];
  v_failed     boolean;
  v_count      integer := 0;
  v_started    timestamptz := clock_timestamp();
BEGIN
  FOR v_restaurant IN
    SELECT s.restaurant_id FROM sales_posting_settings s
    WHERE EXISTS (SELECT 1 FROM deposit_match_rules r WHERE r.restaurant_id = s.restaurant_id AND r.active)
      -- With no rule, a posted deposit must still see a change of its own sales.
      OR EXISTS (SELECT 1 FROM deposit_match_due d WHERE d.restaurant_id = s.restaurant_id)
    ORDER BY (SELECT max(i.computed_at) FROM deposit_match_items i WHERE i.restaurant_id = s.restaurant_id) NULLS FIRST
  LOOP
    EXIT WHEN clock_timestamp() - v_started > interval '20 seconds';
    BEGIN
      -- A person refreshes or posts now. The next run takes this restaurant.
      CONTINUE WHEN NOT pg_try_advisory_xact_lock(deposit_match_lock_key(v_restaurant));
      -- After an outage, or after a rule is on again, go back to the oldest day that has
      -- no match and that the bank data now covers.
      SELECT LEAST(CURRENT_DATE - 14, min(i.business_date)) INTO v_from
      FROM deposit_match_items i
      JOIN sales_posting_settings s ON s.restaurant_id = i.restaurant_id AND i.business_date >= s.start_date
      JOIN deposit_match_rules r ON r.id = i.rule_id AND r.active
      JOIN connected_banks b ON b.id = r.connected_bank_id AND b.status = 'connected'
      WHERE i.restaurant_id = v_restaurant AND i.status = 'incomplete' AND i.status_reason IN ('bank_stale', 'rule_inactive')
        AND b.data_current_through >= (deposit_match_business_days_after(i.business_date, r.lag_days_max) + 1)::timestamp AT TIME ZONE 'UTC';
      -- Delete the queue before the read of the payments.
      WITH gone AS (DELETE FROM deposit_match_due d WHERE d.restaurant_id = v_restaurant RETURNING d.sale_date)
      SELECT COALESCE(array_agg(DISTINCT sale_date), '{}') INTO v_due FROM gone;
      -- Also the older days that got a bank line after their last refresh.
      v_days := ARRAY(
        SELECT x FROM unnest(v_due) x WHERE x < v_from
        UNION
        SELECT i.business_date
        FROM deposit_match_items i
        JOIN sales_posting_settings s ON s.restaurant_id = i.restaurant_id
        JOIN deposit_match_rules r ON r.id = i.rule_id AND r.active
        JOIN bank_transactions bt ON bt.restaurant_id = i.restaurant_id AND bt.connected_bank_id = r.connected_bank_id
          AND bt.amount > 0 AND bt.created_at > i.computed_at
          AND bt.transaction_date >= deposit_match_lag_window_start(i.business_date, r.lag_days_min)
          AND bt.transaction_date < deposit_match_lag_window_end(i.business_date, r.lag_days_max)
        WHERE i.restaurant_id = v_restaurant AND i.business_date >= s.start_date - 3 AND i.business_date < v_from
          AND NOT EXISTS (SELECT 1 FROM deposit_match_links l WHERE l.item_id = i.id AND l.state = 'confirmed')
        ORDER BY 1);
      v_failed := false;
      -- One refresh for the days of 31 days in a row. A first run can have 365 days.
      FOR v_day, v_last IN SELECT min(x), max(x) FROM unnest(v_days) x GROUP BY (x - DATE '2000-01-01') / 31 ORDER BY 1 LOOP
        PERFORM _refresh_deposit_matches(v_restaurant, v_day, v_last);
        v_failed := v_failed OR current_setting('deposit_match.failed', true) = 'yes';
      END LOOP;
      PERFORM _refresh_deposit_matches(v_restaurant, v_from, CURRENT_DATE);
      v_failed := v_failed OR current_setting('deposit_match.failed', true) = 'yes';
      IF v_failed THEN
        -- The refresh catches its own error. Try these days again in the next run.
        INSERT INTO deposit_match_due (restaurant_id, sale_date) SELECT v_restaurant, x FROM unnest(v_due) x;
        RAISE WARNING 'refresh_due_deposit_matches: %: the refresh of a rule failed', v_restaurant;
      END IF;
      -- A sales day can change with the same expected amount, for example when its register goes off.
      UPDATE card_deposit_postings p SET needs_check = true
      WHERE NOT p.needs_check AND p.bank_transaction_id IN (
        SELECT l.bank_transaction_id FROM deposit_match_items i JOIN deposit_match_links l ON l.item_id = i.id
        WHERE i.restaurant_id = v_restaurant AND i.business_date = ANY (v_due)
        UNION
        SELECT d.bank_transaction_id FROM card_deposit_paid_days d CROSS JOIN LATERAL jsonb_to_recordset(d.parts) AS x(d date)
        WHERE d.restaurant_id = v_restaurant AND d.sale_date >= (SELECT min(y) FROM unnest(v_due) y) AND x.d = ANY (v_due));
      v_count := v_count + 1;
    EXCEPTION WHEN query_canceled OR OTHERS THEN
      RAISE WARNING 'refresh_due_deposit_matches: %: %', v_restaurant, SQLERRM;
    END;
  END LOOP;
  RETURN v_count;
END $$;

DO $$
DECLARE f record;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS sig, p.proname FROM pg_proc p
           WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN (
             'deposit_match_lock_key', 'refresh_deposit_matches', '_refresh_deposit_matches', 'deposit_suggested_rule', 'bank_line_is_unread', 'free_lines_of_deposit_rule', 'card_deposit_is_frozen', 'card_deposit_lines', 'card_deposit_amounts', 'card_deposit_plan', 'mark_card_deposit_check', 'mark_deposits_of_open_month', 'mark_days_of_inactive_account', 'bank_line_has_category', 'sales_day_card_account', 'card_deposit_parts_now', 'card_deposit_is_ours', 'deposit_open_days', 'deposit_match_expected', 'card_deposit_set_by_rule', '_post_card_deposit',
             'confirm_card_deposit_match', 'keep_posted_deposit_links', 'bank_line_waits_for_deposit', 'get_card_deposits_to_check', 'refresh_card_deposit_balances', 'refresh_due_deposit_matches', 'post_card_deposits', 'post_due_card_deposits',
             'get_deposits_categorized_as_sales')
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f.sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f.sig);
    IF f.proname IN ('refresh_deposit_matches', 'post_card_deposits', 'confirm_card_deposit_match', 'get_deposits_categorized_as_sales', 'get_card_deposits_to_check') THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', f.sig);
    END IF;
  END LOOP;
END $$;

SELECT cron.schedule('refresh-deposit-matches', '27 * * * *', 'SELECT public.refresh_due_deposit_matches()');
SELECT cron.schedule('post-card-deposits', '8-59/10 * * * *', 'SELECT public.post_due_card_deposits()');
