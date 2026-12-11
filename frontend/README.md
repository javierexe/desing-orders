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

# React + Vite

This template provides a minimal setup to get React working in Vite with HMR and some ESLint rules.

Currently, two official plugins are available:

- [@vitejs/plugin-react](https://github.com/vitejs/vite-plugin-react/blob/main/packages/plugin-react) uses [Babel](https://babeljs.io/) for Fast Refresh
- [@vitejs/plugin-react-swc](https://github.com/vitejs/vite-plugin-react/blob/main/packages/plugin-react-swc) uses [SWC](https://swc.rs/) for Fast Refresh

## Expanding the ESLint configuration

If you are developing a production application, we recommend using TypeScript with type-aware lint rules enabled. Check out the [TS template](https://github.com/vitejs/vite/tree/main/packages/create-vite/template-react-ts) for information on how to integrate TypeScript and [`typescript-eslint`](https://typescript-eslint.io) in your project.
