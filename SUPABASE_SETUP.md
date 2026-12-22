# Staff receipt storage

The order API validates staff sessions through Supabase Auth and checks the
user against `STAFF_USER_IDS`. For receipt operations it sends that same user's
bearer token and the project anon API key to Supabase Storage. The `receipts`
bucket is intended to be **private**. The app persists a receipt's stable URL
and `storage_key`; staff preview obtains a new 60-second signed URL on demand.
No service-role key is needed.

## Configuration

- Backend: `SUPABASE_URL` and `SUPABASE_ANON_KEY` for the project that hosts
  both Auth and Storage, `SUPABASE_BUCKET=receipts`, `STAFF_USER_IDS` (comma-separated
  Auth user UUIDs), and the existing orders `DATABASE_URL`.
- Frontend: `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` for the same
  project, plus the existing `/api` proxy or `VITE_API_BASE_URL`.
- Storage allows staff to insert, select, and delete objects directly under
  `receipts/comprobantes/`. The policy is staff-wide, not per uploader.
  Anonymous users and authenticated non-staff users are denied.

## Staff membership

Receipt access requires the user in **both** allowlists: Render's
`STAFF_USER_IDS` (API) and `receipt_access.staff_users` (Storage RLS). Both are
needed because a staff access token can also reach Storage directly.

- **Add:** create the Auth user, add the UUID to `STAFF_USER_IDS`, then insert it:
  `INSERT INTO receipt_access.staff_users (user_id) VALUES ('<uuid>') ON CONFLICT DO NOTHING;`
- **Revoke (Storage first):** remove the row
  (`DELETE FROM receipt_access.staff_users WHERE user_id = '<uuid>';`), which
  blocks direct Storage access on the next request; then remove the UUID from
  `STAFF_USER_IDS` and restart the backend. Optionally sign the user out in
  Auth so the refresh token cannot be reused.
- **Reconcile** after every change and before each release: compare
  `SELECT user_id FROM receipt_access.staff_users ORDER BY 1;` with the sorted
  `STAFF_USER_IDS`. Any difference must be corrected before continuing.

## Historical receipts

The bucket holds historical objects from September-November 2025. They and their
order records must be preserved; continued in-app access is not a release
requirement. This release does not migrate, backfill, rename, or delete them.
After the bucket becomes private, legacy public URLs stop working, and only
receipts whose `storage_key` is under `comprobantes/` can be previewed.

This is a deliberate, approved trade-off: rollout step 6 removes in-app preview
of historical receipts that only have a public URL. Steps 1-5 do not affect
them. Step 6 can be deferred, without affecting new receipts, if historical
previews must keep working; but while the bucket is public, anyone with an
object URL can read that receipt.

## Rollout, after approval

1. **Backup (required before any change).** An authorized operator, outside
   this repository, must:
   - export the `receipts` bucket object inventory
     (`SELECT id, name, created_at, metadata FROM storage.objects WHERE bucket_id = 'receipts';`)
     and download every object to approved secure storage, verifying the object
     count and checksums;
   - back up the orders database tables `orders` and `order_receipts`
     (including `abono_image_url`, `url`, and `storage_key`);
   - record the bucket's current public/private setting.
2. **Storage policies and initial membership (one transaction).** Confirm the
   `receipts` bucket exists and `storage.objects` has RLS enabled. Using the
   **Supabase** database connection (not the orders database) as the project
   database administrator, run:

   ```bash
   psql "$SUPABASE_DB_URL" -v staff_user_ids='<uuid>,<uuid>' \
     -f backend/migrations/004_receipt_storage_staff_rls.sql
   ```

   Use the exact UUIDs in `STAFF_USER_IDS`. The transaction aborts without
   changes if the variable is missing, empty on first install, or contains an ID
   absent from `auth.users`. It is safe to rerun; `-v staff_user_ids=` keeps the
   existing membership. Do not paste it into the SQL editor, which does not
   expand psql variables. Reconcile membership afterwards.
3. **Backend first.** Confirm the configuration above and that orders migrations
   `001_add_order_receipts.sql` and `002_add_storage_key_to_order_receipts.sql`
   are applied; no new orders migration is needed. Deploy the backend. Existing
   endpoints keep their contract, so the current frontend keeps working.
4. **Frontend second.** Rebuild and deploy the frontend (it needs the new
   `/receipt-image` endpoint). Ask staff to reload open tabs.
5. **Smoke test with a synthetic order.** As staff: attach a receipt with and
   without OCR, reopen the order, preview, and delete. As a non-staff user:
   confirm upload and preview are rejected.
6. **Private bucket (final state).** Set `receipts` to **private** in Storage →
   Buckets. Repeat the preview test, and confirm a stored public URL now fails.
   This ends in-app preview of historical public-URL receipts (see
   [Historical receipts](#historical-receipts)); confirm that is still accepted
   before running this step.

## Rollback

Roll back in reverse order. Rollback never deletes objects or order records;
receipts created during the release remain.

1. **Bucket:** keep it private. Making it public again exposes every receipt and
   requires explicit business approval.
2. **Frontend:** redeploy the previous build. Uploads keep working, but previews
   of private receipts fail and payment amounts may again be applied before an
   upload succeeds.
3. **Backend:** redeploy the previous build. Receipt uploads fail again with the
   original RLS error.
4. **Storage policies:** run
   `psql "$SUPABASE_DB_URL" -f backend/migrations/004_receipt_storage_staff_rls_rollback.sql`.
   It drops the policies, the membership RPC, and `receipt_access` (including
   membership, which can be rebuilt from `STAFF_USER_IDS`). RLS stays enabled,
   so receipt Storage returns to deny-all, the pre-release state.

## Local validation

The direct receipt Storage helper scripts require a short-lived staff access
token through `RECEIPT_STAFF_ACCESS_TOKEN`; do not store it in a file or run
those diagnostics against production. The API does not use this variable.
Do not add anonymous policies to make legacy diagnostics pass. To test
the migration locally, run `psql -X -f backend/migrations/tests/receipt_storage_rls.sql`
from `backend/migrations/tests/` against an empty disposable PostgreSQL instance;
the fixture creates its own roles and minimal Auth and Storage schemas, then
verifies seeding, reruns, access rules, and rollback.

## Known non-blocking findings

Found during browser validation and deliberately left unchanged:

- **Large-font amounts:** Tesseract may skip an amount printed in large type
  (for example a headline `$25.000`). Staff then see "No se detectó un monto"
  and enter the payment manually.
- **OCR load error text:** if the OCR engine cannot load, the error reads
  "Error en OCR frontend: undefined".
- **Orphaned Storage objects:** receipts upload before the order is saved, so
  cancelling the edit leaves the uploaded object in the bucket without a
  database row.
- **Deletion confirmation:** the receipt delete button acts immediately,
  without a confirmation dialog.
- **Item recreation:** saving a standard order recreates its items with new
  IDs, so item rows may reappear in a different order.
