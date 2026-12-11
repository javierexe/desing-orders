# Staff access

Set `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` (see `.env.example`) to
the same Supabase project used by the backend. The frontend uses Supabase
email/password sign-in, persists and refreshes the session, and signs out from
the internal app. The public uniform pilot remains available without signing in
when `VITE_UNIFORM_PILOT_ENABLED=1`.

On the backend set `SUPABASE_URL`, `SUPABASE_ANON_KEY`, and `STAFF_USER_IDS`
(a comma-separated list of Supabase Auth user UUIDs). Every internal request
is verified with Supabase and checked against the server-side allowlist. Missing
or invalid sessions return 401, non-staff sessions return 403, and unavailable
or misconfigured authentication returns 503. `/health` is public; the two
`/uniform-pilot` endpoints remain public only when `UNIFORM_PILOT_ENABLED=1`.

Receipt uploads return direct Supabase Storage public URLs, also stored in
orders and receipts. Protecting API routes does not protect those URLs; access
depends on the existing Storage bucket policies. This change does not alter them.

## Editing uniform orders

Staff can load `/uniform-catalog` even when the public pilot is disabled. Quantity
changes retain the recorded unit price; new or changed SKUs use the current
catalog price. Paid lines cannot be removed or reduced below their recorded
payment. At least one uniform line must remain. Garment, quantity and item
delivery-date changes in diseño or producción require confirmation; they cannot
be changed in listo or entregado.

The server checks the displayed price and requires the returned `uniform_revision`
for every uniform-order PATCH and auto-settle request, including status and payment
updates. Auto-settle returns the revision to use for a subsequent status change.
Older API clients must send this revision. If a price changes, refresh the catalog in the editor;
if another user changes the order, reopen it to load the latest version.
Payment-only edits remain available in every status.

## Uniform catalog

The public form selects a school and sends its identifier with the order. The
server validates every SKU and price against that school's active catalog; it
rejects duplicate SKUs and mixed-school orders. Staff editing retains recorded
prices, payments and snapshots for unchanged variants. Legacy snapshots without
school, sleeve or color remain unchanged and show missing options as unrecorded.

The San Francisco price list contains 94 combinations. To review a catalog
update, use an explicitly selected database and first run
`python backend/load_uniform_pilot_catalog.py --database-url <url> --dry-run`.
Without `--dry-run`, the script applies its changes in one transaction. It
retains existing unambiguous SKU identities and deactivates obsolete pilot
variants, including ambiguous old shirt/color SKUs; it does not change order
snapshots or payments. Back up and review the target before any shared update.
Existing submission IDs can still replay the original payload after catalog
changes. The new form sends `school`; an older payload without it is scoped to
San Francisco so a previously interrupted submission can still be retried.

Size guides use the supplied measurements in centimeters and display only sizes
available for the selected garment and options. Trouser waist measurements are
shown with a warning because they are pending customer confirmation.

# React + Vite

This template provides a minimal setup to get React working in Vite with HMR and some ESLint rules.

Currently, two official plugins are available:

- [@vitejs/plugin-react](https://github.com/vitejs/vite-plugin-react/blob/main/packages/plugin-react) uses [Babel](https://babeljs.io/) for Fast Refresh
- [@vitejs/plugin-react-swc](https://github.com/vitejs/vite-plugin-react/blob/main/packages/plugin-react-swc) uses [SWC](https://swc.rs/) for Fast Refresh

## Expanding the ESLint configuration

If you are developing a production application, we recommend using TypeScript with type-aware lint rules enabled. Check out the [TS template](https://github.com/vitejs/vite/tree/main/packages/create-vite/template-react-ts) for information on how to integrate TypeScript and [`typescript-eslint`](https://typescript-eslint.io) in your project.
