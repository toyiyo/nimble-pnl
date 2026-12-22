-- supabase: no-transaction
--
-- Split from 20261211120000_receipt_imports_pending_outflow_link.sql because
-- CREATE INDEX CONCURRENTLY cannot run inside a transaction.
-- Precedent: supabase/migrations/20260524120100_add_file_hash_indexes.sql
--
-- One expense links to at most one receipt. The index is partial: most
-- receipts have no expense. It also serves the FK lookup for
-- ON DELETE SET NULL when an expense is deleted.
CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS
  receipt_imports_pending_outflow_id_key
  ON public.receipt_imports (pending_outflow_id)
  WHERE pending_outflow_id IS NOT NULL;
