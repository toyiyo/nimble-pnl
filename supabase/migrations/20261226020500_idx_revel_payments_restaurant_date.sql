-- The daily entry and the deposit match read revel_payments by restaurant and
-- date. One statement per file: CREATE INDEX CONCURRENTLY needs it.
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_revel_payments_restaurant_date
  ON public.revel_payments (restaurant_id, payment_date);
