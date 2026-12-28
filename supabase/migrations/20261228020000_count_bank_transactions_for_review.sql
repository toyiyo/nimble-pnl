-- The dashboard shows the number of bank transactions that wait for a review.
-- An exact count through PostgREST calls user_has_capability() for each row.
-- This function checks the right one time and then counts.
--
-- The right is the same as in the SELECT policy of bank_transactions. The filter
-- is the same as the 'for_review' status in src/hooks/useBankTransactions.tsx.
CREATE OR REPLACE FUNCTION public.count_bank_transactions_for_review(p_restaurant_id uuid)
 RETURNS bigint
 LANGUAGE plpgsql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
  IF public.user_has_capability(p_restaurant_id, 'view:transactions') IS NOT TRUE THEN
    RAISE EXCEPTION 'Not authorized for this restaurant' USING ERRCODE = '42501';
  END IF;

  RETURN (
    SELECT count(*)
    FROM public.bank_transactions bt
    WHERE bt.restaurant_id = p_restaurant_id
      AND bt.is_categorized = false
      AND bt.is_split = false
      AND bt.excluded_reason IS NULL
  );
END;
$$;

COMMENT ON FUNCTION public.count_bank_transactions_for_review(uuid) IS
'The number of bank transactions of this restaurant that wait for a review. Needs view:transactions.';

REVOKE EXECUTE ON FUNCTION public.count_bank_transactions_for_review(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.count_bank_transactions_for_review(uuid) TO authenticated;
