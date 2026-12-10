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

# React + Vite

This template provides a minimal setup to get React working in Vite with HMR and some ESLint rules.

Currently, two official plugins are available:

- [@vitejs/plugin-react](https://github.com/vitejs/vite-plugin-react/blob/main/packages/plugin-react) uses [Babel](https://babeljs.io/) for Fast Refresh
- [@vitejs/plugin-react-swc](https://github.com/vitejs/vite-plugin-react/blob/main/packages/plugin-react-swc) uses [SWC](https://swc.rs/) for Fast Refresh

## Expanding the ESLint configuration

If you are developing a production application, we recommend using TypeScript with type-aware lint rules enabled. Check out the [TS template](https://github.com/vitejs/vite/tree/main/packages/create-vite/template-react-ts) for information on how to integrate TypeScript and [`typescript-eslint`](https://typescript-eslint.io) in your project.
