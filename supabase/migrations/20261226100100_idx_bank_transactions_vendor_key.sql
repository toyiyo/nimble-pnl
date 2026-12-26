-- The vendor history of get_ai_categorization_context reads this index.
-- CONCURRENTLY cannot run in a transaction, so this file has one statement.
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_bank_transactions_vendor_key
  ON public.bank_transactions (restaurant_id, public.bank_vendor_key(merchant_name, description))
  WHERE is_categorized;
