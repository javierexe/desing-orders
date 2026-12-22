-- Run in the Supabase project that hosts Auth and the receipts bucket, with psql:
--   psql "$SUPABASE_DB_URL" -v staff_user_ids='<uuid>,<uuid>' -f 004_receipt_storage_staff_rls.sql
-- Policies and initial staff membership commit together; the transaction aborts
-- when the variable is missing, no staff user is seeded or an ID is not in auth.users.
-- Reruns are safe; pass -v staff_user_ids= to keep the existing membership unchanged.
\set ON_ERROR_STOP on
BEGIN;

CREATE SCHEMA IF NOT EXISTS receipt_access;
REVOKE ALL ON SCHEMA receipt_access FROM PUBLIC, anon, authenticated;

CREATE TABLE IF NOT EXISTS receipt_access.staff_users (
    user_id uuid PRIMARY KEY
);
REVOKE ALL ON receipt_access.staff_users FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION receipt_access.is_staff()
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = ''
AS $$
    SELECT EXISTS (
        SELECT 1 FROM receipt_access.staff_users WHERE user_id = (SELECT auth.uid())
    );
$$;
REVOKE ALL ON FUNCTION receipt_access.is_staff() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION receipt_access.is_staff() TO anon, authenticated;

-- Lets the API confirm the caller's own membership before treating an empty
-- Storage removal as a missing object.
CREATE OR REPLACE FUNCTION public.receipt_storage_is_staff()
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = ''
AS $$
    SELECT receipt_access.is_staff();
$$;
REVOKE ALL ON FUNCTION public.receipt_storage_is_staff() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.receipt_storage_is_staff() TO authenticated;

INSERT INTO receipt_access.staff_users (user_id)
SELECT trim(value)::uuid
FROM unnest(string_to_array(:'staff_user_ids', ',')) AS value
WHERE trim(value) <> ''
ON CONFLICT DO NOTHING;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM receipt_access.staff_users) THEN
        RAISE EXCEPTION 'Seed at least one receipt staff user';
    END IF;
    IF EXISTS (
        SELECT 1 FROM receipt_access.staff_users s
        WHERE NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id = s.user_id)
    ) THEN
        RAISE EXCEPTION 'Every receipt staff user must exist in auth.users';
    END IF;
END;
$$;

DO $$
BEGIN
    IF NOT (SELECT relrowsecurity FROM pg_catalog.pg_class WHERE oid = 'storage.objects'::regclass) THEN
        RAISE EXCEPTION 'Storage RLS must already be enabled';
    END IF;
END;
$$;

DROP POLICY IF EXISTS receipt_staff_boundary ON storage.objects;
CREATE POLICY receipt_staff_boundary ON storage.objects AS RESTRICTIVE
    TO anon, authenticated
    USING (bucket_id <> 'receipts' OR (
        CASE WHEN current_user = 'authenticated' THEN
            storage.foldername(name) = ARRAY['comprobantes'] AND (SELECT receipt_access.is_staff())
        ELSE false END
    ))
    WITH CHECK (bucket_id <> 'receipts' OR (
        CASE WHEN current_user = 'authenticated' THEN
            storage.foldername(name) = ARRAY['comprobantes'] AND (SELECT receipt_access.is_staff())
        ELSE false END
    ));

DROP POLICY IF EXISTS receipt_staff_read ON storage.objects;
CREATE POLICY receipt_staff_read ON storage.objects FOR SELECT TO authenticated
    USING (bucket_id = 'receipts');

DROP POLICY IF EXISTS receipt_staff_insert ON storage.objects;
CREATE POLICY receipt_staff_insert ON storage.objects FOR INSERT TO authenticated
    WITH CHECK (bucket_id = 'receipts');

DROP POLICY IF EXISTS receipt_staff_delete ON storage.objects;
CREATE POLICY receipt_staff_delete ON storage.objects FOR DELETE TO authenticated
    USING (bucket_id = 'receipts');

COMMIT;
