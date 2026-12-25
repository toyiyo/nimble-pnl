-- Package 8, part 1: loans, money that a lender paid to vendors, loan payments
-- and equipment purchases.
-- Design: docs/accounting/packages/08-loan-assets.md.
--
-- Lock order of this package: loan, assets (by id), schedules (by id), bank
-- line. The kernel then locks the period, the reference and the accounts.

-- ---------------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------------

CREATE TABLE public.loans (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id        uuid NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  lender               text NOT NULL CHECK (btrim(lender) <> ''),
  liability_account_id uuid NOT NULL,
  interest_account_id  uuid NOT NULL,
  fee_account_id       uuid,
  escrow_account_id    uuid,
  start_date           date NOT NULL,
  annual_rate_pct      numeric(7,4) NOT NULL CHECK (annual_rate_pct >= 0 AND annual_rate_pct < 100),
  interest_method      text NOT NULL DEFAULT 'monthly'
    CHECK (interest_method IN ('monthly', '30/360', 'actual/360', 'actual/365')),
  payment_amount       numeric(15,2) CHECK (payment_amount > 0),
  bank_text            text,
  opening_principal    numeric(15,2) NOT NULL DEFAULT 0 CHECK (opening_principal >= 0),
  opening_date         date,
  status               text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paid_off')),
  notes                text,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  CHECK (opening_principal = 0 OR opening_date IS NOT NULL),
  FOREIGN KEY (liability_account_id, restaurant_id) REFERENCES public.chart_of_accounts (id, restaurant_id),
  FOREIGN KEY (interest_account_id, restaurant_id)  REFERENCES public.chart_of_accounts (id, restaurant_id),
  FOREIGN KEY (fee_account_id, restaurant_id)       REFERENCES public.chart_of_accounts (id, restaurant_id),
  FOREIGN KEY (escrow_account_id, restaurant_id)    REFERENCES public.chart_of_accounts (id, restaurant_id)
);
COMMENT ON COLUMN public.loans.bank_text IS 'Text that the bank line of a payment contains. Empty: use the lender name.';
COMMENT ON COLUMN public.loans.opening_principal IS
  'Balance on opening_date, when the user starts the record. The opening balance entry is a different record.';

-- A record counts while its source has an active entry with its amounts (see
-- the views in section 2). A reversal from any screen thus corrects the balance
-- of the loan. journal_entry_id is the first entry, not always the active one.
CREATE TABLE public.loan_disbursements (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  loan_id             uuid NOT NULL REFERENCES public.loans(id) ON DELETE CASCADE,
  restaurant_id       uuid NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  disbursement_date   date NOT NULL,
  principal_amount    numeric(15,2) NOT NULL CHECK (principal_amount > 0),
  lines               jsonb NOT NULL,
  description         text,
  bank_transaction_id uuid UNIQUE REFERENCES public.bank_transactions(id) ON DELETE SET NULL,
  journal_entry_id    uuid REFERENCES public.journal_entries(id) ON DELETE SET NULL,
  created_at          timestamptz NOT NULL DEFAULT now()
);
COMMENT ON COLUMN public.loan_disbursements.bank_transaction_id IS
  'Set when the lender paid money into the bank. NULL when the lender paid the vendors.';

CREATE TABLE public.loan_payments (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  loan_id             uuid NOT NULL REFERENCES public.loans(id) ON DELETE CASCADE,
  restaurant_id       uuid NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  bank_transaction_id uuid UNIQUE REFERENCES public.bank_transactions(id) ON DELETE SET NULL,
  payment_date        date NOT NULL,
  amount              numeric(15,2) NOT NULL CHECK (amount > 0),
  interest            numeric(15,2) NOT NULL CHECK (interest >= 0),
  principal           numeric(15,2) NOT NULL CHECK (principal >= 0),
  fees                numeric(15,2) NOT NULL DEFAULT 0 CHECK (fees >= 0),
  escrow              numeric(15,2) NOT NULL DEFAULT 0 CHECK (escrow >= 0),
  suggested_interest  numeric(15,2),
  -- The accounts of the parts: [{"account_id": uuid, "amount": n}].
  parts               jsonb NOT NULL DEFAULT '[]',
  -- monthly method: the months that the interest pays, and their last day.
  interest_months     integer,
  interest_through    date,
  split_source        text NOT NULL CHECK (split_source IN ('statement', 'schedule')),
  statement_balance   numeric(15,2),
  journal_entry_id    uuid REFERENCES public.journal_entries(id) ON DELETE SET NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  CHECK (amount = interest + principal + fees + escrow)
);

-- The link from an asset to the bank line or the draw that paid for it.
CREATE TABLE public.asset_purchases (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id       uuid NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  asset_id            uuid NOT NULL REFERENCES public.assets(id) ON DELETE CASCADE,
  account_id          uuid NOT NULL REFERENCES public.chart_of_accounts(id) ON DELETE CASCADE,
  amount              numeric(15,2) NOT NULL CHECK (amount > 0),
  bank_transaction_id uuid REFERENCES public.bank_transactions(id) ON DELETE CASCADE,
  disbursement_id     uuid REFERENCES public.loan_disbursements(id) ON DELETE CASCADE,
  journal_entry_id    uuid REFERENCES public.journal_entries(id) ON DELETE SET NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  CHECK (num_nonnulls(bank_transaction_id, disbursement_id) = 1)
);

CREATE INDEX idx_loans_restaurant ON public.loans (restaurant_id);
CREATE INDEX idx_loans_liability_account ON public.loans (liability_account_id);
CREATE INDEX idx_loan_disbursements_loan ON public.loan_disbursements (loan_id, disbursement_date);
CREATE INDEX idx_loan_disbursements_restaurant ON public.loan_disbursements (restaurant_id);
CREATE INDEX idx_loan_disbursements_entry ON public.loan_disbursements (journal_entry_id);
CREATE INDEX idx_loan_payments_loan ON public.loan_payments (loan_id, payment_date);
CREATE INDEX idx_loan_payments_restaurant ON public.loan_payments (restaurant_id);
CREATE INDEX idx_loan_payments_entry ON public.loan_payments (journal_entry_id);
CREATE INDEX idx_asset_purchases_asset ON public.asset_purchases (asset_id);
CREATE INDEX idx_asset_purchases_restaurant ON public.asset_purchases (restaurant_id);
CREATE INDEX idx_asset_purchases_bank ON public.asset_purchases (bank_transaction_id);
CREATE INDEX idx_asset_purchases_disbursement ON public.asset_purchases (disbursement_id);
CREATE INDEX idx_asset_purchases_entry ON public.asset_purchases (journal_entry_id);

ALTER TABLE public.loans              ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.loan_disbursements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.loan_payments      ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.asset_purchases    ENABLE ROW LEVEL SECURITY;

-- No write policy: only the functions below write these tables.
CREATE POLICY "Members view loans" ON public.loans FOR SELECT TO authenticated
  USING (public.user_has_capability(restaurant_id, 'view:transactions'));
CREATE POLICY "Members view loan disbursements" ON public.loan_disbursements FOR SELECT TO authenticated
  USING (public.user_has_capability(restaurant_id, 'view:transactions'));
CREATE POLICY "Members view loan payments" ON public.loan_payments FOR SELECT TO authenticated
  USING (public.user_has_capability(restaurant_id, 'view:transactions'));
CREATE POLICY "Members view asset purchases" ON public.asset_purchases FOR SELECT TO authenticated
  USING (public.user_has_capability(restaurant_id, 'view:assets'));
REVOKE ALL ON public.loans, public.loan_disbursements, public.loan_payments, public.asset_purchases FROM anon;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE
  ON public.loans, public.loan_disbursements, public.loan_payments, public.asset_purchases FROM authenticated;

-- ---------------------------------------------------------------------------
-- 2. Helpers. Clients cannot call them.
-- ---------------------------------------------------------------------------

-- An asset account that lowers a different asset account. Some restaurants made
-- such an account with a different subtype, so the credit balance counts too.
CREATE FUNCTION public.is_accumulated_account(p_account chart_of_accounts)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path TO 'public', 'pg_temp' AS $$
  SELECT p_account.account_type = 'asset' AND (
    p_account.account_subtype IS NOT DISTINCT FROM 'accumulated_depreciation' OR p_account.normal_balance = 'credit');
$$;

-- Check that an account is active, is in the restaurant and has a permitted
-- type. An accumulated depreciation account is never correct here.
CREATE FUNCTION public.ledger_check_account(
  p_restaurant_id uuid, p_account_id uuid, p_types text[], p_job text)
RETURNS void LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  IF p_account_id IS NULL THEN
    RAISE EXCEPTION 'Select an account for %', p_job USING ERRCODE = 'LG007';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM chart_of_accounts c
    WHERE c.id = p_account_id AND c.restaurant_id = p_restaurant_id AND c.is_active
      AND c.account_type::text = ANY (p_types) AND NOT is_accumulated_account(c)
  ) THEN
    RAISE EXCEPTION 'The account for % is not correct. Use an active account of the type: %',
      p_job, array_to_string(p_types, ', ') USING ERRCODE = 'LG004';
  END IF;
END $$;

-- Lock a bank line before a loan or a purchase uses it. A reconciled line keeps
-- its entry. The user must undo a transfer first.
CREATE FUNCTION public.ledger_lock_editable_bank_line(p_transaction_id uuid, p_restaurant_id uuid)
RETURNS bank_transactions LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_line bank_transactions%ROWTYPE;
BEGIN
  SELECT * INTO v_line FROM bank_transactions
  WHERE id = p_transaction_id AND restaurant_id = p_restaurant_id FOR UPDATE;
  IF v_line.id IS NULL THEN RAISE EXCEPTION 'Transaction not found'; END IF;
  IF v_line.is_reconciled THEN
    RAISE EXCEPTION 'This bank line is reconciled. Undo the reconciliation first' USING ERRCODE = 'LG006';
  END IF;
  IF v_line.is_transfer THEN
    RAISE EXCEPTION 'This bank line is a transfer. Undo the transfer first' USING ERRCODE = 'LG042';
  END IF;
  RETURN v_line;
END $$;

-- Record the categories of a bank line after its entry posts. One part is a
-- category. More than one part is a split.
CREATE FUNCTION public.ledger_set_bank_line_parts(p_transaction_id uuid, p_parts jsonb)
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_count integer := jsonb_array_length(p_parts);
BEGIN
  DELETE FROM bank_transaction_splits WHERE transaction_id = p_transaction_id;
  IF v_count > 1 THEN
    INSERT INTO bank_transaction_splits (transaction_id, category_id, amount, description)
    SELECT p_transaction_id, x.account_id, x.amount, x.description
    FROM jsonb_to_recordset(p_parts) AS x(account_id uuid, amount numeric, description text);
  END IF;
  UPDATE bank_transactions
  SET is_categorized = v_count > 0,
      is_split = v_count > 1,
      category_id = CASE WHEN v_count = 1 THEN (p_parts -> 0 ->> 'account_id')::uuid END,
      -- A person opened the line again, so no rule can take it.
      automation_hold = automation_hold OR v_count = 0,
      updated_at = now()
  WHERE id = p_transaction_id;
END $$;

-- The net debit of an account in the active entry of a bank line. NULL: no
-- active entry. A brand change, a repair, an upload move and the undo of an
-- exclude post the bank line again, so the id of the entry can change.
CREATE VIEW public.bank_line_active_lines WITH (security_invoker = true) AS
  SELECT e.reference_id AS bank_transaction_id, e.restaurant_id, e.id AS journal_entry_id, e.entry_date,
         l.account_id, sum(l.debit_amount - l.credit_amount) AS net_debit
  FROM public.journal_entries e
  JOIN public.journal_entry_lines l ON l.journal_entry_id = e.id
  WHERE e.reference_type = 'bank_transaction' AND e.reversed_by_entry_id IS NULL AND e.reverses_entry_id IS NULL
  -- Each filter column is in the list, so a filter reaches the index.
  GROUP BY e.id, e.reference_id, e.restaurant_id, e.entry_date, l.account_id;

-- A payment counts while the entry debits the loan for its principal. A payment
-- with no principal counts while the entry has all its parts. A different
-- category from a person thus ends the payment.
CREATE VIEW public.active_loan_payments WITH (security_invoker = true) AS
  SELECT p.*, e.id AS active_entry_id, e.entry_date, e.description AS entry_description
  FROM public.loan_payments p
  JOIN public.loans l ON l.id = p.loan_id
  JOIN public.journal_entries e
    ON e.restaurant_id = p.restaurant_id AND e.reference_type = 'bank_transaction' AND e.reference_id = p.bank_transaction_id
   AND e.reversed_by_entry_id IS NULL AND e.reverses_entry_id IS NULL
  WHERE CASE WHEN p.principal > 0 THEN p.principal = (
      SELECT x.net_debit FROM public.bank_line_active_lines x
      WHERE x.journal_entry_id = e.id AND x.account_id = l.liability_account_id)
    ELSE p.parts <> '[]' AND NOT EXISTS (
      SELECT 1 FROM (
        SELECT q.account_id, sum(q.amount) AS amount
        FROM jsonb_to_recordset(p.parts) AS q(account_id uuid, amount numeric) GROUP BY q.account_id) w
      LEFT JOIN public.bank_line_active_lines x ON x.journal_entry_id = e.id AND x.account_id = w.account_id
      WHERE x.net_debit IS DISTINCT FROM w.amount) END;

-- A draw to vendors has its own entry. A draw into the bank uses the bank line.
CREATE VIEW public.active_loan_disbursements WITH (security_invoker = true) AS
  SELECT d.*, e.id AS active_entry_id, e.entry_date
  FROM public.loan_disbursements d
  JOIN public.loans l ON l.id = d.loan_id
  JOIN public.journal_entries e
    ON e.restaurant_id = d.restaurant_id AND e.reversed_by_entry_id IS NULL AND e.reverses_entry_id IS NULL
   AND e.reference_type = CASE WHEN d.bank_transaction_id IS NULL THEN 'loan_disbursement' ELSE 'bank_transaction' END
   AND e.reference_id = COALESCE(d.bank_transaction_id, d.id)
  WHERE d.principal_amount = (
    SELECT sum(x.credit_amount - x.debit_amount) FROM public.journal_entry_lines x
    WHERE x.journal_entry_id = e.id AND x.account_id = l.liability_account_id);

-- One bank line can pay for more than one asset on one account.
CREATE VIEW public.active_asset_purchases WITH (security_invoker = true) AS
  SELECT p.* FROM public.asset_purchases p
  WHERE EXISTS (SELECT 1 FROM public.active_loan_disbursements d WHERE d.id = p.disbursement_id)
     OR (SELECT x.net_debit FROM public.bank_line_active_lines x
         WHERE x.bank_transaction_id = p.bank_transaction_id AND x.restaurant_id = p.restaurant_id AND x.account_id = p.account_id)
      = (SELECT sum(o.amount) FROM public.asset_purchases o
         WHERE o.bank_transaction_id = p.bank_transaction_id AND o.account_id = p.account_id);

-- Each change of the principal, on the date of its entry.
CREATE VIEW public.loan_principal_changes WITH (security_invoker = true) AS
  SELECT l.id AS loan_id, 'opening' AS kind, l.opening_date AS change_date, l.opening_principal AS amount,
         NULL::uuid AS bank_transaction_id
  FROM public.loans l WHERE l.opening_principal > 0
  UNION ALL
  SELECT d.loan_id, 'draw', d.entry_date, d.principal_amount, d.bank_transaction_id FROM public.active_loan_disbursements d
  UNION ALL
  SELECT p.loan_id, 'payment', p.entry_date, -p.principal, p.bank_transaction_id FROM public.active_loan_payments p;

-- The same, plus each undone draw from its date to the date of the reversal.
-- The balance on a past date thus agrees with the ledger of that date.
CREATE VIEW public.loan_principal_history WITH (security_invoker = true) AS
  SELECT c.loan_id, c.kind, c.change_date, c.amount FROM public.loan_principal_changes c
  UNION ALL
  SELECT d.loan_id, 'draw', v.change_date, v.sign * x.amount
  FROM public.loan_disbursements d
  JOIN public.loans l ON l.id = d.loan_id
  JOIN public.journal_entries e ON e.restaurant_id = d.restaurant_id AND e.reference_type = 'loan_disbursement'
    AND e.reference_id = d.id AND e.reversed_by_entry_id IS NOT NULL
  JOIN public.journal_entries back ON back.id = e.reversed_by_entry_id AND back.entry_date <> e.entry_date
  CROSS JOIN LATERAL (
    SELECT sum(j.credit_amount - j.debit_amount) AS amount FROM public.journal_entry_lines j
    WHERE j.journal_entry_id = e.id AND j.account_id = l.liability_account_id) x
  CROSS JOIN LATERAL (VALUES (e.entry_date, 1), (back.entry_date, -1)) AS v(change_date, sign);
REVOKE ALL ON public.bank_line_active_lines, public.active_loan_payments, public.active_loan_disbursements,
  public.active_asset_purchases, public.loan_principal_changes, public.loan_principal_history
  FROM PUBLIC, anon, authenticated;

-- The part of a year between two dates.
CREATE FUNCTION public.loan_year_fraction(p_method text, p_from date, p_to date)
RETURNS numeric LANGUAGE sql IMMUTABLE SET search_path TO 'public', 'pg_temp' AS $$
  SELECT CASE p_method
    WHEN 'actual/365' THEN (p_to - p_from) / 365.0
    WHEN 'actual/360' THEN (p_to - p_from) / 360.0
    WHEN '30/360' THEN (
        (extract(year FROM p_to) - extract(year FROM p_from)) * 360
      + (extract(month FROM p_to) - extract(month FROM p_from)) * 30
      + (least(extract(day FROM p_to), 30) - least(extract(day FROM p_from), 30))) / 360.0
  END;
$$;

-- ---------------------------------------------------------------------------
-- 3. The loan record
-- ---------------------------------------------------------------------------

CREATE FUNCTION public.save_loan(p_restaurant_id uuid, p_loan jsonb)
RETURNS uuid LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_new loans%ROWTYPE;
  v_old loans%ROWTYPE;
BEGIN
  PERFORM ledger_assert_access(p_restaurant_id, 'edit:transactions');
  v_new := jsonb_populate_record(NULL::loans, p_loan);
  v_new.id := COALESCE(v_new.id, gen_random_uuid());
  v_new.interest_account_id := COALESCE(v_new.interest_account_id,
    get_ledger_account(p_restaurant_id, 'loan_interest'));

  PERFORM ledger_check_account(p_restaurant_id, v_new.liability_account_id, ARRAY['liability'], 'the loan balance');
  PERFORM ledger_check_account(p_restaurant_id, v_new.interest_account_id, ARRAY['expense'], 'the interest');
  IF v_new.fee_account_id IS NOT NULL THEN
    PERFORM ledger_check_account(p_restaurant_id, v_new.fee_account_id, ARRAY['expense'], 'the fees');
  END IF;
  IF v_new.escrow_account_id IS NOT NULL THEN
    PERFORM ledger_check_account(p_restaurant_id, v_new.escrow_account_id, ARRAY['asset'], 'the escrow');
  END IF;

  SELECT * INTO v_old FROM loans WHERE id = v_new.id FOR UPDATE;
  IF v_old.id IS NOT NULL THEN
    IF v_old.restaurant_id <> p_restaurant_id THEN
      RAISE EXCEPTION 'Loan not found';
    END IF;
    -- The old entries stay on the old account, so the two balances would differ.
    IF v_old.liability_account_id <> v_new.liability_account_id AND EXISTS (
      SELECT 1 FROM loan_principal_changes WHERE loan_id = v_old.id
    ) THEN
      RAISE EXCEPTION 'This loan has entries. You cannot change its balance account' USING ERRCODE = 'LG006';
    END IF;
  END IF;

  INSERT INTO loans AS l (
    id, restaurant_id, lender, liability_account_id, interest_account_id, fee_account_id, escrow_account_id,
    start_date, annual_rate_pct, interest_method, payment_amount, bank_text,
    opening_principal, opening_date, status, notes)
  VALUES (
    v_new.id, p_restaurant_id, btrim(v_new.lender), v_new.liability_account_id, v_new.interest_account_id,
    v_new.fee_account_id, v_new.escrow_account_id, v_new.start_date, v_new.annual_rate_pct,
    COALESCE(v_new.interest_method, 'monthly'), v_new.payment_amount, NULLIF(btrim(v_new.bank_text), ''),
    COALESCE(v_new.opening_principal, 0), v_new.opening_date, COALESCE(v_new.status, 'active'), v_new.notes)
  ON CONFLICT (id) DO UPDATE SET
    lender = EXCLUDED.lender, liability_account_id = EXCLUDED.liability_account_id,
    interest_account_id = EXCLUDED.interest_account_id, fee_account_id = EXCLUDED.fee_account_id,
    escrow_account_id = EXCLUDED.escrow_account_id, start_date = EXCLUDED.start_date,
    annual_rate_pct = EXCLUDED.annual_rate_pct, interest_method = EXCLUDED.interest_method,
    payment_amount = EXCLUDED.payment_amount, bank_text = EXCLUDED.bank_text,
    opening_principal = EXCLUDED.opening_principal, opening_date = EXCLUDED.opening_date,
    status = EXCLUDED.status, notes = EXCLUDED.notes, updated_at = now()
  WHERE l.restaurant_id = p_restaurant_id;

  PERFORM log_ledger_event(p_restaurant_id, 'saved', 'loan', v_new.id,
    CASE WHEN v_old.id IS NOT NULL THEN to_jsonb(v_old) END, p_loan);
  RETURN v_new.id;
END $$;

-- ---------------------------------------------------------------------------
-- 4. Draws
-- ---------------------------------------------------------------------------

-- p_lines: [{"account_id": uuid, "amount": n, "description": text, "asset_id": uuid}]
-- A line with an asset uses the account of the asset.
-- No bank line: the lender paid the vendors. The lines are the full draw.
-- With a bank line: the draw is the deposit plus the lines (for example, a
-- fee that the lender kept).
-- The caller makes p_disbursement_id. A retry with the same id is safe.
CREATE FUNCTION public.record_loan_disbursement(
  p_loan_id uuid, p_disbursement_id uuid, p_date date, p_lines jsonb,
  p_description text DEFAULT NULL, p_bank_transaction_id uuid DEFAULT NULL)
RETURNS uuid LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_loan      loans%ROWTYPE;
  v_old       loan_disbursements%ROWTYPE;
  v_bank      bank_transactions%ROWTYPE;
  v_restaurant uuid;
  v_input     jsonb := COALESCE(p_lines, '[]'::jsonb);
  v_line      record;
  v_debits    jsonb := '[]'::jsonb;
  v_parts     jsonb;
  v_total     numeric := 0;
  v_principal numeric;
  v_date      date := p_date;
  v_text      text;
  v_entry     uuid;
BEGIN
  SELECT restaurant_id INTO v_restaurant FROM loans WHERE id = p_loan_id;
  IF v_restaurant IS NULL THEN RAISE EXCEPTION 'Loan not found'; END IF;
  PERFORM ledger_assert_access(v_restaurant, 'edit:transactions');
  IF p_disbursement_id IS NULL THEN RAISE EXCEPTION 'The disbursement id is missing'; END IF;
  IF jsonb_typeof(v_input) <> 'array' THEN
    RAISE EXCEPTION 'The lines must be a JSON array' USING ERRCODE = 'LG001';
  END IF;

  SELECT * INTO v_loan FROM loans WHERE id = p_loan_id FOR UPDATE;
  SELECT * INTO v_old FROM loan_disbursements WHERE id = p_disbursement_id;
  IF v_old.id IS NOT NULL AND (v_old.loan_id <> p_loan_id
     OR v_old.bank_transaction_id IS DISTINCT FROM p_bank_transaction_id) THEN
    RAISE EXCEPTION 'This draw has a different loan or bank line. Undo it first' USING ERRCODE = 'LG006';
  END IF;

  IF EXISTS (SELECT 1 FROM jsonb_to_recordset(v_input) AS x(asset_id uuid) WHERE x.asset_id IS NOT NULL) THEN
    PERFORM ledger_assert_access(v_restaurant, 'edit:assets');
    PERFORM 1 FROM assets a
    WHERE a.restaurant_id = v_restaurant
      AND a.id IN (SELECT x.asset_id FROM jsonb_to_recordset(v_input) AS x(asset_id uuid))
    ORDER BY a.id FOR SHARE;
  END IF;

  FOR v_line IN
    SELECT x.amount, NULLIF(btrim(x.description), '') AS description, x.asset_id, a.id AS found_asset, a.name,
           CASE WHEN x.asset_id IS NULL THEN x.account_id ELSE a.asset_account_id END AS account_id
    FROM jsonb_to_recordset(v_input) AS x(account_id uuid, amount numeric, description text, asset_id uuid)
    LEFT JOIN assets a ON a.id = x.asset_id AND a.restaurant_id = v_restaurant
  LOOP
    IF v_line.asset_id IS NOT NULL AND v_line.found_asset IS NULL THEN
      RAISE EXCEPTION 'Asset not found';
    END IF;
    PERFORM ledger_check_account(v_restaurant, v_line.account_id, ARRAY['asset', 'expense', 'cogs'],
      COALESCE(v_line.name, 'each line'));
    v_total := v_total + COALESCE(v_line.amount, 0);
    v_debits := v_debits || jsonb_build_object('account_id', v_line.account_id, 'debit', v_line.amount, 'credit', 0,
      'description', COALESCE(v_line.description, v_line.name),
      'segment_id', resolve_segment(v_restaurant, v_line.account_id, p_bank_transaction_id));
  END LOOP;

  v_text := COALESCE(NULLIF(btrim(p_description), ''), 'Loan draw: ' || v_loan.lender);
  IF p_bank_transaction_id IS NULL THEN
    v_principal := v_total;
    v_entry := (replace_journal_entry(v_restaurant, v_date, v_text,
      v_debits || jsonb_build_object('account_id', v_loan.liability_account_id, 'debit', 0,
        'credit', v_principal, 'description', v_loan.lender),
      'loan_disbursement', p_disbursement_id) ->> 'journal_entry_id')::uuid;
  ELSE
    v_bank := ledger_lock_editable_bank_line(p_bank_transaction_id, v_restaurant);
    IF v_bank.amount <= 0 THEN
      RAISE EXCEPTION 'A draw must be a deposit' USING ERRCODE = 'LG001';
    END IF;
    IF EXISTS (
      SELECT 1 FROM active_loan_disbursements d
      WHERE d.bank_transaction_id = p_bank_transaction_id AND d.id <> p_disbursement_id
    ) THEN
      RAISE EXCEPTION 'This deposit is already a draw. Undo that draw first' USING ERRCODE = 'LG006';
    END IF;
    -- An undone draw releases its deposit, so the user can record it again.
    UPDATE loan_disbursements SET bank_transaction_id = NULL
    WHERE bank_transaction_id = p_bank_transaction_id AND id <> p_disbursement_id;
    v_principal := v_bank.amount + v_total;
    v_entry := (post_bank_transaction_entry(p_bank_transaction_id,
      v_debits || jsonb_build_object('account_id', v_loan.liability_account_id, 'debit', 0,
        'credit', v_principal, 'description', v_loan.lender), v_text) ->> 'journal_entry_id')::uuid;
    SELECT entry_date INTO v_date FROM journal_entries WHERE id = v_entry;
    SELECT COALESCE(jsonb_agg(jsonb_build_object('account_id', x.account_id, 'amount', -x.debit, 'description', x.description)), '[]')
      INTO v_parts
    FROM jsonb_to_recordset(v_debits) AS x(account_id uuid, debit numeric, description text);
    PERFORM ledger_set_bank_line_parts(p_bank_transaction_id,
      jsonb_build_array(jsonb_build_object('account_id', v_loan.liability_account_id, 'amount', v_principal,
        'description', v_loan.lender)) || v_parts);
  END IF;

  INSERT INTO loan_disbursements AS d
    (id, loan_id, restaurant_id, disbursement_date, principal_amount, lines, description, bank_transaction_id, journal_entry_id)
  VALUES (p_disbursement_id, p_loan_id, v_restaurant, v_date, v_principal, v_input, v_text, p_bank_transaction_id, v_entry)
  ON CONFLICT (id) DO UPDATE SET
    disbursement_date = EXCLUDED.disbursement_date, principal_amount = EXCLUDED.principal_amount,
    lines = EXCLUDED.lines, description = EXCLUDED.description, journal_entry_id = EXCLUDED.journal_entry_id;

  DELETE FROM asset_purchases WHERE disbursement_id = p_disbursement_id;
  INSERT INTO asset_purchases (restaurant_id, asset_id, account_id, amount, disbursement_id, journal_entry_id)
  SELECT v_restaurant, a.id, a.asset_account_id, x.amount, p_disbursement_id, v_entry
  FROM jsonb_to_recordset(v_input) AS x(asset_id uuid, amount numeric) JOIN assets a ON a.id = x.asset_id;
  RETURN p_disbursement_id;
END $$;

-- p_reversal_date: only when the month of the draw is closed. A bank line keeps
-- its own date, so the user must open its month.
CREATE FUNCTION public.void_loan_disbursement(
  p_disbursement_id uuid, p_reason text, p_reversal_date date DEFAULT NULL)
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_row   loan_disbursements%ROWTYPE;
  v_entry uuid;
BEGIN
  SELECT * INTO v_row FROM loan_disbursements WHERE id = p_disbursement_id;
  IF v_row.id IS NULL THEN RAISE EXCEPTION 'Draw not found'; END IF;
  PERFORM ledger_assert_access(v_row.restaurant_id, 'edit:transactions');
  IF v_row.bank_transaction_id IS NOT NULL AND p_reversal_date IS NOT NULL THEN
    RAISE EXCEPTION 'A bank line keeps its date. Open its month first' USING ERRCODE = 'LG001';
  END IF;
  PERFORM 1 FROM loans WHERE id = v_row.loan_id FOR UPDATE;
  PERFORM 1 FROM bank_transactions WHERE id = v_row.bank_transaction_id FOR UPDATE;
  -- After a new category from a person, the draw is not active, and the bank
  -- line must keep that category.
  SELECT active_entry_id INTO v_entry FROM active_loan_disbursements WHERE id = p_disbursement_id;
  IF v_entry IS NULL THEN RETURN; END IF;
  IF v_row.bank_transaction_id IS NULL THEN
    PERFORM reverse_journal_entry(v_entry, p_reason, p_reversal_date);
  ELSE
    PERFORM ledger_lock_editable_bank_line(v_row.bank_transaction_id, v_row.restaurant_id);
    PERFORM reverse_bank_transaction_entries(v_row.bank_transaction_id, p_reason);
    PERFORM ledger_set_bank_line_parts(v_row.bank_transaction_id, '[]');
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 5. Payments
-- ---------------------------------------------------------------------------

-- This function only suggests a split. The amounts from the statement are correct.
-- unassigned is the part that is more than the interest plus the balance.
-- interest_from is the day after which the interest counts. For the monthly
-- method, interest_months is the number of full months since that day. A payment
-- can come 7 days early. A missed month thus gives two months, and an extra
-- payment gives none.
CREATE FUNCTION public.suggest_loan_payment_split(p_loan_id uuid, p_transaction_id uuid)
RETURNS TABLE (payment_date date, payment_amount numeric, balance_before numeric,
               interest numeric, principal numeric, unassigned numeric,
               interest_from date, interest_months integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_loan      loans%ROWTYPE;
  v_date      date;
  v_amount    numeric;
  v_paid      date;
  v_from      date;
  v_months    integer;
  v_balance   numeric;
  v_interest  numeric;
  v_principal numeric;
BEGIN
  SELECT * INTO v_loan FROM loans WHERE id = p_loan_id;
  IF v_loan.id IS NULL THEN RAISE EXCEPTION 'Loan not found'; END IF;
  PERFORM ledger_assert_access(v_loan.restaurant_id, 'view:transactions');
  SELECT bank_txn_entry_day(bt.transaction_date, r.timezone), -bt.amount INTO v_date, v_amount
  FROM bank_transactions bt JOIN restaurants r ON r.id = bt.restaurant_id
  WHERE bt.id = p_transaction_id AND bt.restaurant_id = v_loan.restaurant_id;
  IF v_date IS NULL THEN RAISE EXCEPTION 'Transaction not found'; END IF;

  -- The earlier payments paid the interest up to this day.
  SELECT CASE WHEN v_loan.interest_method = 'monthly' THEN max(p.interest_through) ELSE max(p.payment_date) END INTO v_paid
  FROM active_loan_payments p
  WHERE p.loan_id = p_loan_id AND p.payment_date <= v_date
    AND p.bank_transaction_id IS DISTINCT FROM p_transaction_id;
  SELECT COALESCE(v_paid, min(c.change_date)) INTO v_from
  FROM loan_principal_changes c WHERE c.loan_id = p_loan_id AND c.change_date <= v_date;

  IF v_loan.interest_method = 'monthly' AND v_from IS NOT NULL THEN
    v_months := (extract(year FROM age(v_date + 7, v_from)) * 12 + extract(month FROM age(v_date + 7, v_from)))::integer;
    -- The first payment has interest, also when the first month is short.
    v_months := GREATEST(v_months, CASE WHEN v_paid IS NULL THEN 1 ELSE 0 END);
  END IF;

  -- For the day methods, each change of the principal counts from its own date.
  SELECT COALESCE(sum(c.amount), 0),
         COALESCE(sum(c.amount * CASE WHEN v_loan.interest_method = 'monthly' THEN v_months / 12.0
           ELSE loan_year_fraction(v_loan.interest_method, GREATEST(c.change_date, v_paid), v_date) END), 0)
           * v_loan.annual_rate_pct / 100
    INTO v_balance, v_interest
  FROM loan_principal_changes c
  WHERE c.loan_id = p_loan_id AND c.change_date <= v_date
    AND c.bank_transaction_id IS DISTINCT FROM p_transaction_id;

  v_amount    := GREATEST(v_amount, 0);
  v_interest  := LEAST(GREATEST(round(v_interest, 2), 0), v_amount);
  v_principal := LEAST(v_amount - v_interest, GREATEST(v_balance, 0));
  RETURN QUERY SELECT v_date, v_amount, v_balance, v_interest, v_principal, v_amount - v_interest - v_principal,
                      v_from, v_months;
END $$;

-- Bank lines that look like a payment of an active loan.
CREATE FUNCTION public.get_loan_payment_candidates(p_restaurant_id uuid)
RETURNS TABLE (loan_id uuid, lender text, transaction_id uuid, payment_date date, description text,
               payment_amount numeric, balance_before numeric, interest numeric, principal numeric,
               unassigned numeric, interest_from date, interest_months integer,
               has_fee_account boolean, has_escrow_account boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
#variable_conflict use_column
BEGIN
  PERFORM ledger_assert_access(p_restaurant_id, 'view:transactions');
  RETURN QUERY
  SELECT m.loan_id, m.lender, m.transaction_id, s.payment_date, m.description, s.payment_amount,
         s.balance_before, s.interest, s.principal, s.unassigned,
         s.interest_from, s.interest_months, m.has_fee, m.has_escrow
  FROM (
    SELECT l.id AS loan_id, l.lender, bt.id AS transaction_id, bt.description,
           l.fee_account_id IS NOT NULL AS has_fee, l.escrow_account_id IS NOT NULL AS has_escrow
    FROM loans l
    JOIN bank_transactions bt ON bt.restaurant_id = l.restaurant_id
    WHERE l.restaurant_id = p_restaurant_id AND l.status = 'active'
      AND bt.amount < 0 AND bt.status IN ('posted', 'reconciled')
      AND NOT bt.is_transfer AND NOT bt.is_split AND NOT bt.is_reconciled AND bt.excluded_reason IS NULL
      AND bt.transaction_date >= GREATEST(l.start_date, l.opening_date)
      -- A line with the full amount on the loan or the interest still needs a split.
      AND (NOT bt.is_categorized OR bt.category_id IN (l.liability_account_id, l.interest_account_id))
      AND (-bt.amount = l.payment_amount
        OR position(lower(COALESCE(l.bank_text, l.lender))
                    IN lower(concat_ws(' ', bt.description, bt.merchant_name, bt.normalized_payee))) > 0)
      AND NOT EXISTS (
        SELECT 1 FROM active_loan_payments p WHERE p.bank_transaction_id = bt.id)
    ORDER BY bt.transaction_date, bt.id
    LIMIT 100
  ) m
  CROSS JOIN LATERAL suggest_loan_payment_split(m.loan_id, m.transaction_id) s
  ORDER BY s.payment_date, m.transaction_id;
END $$;

CREATE FUNCTION public.record_loan_payment(
  p_loan_id uuid, p_transaction_id uuid, p_interest numeric, p_principal numeric,
  p_fees numeric DEFAULT 0, p_escrow numeric DEFAULT 0, p_statement_balance numeric DEFAULT NULL)
RETURNS uuid LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_loan       loans%ROWTYPE;
  v_restaurant uuid;
  v_amount     numeric;
  v_sug        record;
  v_parts      jsonb;
  v_entry      uuid;
  v_id         uuid;
  v_fees       numeric := COALESCE(p_fees, 0);
  v_escrow     numeric := COALESCE(p_escrow, 0);
  v_balance    numeric;
BEGIN
  SELECT restaurant_id INTO v_restaurant FROM loans WHERE id = p_loan_id;
  IF v_restaurant IS NULL THEN RAISE EXCEPTION 'Loan not found'; END IF;
  PERFORM ledger_assert_access(v_restaurant, 'edit:transactions');
  SELECT * INTO v_loan FROM loans WHERE id = p_loan_id FOR UPDATE;
  v_amount := -(ledger_lock_editable_bank_line(p_transaction_id, v_restaurant)).amount;
  IF v_amount <= 0 THEN
    RAISE EXCEPTION 'A loan payment must be money that leaves the bank' USING ERRCODE = 'LG001';
  END IF;
  IF p_interest IS NULL OR p_principal IS NULL OR LEAST(p_interest, p_principal, v_fees, v_escrow) < 0
     OR p_interest + p_principal + v_fees + v_escrow <> v_amount THEN
    RAISE EXCEPTION 'The interest, principal, fees and escrow must add up to the payment of %', v_amount
      USING ERRCODE = 'LG001';
  END IF;
  IF v_fees > 0 THEN
    PERFORM ledger_check_account(v_restaurant, v_loan.fee_account_id, ARRAY['expense'], 'the fees');
  END IF;
  IF v_escrow > 0 THEN
    PERFORM ledger_check_account(v_restaurant, v_loan.escrow_account_id, ARRAY['asset'], 'the escrow');
  END IF;

  SELECT * INTO v_sug FROM suggest_loan_payment_split(p_loan_id, p_transaction_id);
  -- A later payment can already use the balance, so check the current balance too.
  SELECT LEAST(v_sug.balance_before, COALESCE(sum(c.amount), 0)) INTO v_balance
  FROM loan_principal_changes c
  WHERE c.loan_id = p_loan_id AND c.bank_transaction_id IS DISTINCT FROM p_transaction_id;
  IF p_principal > v_balance THEN
    RAISE EXCEPTION 'The principal of % is more than the loan balance of %', p_principal, v_balance
      USING ERRCODE = 'LG001';
  END IF;

  SELECT jsonb_agg(jsonb_build_object('account_id', x.account_id, 'amount', x.amount, 'debit', x.amount,
                                      'credit', 0, 'description', x.label,
                                      'segment_id', resolve_segment(v_restaurant, x.account_id, p_transaction_id))
                   ORDER BY x.n)
    INTO v_parts
  FROM (VALUES (1, v_loan.liability_account_id, p_principal, 'Loan principal'),
               (2, v_loan.interest_account_id, p_interest, 'Loan interest'),
               (3, v_loan.fee_account_id, v_fees, 'Loan fees'),
               (4, v_loan.escrow_account_id, v_escrow, 'Escrow')) AS x(n, account_id, amount, label)
  WHERE x.amount > 0;

  v_entry := (post_bank_transaction_entry(p_transaction_id, v_parts,
    'Loan payment: ' || v_loan.lender) ->> 'journal_entry_id')::uuid;
  PERFORM ledger_set_bank_line_parts(p_transaction_id, v_parts);

  INSERT INTO loan_payments AS p (
    loan_id, restaurant_id, bank_transaction_id, payment_date, amount, interest, principal, fees, escrow,
    parts, interest_months, interest_through, suggested_interest, split_source, statement_balance, journal_entry_id)
  VALUES (
    p_loan_id, v_restaurant, p_transaction_id, v_sug.payment_date, v_amount, p_interest, p_principal, v_fees, v_escrow,
    (SELECT jsonb_agg(jsonb_build_object('account_id', x.account_id, 'amount', x.amount))
     FROM jsonb_to_recordset(v_parts) AS x(account_id uuid, amount numeric)),
    -- With no interest, the months stay open for the next payment.
    CASE WHEN p_interest > 0 THEN v_sug.interest_months ELSE v_sug.interest_months * 0 END,
    CASE WHEN p_interest = 0 OR v_sug.interest_months IS NULL THEN NULL
         WHEN v_sug.interest_from + make_interval(months => v_sug.interest_months) > v_sug.payment_date + 7 THEN v_sug.payment_date
         ELSE (v_sug.interest_from + make_interval(months => v_sug.interest_months))::date END,
    v_sug.interest,
    CASE WHEN p_statement_balance IS NULL AND p_interest = v_sug.interest AND p_principal = v_sug.principal
      THEN 'schedule' ELSE 'statement' END,
    p_statement_balance, v_entry)
  ON CONFLICT (bank_transaction_id) DO UPDATE SET
    loan_id = EXCLUDED.loan_id, payment_date = EXCLUDED.payment_date, amount = EXCLUDED.amount,
    interest = EXCLUDED.interest, principal = EXCLUDED.principal, fees = EXCLUDED.fees, escrow = EXCLUDED.escrow,
    parts = EXCLUDED.parts, interest_months = EXCLUDED.interest_months, interest_through = EXCLUDED.interest_through,
    suggested_interest = EXCLUDED.suggested_interest, split_source = EXCLUDED.split_source,
    statement_balance = EXCLUDED.statement_balance, journal_entry_id = EXCLUDED.journal_entry_id
  RETURNING p.id INTO v_id;
  RETURN v_id;
END $$;

CREATE FUNCTION public.void_loan_payment(p_payment_id uuid, p_reason text)
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_row loan_payments%ROWTYPE;
BEGIN
  SELECT * INTO v_row FROM loan_payments WHERE id = p_payment_id;
  IF v_row.id IS NULL THEN RAISE EXCEPTION 'Payment not found'; END IF;
  PERFORM ledger_assert_access(v_row.restaurant_id, 'edit:transactions');
  PERFORM 1 FROM loans WHERE id = v_row.loan_id FOR UPDATE;
  PERFORM 1 FROM bank_transactions WHERE id = v_row.bank_transaction_id FOR UPDATE;
  -- After a new category from a person, the payment is not active, and the bank
  -- line must keep that category.
  IF NOT EXISTS (SELECT 1 FROM active_loan_payments WHERE id = p_payment_id) THEN RETURN; END IF;
  PERFORM ledger_lock_editable_bank_line(v_row.bank_transaction_id, v_row.restaurant_id);
  PERFORM reverse_bank_transaction_entries(v_row.bank_transaction_id, p_reason);
  PERFORM ledger_set_bank_line_parts(v_row.bank_transaction_id, '[]');
END $$;

-- ---------------------------------------------------------------------------
-- 6. Loan lists
-- ---------------------------------------------------------------------------

-- p_as_of: the balances at the end of that day. Empty: all entries.
CREATE FUNCTION public.get_loans(p_restaurant_id uuid, p_as_of date DEFAULT NULL)
RETURNS TABLE (
  loan_id uuid, lender text, liability_account_id uuid, interest_account_id uuid, fee_account_id uuid,
  escrow_account_id uuid, start_date date, annual_rate_pct numeric, interest_method text, payment_amount numeric,
  bank_text text, opening_principal numeric, opening_date date, status text, notes text,
  principal_balance numeric, drawn numeric, principal_paid numeric, interest_paid numeric,
  last_payment_date date, statement_date date, statement_balance numeric, statement_difference numeric,
  ledger_balance numeric, loans_on_account integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
#variable_conflict use_column
DECLARE
  v_as_of date := COALESCE(p_as_of, 'infinity');
BEGIN
  PERFORM ledger_assert_access(p_restaurant_id, 'view:transactions');
  RETURN QUERY
  SELECT l.id, l.lender, l.liability_account_id, l.interest_account_id, l.fee_account_id, l.escrow_account_id,
         l.start_date, l.annual_rate_pct, l.interest_method, l.payment_amount, l.bank_text,
         l.opening_principal, l.opening_date, l.status, l.notes,
         COALESCE(c.balance, 0), COALESCE(c.drawn, 0), COALESCE(p.principal, 0), COALESCE(p.interest, 0),
         p.last_date, s.payment_date, s.statement_balance, s.statement_balance - s.balance_then,
         COALESCE(g.balance, 0), g.loans
  FROM loans l
  LEFT JOIN LATERAL (
    SELECT sum(x.amount) AS balance, sum(x.amount) FILTER (WHERE x.kind = 'draw') AS drawn
    FROM loan_principal_history x WHERE x.loan_id = l.id AND x.change_date <= v_as_of) c ON true
  LEFT JOIN LATERAL (
    SELECT sum(x.principal) AS principal, sum(x.interest) AS interest, max(x.payment_date) AS last_date
    FROM active_loan_payments x
    WHERE x.loan_id = l.id AND x.payment_date <= v_as_of) p ON true
  LEFT JOIN LATERAL (
    SELECT x.payment_date, x.statement_balance,
           (SELECT sum(y.amount) FROM loan_principal_changes y
            WHERE y.loan_id = l.id AND y.change_date <= x.payment_date) AS balance_then
    FROM active_loan_payments x
    WHERE x.loan_id = l.id AND x.statement_balance IS NOT NULL AND x.payment_date <= v_as_of
    ORDER BY x.payment_date DESC, x.created_at DESC LIMIT 1) s ON true
  LEFT JOIN LATERAL (
    SELECT (SELECT sum(jl.credit_amount - jl.debit_amount) FROM journal_entry_lines jl
            JOIN journal_entries je ON je.id = jl.journal_entry_id
            WHERE jl.account_id = l.liability_account_id AND je.entry_date <= v_as_of) AS balance,
           (SELECT count(*)::integer FROM loans o WHERE o.liability_account_id = l.liability_account_id) AS loans) g ON true
  WHERE l.restaurant_id = p_restaurant_id AND l.start_date <= v_as_of
  ORDER BY l.status, l.start_date, l.id;
END $$;

CREATE FUNCTION public.get_loan_activity(p_loan_id uuid)
RETURNS TABLE (activity_id uuid, kind text, activity_date date, description text, amount numeric,
               interest numeric, principal numeric, fees numeric, escrow numeric, split_source text,
               has_bank_line boolean, journal_entry_id uuid, balance numeric)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
#variable_conflict use_column
DECLARE
  v_restaurant uuid;
BEGIN
  SELECT restaurant_id INTO v_restaurant FROM loans WHERE id = p_loan_id;
  IF v_restaurant IS NULL THEN RAISE EXCEPTION 'Loan not found'; END IF;
  PERFORM ledger_assert_access(v_restaurant, 'view:transactions');
  RETURN QUERY
  WITH a AS (
    SELECT l.id, 'opening' AS kind, l.opening_date AS d, 'Opening balance' AS txt, l.opening_principal AS amt,
           0::numeric AS i, l.opening_principal AS change, 0::numeric AS f, 0::numeric AS esc, NULL::text AS src,
           false AS bank, NULL::uuid AS je, 0 AS ord
    FROM loans l WHERE l.id = p_loan_id AND l.opening_principal > 0
    UNION ALL
    SELECT x.id, 'draw', x.entry_date, x.description, x.principal_amount, 0, x.principal_amount, 0, 0, NULL,
           x.bank_transaction_id IS NOT NULL, x.active_entry_id, 1
    FROM active_loan_disbursements x
    WHERE x.loan_id = p_loan_id
    UNION ALL
    SELECT x.id, 'payment', x.entry_date, x.entry_description, x.amount, x.interest, -x.principal, x.fees, x.escrow,
           x.split_source, true, x.active_entry_id, 2
    FROM active_loan_payments x
    WHERE x.loan_id = p_loan_id
  )
  SELECT a.id, a.kind, a.d, a.txt, a.amt, a.i, abs(a.change), a.f, a.esc, a.src, a.bank, a.je,
         sum(a.change) OVER (ORDER BY a.d, a.ord, a.id)
  FROM a ORDER BY a.d, a.ord, a.id;
END $$;

-- ---------------------------------------------------------------------------
-- 7. Equipment purchases
-- ---------------------------------------------------------------------------

-- p_lines: [{"asset_id": uuid, "amount": n}]. One bank line can pay for more
-- than one asset. One asset can have more than one payment (a deposit).
CREATE FUNCTION public.record_asset_purchase(p_transaction_id uuid, p_lines jsonb)
RETURNS uuid LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_restaurant uuid;
  v_amount     numeric;
  v_line       record;
  v_parts      jsonb := '[]'::jsonb;
  v_total      numeric := 0;
  v_names      text;
  v_entry      uuid;
BEGIN
  SELECT restaurant_id INTO v_restaurant FROM bank_transactions WHERE id = p_transaction_id;
  IF v_restaurant IS NULL THEN RAISE EXCEPTION 'Transaction not found'; END IF;
  PERFORM ledger_assert_access(v_restaurant, 'edit:assets');
  PERFORM ledger_assert_access(v_restaurant, 'edit:transactions');
  IF p_lines IS NULL OR jsonb_typeof(p_lines) <> 'array' OR jsonb_array_length(p_lines) = 0 THEN
    RAISE EXCEPTION 'Select one or more assets' USING ERRCODE = 'LG001';
  END IF;

  PERFORM 1 FROM assets a
  WHERE a.restaurant_id = v_restaurant
    AND a.id IN (SELECT x.asset_id FROM jsonb_to_recordset(p_lines) AS x(asset_id uuid))
  ORDER BY a.id FOR SHARE;
  v_amount := -(ledger_lock_editable_bank_line(p_transaction_id, v_restaurant)).amount;

  FOR v_line IN
    SELECT x.amount, a.id AS found_asset, a.name, a.asset_account_id
    FROM jsonb_to_recordset(p_lines) AS x(asset_id uuid, amount numeric)
    LEFT JOIN assets a ON a.id = x.asset_id AND a.restaurant_id = v_restaurant
  LOOP
    IF v_line.found_asset IS NULL THEN RAISE EXCEPTION 'Asset not found'; END IF;
    PERFORM ledger_check_account(v_restaurant, v_line.asset_account_id, ARRAY['asset'], v_line.name);
    IF COALESCE(v_line.amount, 0) <= 0 THEN
      RAISE EXCEPTION 'Each asset needs a positive amount' USING ERRCODE = 'LG001';
    END IF;
    v_total := v_total + v_line.amount;
    v_names := concat_ws(', ', v_names, v_line.name);
    v_parts := v_parts || jsonb_build_object('account_id', v_line.asset_account_id, 'amount', v_line.amount,
      'debit', v_line.amount, 'credit', 0, 'description', v_line.name,
      'segment_id', resolve_segment(v_restaurant, v_line.asset_account_id, p_transaction_id));
  END LOOP;
  IF v_total <> v_amount THEN
    RAISE EXCEPTION 'The amounts must add up to the bank line of %', v_amount USING ERRCODE = 'LG001';
  END IF;

  v_entry := (post_bank_transaction_entry(p_transaction_id, v_parts, 'Equipment: ' || v_names)
              ->> 'journal_entry_id')::uuid;
  PERFORM ledger_set_bank_line_parts(p_transaction_id, v_parts);
  DELETE FROM asset_purchases WHERE bank_transaction_id = p_transaction_id;
  INSERT INTO asset_purchases (restaurant_id, asset_id, account_id, amount, bank_transaction_id, journal_entry_id)
  SELECT v_restaurant, a.id, a.asset_account_id, x.amount, p_transaction_id, v_entry
  FROM jsonb_to_recordset(p_lines) AS x(asset_id uuid, amount numeric) JOIN assets a ON a.id = x.asset_id;
  RETURN v_entry;
END $$;

-- The part of each asset cost that has a purchase entry.
CREATE FUNCTION public.get_asset_ledger_status(p_restaurant_id uuid)
RETURNS TABLE (asset_id uuid, asset_name text, purchase_date date, purchase_cost numeric,
               linked_amount numeric, asset_account_id uuid)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
#variable_conflict use_column
BEGIN
  PERFORM ledger_assert_access(p_restaurant_id, 'view:assets');
  RETURN QUERY
  SELECT a.id, a.name, a.purchase_date, a.purchase_cost,
         COALESCE((SELECT sum(p.amount) FROM active_asset_purchases p WHERE p.asset_id = a.id), 0),
         a.asset_account_id
  FROM assets a
  WHERE a.restaurant_id = p_restaurant_id AND a.status <> 'disposed'
  ORDER BY a.purchase_date DESC, a.id;
END $$;

-- Bank lines that a user can link to an asset or a draw: a line with no
-- category, or a line that already has p_account_id and no link. The lines with
-- p_amount come first. The function returns 50 lines, so the user can search.
CREATE FUNCTION public.search_bank_lines(
  p_restaurant_id uuid, p_direction text, p_search text DEFAULT NULL,
  p_amount numeric DEFAULT NULL, p_account_id uuid DEFAULT NULL)
RETURNS TABLE (transaction_id uuid, line_date date, description text, amount numeric)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
#variable_conflict use_column
DECLARE
  v_words text[] := regexp_split_to_array(lower(btrim(translate(COALESCE(p_search, ''), '$,', ''))), '\s+');
BEGIN
  PERFORM ledger_assert_access(p_restaurant_id, 'view:transactions');
  RETURN QUERY
  SELECT l.id, l.line_date, l.description, l.amount
  FROM (
    SELECT bt.id, bt.description, abs(bt.amount) AS amount,
           bank_txn_entry_day(bt.transaction_date, r.timezone) AS line_date,
           lower(concat_ws(' ', bt.description, bt.merchant_name, bt.normalized_payee)) AS txt
    FROM bank_transactions bt JOIN restaurants r ON r.id = bt.restaurant_id
    WHERE bt.restaurant_id = p_restaurant_id
      AND CASE p_direction WHEN 'in' THEN bt.amount > 0 WHEN 'out' THEN bt.amount < 0 END
      AND NOT bt.is_transfer AND NOT bt.is_reconciled AND bt.excluded_reason IS NULL
      AND (NOT bt.is_categorized OR (
        bt.category_id = p_account_id
        AND NOT EXISTS (SELECT 1 FROM active_asset_purchases p WHERE p.bank_transaction_id = bt.id)
        AND NOT EXISTS (SELECT 1 FROM active_loan_disbursements d WHERE d.bank_transaction_id = bt.id)
        AND NOT EXISTS (SELECT 1 FROM active_loan_payments y WHERE y.bank_transaction_id = bt.id)))
  ) l
  WHERE NOT EXISTS (
    SELECT 1 FROM unnest(v_words) w WHERE position(w IN concat_ws(' ', l.txt, l.amount::text, l.line_date::text)) = 0)
  ORDER BY (l.amount IS NOT DISTINCT FROM p_amount) DESC, l.line_date DESC, l.id
  LIMIT 50;
END $$;

-- Purchases with an accumulated depreciation category. The user corrects each
-- one. The suggestion is the parent of the wrong account.
CREATE FUNCTION public.get_accumulated_depreciation_purchases(p_restaurant_id uuid)
RETURNS TABLE (transaction_id uuid, split_id uuid, is_split boolean, transaction_date date, description text,
               amount numeric, account_id uuid, account_name text,
               suggested_account_id uuid, suggested_account_name text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
#variable_conflict use_column
BEGIN
  PERFORM ledger_assert_access(p_restaurant_id, 'view:transactions');
  RETURN QUERY
  SELECT bt.id, s.id, bt.is_split, bank_txn_entry_day(bt.transaction_date, r.timezone), bt.description,
         CASE WHEN bt.is_split THEN s.amount ELSE -bt.amount END,
         c.id, c.account_name, parent.id, parent.account_name
  FROM bank_transactions bt
  JOIN restaurants r ON r.id = bt.restaurant_id
  LEFT JOIN bank_transaction_splits s ON s.transaction_id = bt.id AND bt.is_split
  JOIN chart_of_accounts c ON c.id = CASE WHEN bt.is_split THEN s.category_id ELSE bt.category_id END
   AND c.restaurant_id = bt.restaurant_id
  LEFT JOIN chart_of_accounts parent
    ON parent.id = c.parent_account_id AND parent.restaurant_id = bt.restaurant_id AND parent.account_type = 'asset' AND parent.is_active
   AND NOT is_accumulated_account(parent)
  WHERE bt.restaurant_id = p_restaurant_id AND bt.amount < 0 AND bt.excluded_reason IS NULL
    AND is_accumulated_account(c)
  ORDER BY bt.transaction_date, bt.id, s.id;
END $$;

DO $$
DECLARE f regprocedure;
BEGIN
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p
           WHERE p.pronamespace = 'public'::regnamespace
             AND p.proname IN ('is_accumulated_account', 'ledger_check_account', 'ledger_set_bank_line_parts', 'ledger_lock_editable_bank_line', 'loan_year_fraction')
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f);
  END LOOP;
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p
           WHERE p.pronamespace = 'public'::regnamespace
             AND p.proname IN ('save_loan', 'record_loan_disbursement', 'void_loan_disbursement',
               'suggest_loan_payment_split', 'get_loan_payment_candidates', 'record_loan_payment', 'void_loan_payment',
               'get_loans', 'get_loan_activity', 'record_asset_purchase', 'get_asset_ledger_status',
               'get_accumulated_depreciation_purchases', 'search_bank_lines')
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated, service_role', f);
  END LOOP;
END $$;
