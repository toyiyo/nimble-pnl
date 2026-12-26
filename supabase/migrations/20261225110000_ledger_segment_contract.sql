-- Shared contract for brands. Packages 1, 2 and 10 call resolve_segment.
-- Package 9 replaces the body and keeps the argument names.

-- One bill can hold two brands on the same account. An explicit value on a
-- split line wins over resolve_segment.
ALTER TABLE public.bank_transaction_splits
  ADD COLUMN segment_id uuid REFERENCES public.ledger_segments(id) ON DELETE RESTRICT;
CREATE INDEX idx_bank_transaction_splits_segment
  ON public.bank_transaction_splits (segment_id) WHERE segment_id IS NOT NULL;

CREATE FUNCTION public.resolve_segment(
  p_restaurant_id  uuid,
  p_account_id     uuid,
  p_transaction_id uuid DEFAULT NULL,
  p_rule_id        uuid DEFAULT NULL,
  p_pos_system     text DEFAULT NULL,
  p_item_name      text DEFAULT NULL,
  p_pos_category   text DEFAULT NULL
) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT NULL::uuid;  -- NULL is Shared
$$;
REVOKE ALL ON FUNCTION public.resolve_segment(uuid, uuid, uuid, uuid, text, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.resolve_segment(uuid, uuid, uuid, uuid, text, text, text)
  TO service_role;
