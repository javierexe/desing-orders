-- Reverts 004_receipt_storage_staff_rls.sql:
--   psql "$SUPABASE_DB_URL" -f 004_receipt_storage_staff_rls_rollback.sql
-- RLS stays enabled, so receipt Storage returns to deny-all for anon and
-- authenticated users. Objects, bucket settings and order records are untouched.
-- Staff membership is dropped; it can be re-seeded from STAFF_USER_IDS.
\set ON_ERROR_STOP on
BEGIN;

DROP POLICY IF EXISTS receipt_staff_boundary ON storage.objects;
DROP POLICY IF EXISTS receipt_staff_read ON storage.objects;
DROP POLICY IF EXISTS receipt_staff_insert ON storage.objects;
DROP POLICY IF EXISTS receipt_staff_delete ON storage.objects;
DROP FUNCTION IF EXISTS public.receipt_storage_is_staff();
DROP SCHEMA IF EXISTS receipt_access CASCADE;

COMMIT;
