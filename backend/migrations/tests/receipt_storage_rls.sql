-- Run only against an empty, disposable PostgreSQL database.
\set ON_ERROR_STOP on

CREATE ROLE anon;
CREATE ROLE authenticated;
CREATE SCHEMA auth;
CREATE TABLE auth.users (id uuid PRIMARY KEY);
INSERT INTO auth.users VALUES
    ('11111111-1111-4111-8111-111111111111'),
    ('22222222-2222-4222-8222-222222222222'),
    ('33333333-3333-4333-8333-333333333333');
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
    SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid;
$$;
CREATE SCHEMA storage;
CREATE FUNCTION storage.foldername(name text) RETURNS text[] LANGUAGE sql IMMUTABLE AS $$
    SELECT (string_to_array(name, '/'))[1:cardinality(string_to_array(name, '/')) - 1];
$$;
CREATE TABLE storage.objects (bucket_id text, name text, PRIMARY KEY (bucket_id, name));
GRANT USAGE ON SCHEMA storage, auth TO anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON storage.objects TO anon, authenticated;
ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;

\set staff_user_ids '11111111-1111-4111-8111-111111111111, 22222222-2222-4222-8222-222222222222'
\ir ../004_receipt_storage_staff_rls.sql
-- A rerun without new IDs keeps the existing membership.
\set staff_user_ids ''
\ir ../004_receipt_storage_staff_rls.sql
DO $$
BEGIN
    IF (SELECT count(*) FROM receipt_access.staff_users) <> 2 THEN RAISE EXCEPTION 'Rerun changed staff membership'; END IF;
END;
$$;

-- A permissive policy on another bucket must not grant access to receipt objects.
CREATE POLICY other_bucket ON storage.objects FOR ALL TO PUBLIC
    USING (bucket_id = 'other') WITH CHECK (bucket_id = 'other');

SET ROLE authenticated;
SET request.jwt.claim.sub = '11111111-1111-4111-8111-111111111111';
INSERT INTO storage.objects VALUES ('receipts', 'comprobantes/sample.png');
DO $$
BEGIN
    IF NOT public.receipt_storage_is_staff() THEN RAISE EXCEPTION 'Staff membership RPC failed'; END IF;
    IF (SELECT count(*) FROM storage.objects) <> 1 THEN RAISE EXCEPTION 'Staff cannot read receipt'; END IF;
    BEGIN
        INSERT INTO storage.objects VALUES ('receipts', 'comprobantes/nested/sample.png');
        RAISE EXCEPTION 'Staff wrote outside allowed folder';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
    UPDATE storage.objects SET name = 'comprobantes/replaced.png' WHERE bucket_id = 'receipts';
    IF FOUND THEN RAISE EXCEPTION 'Receipt overwrite was allowed'; END IF;
END;
$$;

-- Even an accidentally broad policy must not reopen receipt access to non-staff.
RESET ROLE;
CREATE POLICY broad_read_write ON storage.objects FOR ALL TO PUBLIC USING (true) WITH CHECK (true);

SET ROLE authenticated;
SET request.jwt.claim.sub = '33333333-3333-4333-8333-333333333333';
DO $$
BEGIN
    IF public.receipt_storage_is_staff() THEN RAISE EXCEPTION 'Non-staff reported as staff'; END IF;
    IF EXISTS (SELECT FROM storage.objects WHERE bucket_id = 'receipts') THEN
        RAISE EXCEPTION 'Non-staff could read receipt';
    END IF;
    DELETE FROM storage.objects WHERE bucket_id = 'receipts';
    IF FOUND THEN RAISE EXCEPTION 'Non-staff could delete receipt'; END IF;
    BEGIN
        INSERT INTO storage.objects VALUES ('receipts', 'comprobantes/denied.png');
        RAISE EXCEPTION 'Non-staff could upload receipt';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
END;
$$;

SET ROLE anon;
RESET request.jwt.claim.sub;
INSERT INTO storage.objects VALUES ('other', 'sample.png');
DO $$
BEGIN
    IF (SELECT count(*) FROM storage.objects) <> 1 THEN RAISE EXCEPTION 'Anonymous read boundary failed'; END IF;
    BEGIN
        PERFORM public.receipt_storage_is_staff();
        RAISE EXCEPTION 'Anonymous membership RPC was allowed';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
    DELETE FROM storage.objects WHERE bucket_id = 'receipts';
    IF FOUND THEN RAISE EXCEPTION 'Anonymous delete was allowed'; END IF;
    BEGIN
        INSERT INTO storage.objects VALUES ('receipts', 'comprobantes/denied.png');
        RAISE EXCEPTION 'Anonymous upload was allowed';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
END;
$$;

SET ROLE authenticated;
SET request.jwt.claim.sub = '22222222-2222-4222-8222-222222222222';
DO $$
BEGIN
    DELETE FROM storage.objects WHERE name = 'comprobantes/sample.png';
    IF NOT FOUND THEN RAISE EXCEPTION 'A second staff user could not delete the receipt'; END IF;
END;
$$;

RESET ROLE;
\ir ../004_receipt_storage_staff_rls_rollback.sql
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_policies WHERE schemaname = 'storage' AND policyname LIKE 'receipt_staff_%') THEN
        RAISE EXCEPTION 'Rollback left receipt policies';
    END IF;
    IF to_regnamespace('receipt_access') IS NOT NULL OR to_regprocedure('public.receipt_storage_is_staff()') IS NOT NULL THEN
        RAISE EXCEPTION 'Rollback left receipt access objects';
    END IF;
    IF NOT EXISTS (SELECT FROM storage.objects WHERE bucket_id = 'other') THEN
        RAISE EXCEPTION 'Rollback changed stored objects';
    END IF;
END;
$$;
