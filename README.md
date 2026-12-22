# Family Portfolio & Drawdown Platform

A secure, zero-build web application for managing a multi-holder UK family investment portfolio, monitoring asset allocation across tax wrappers, tracking daily historical snapshots, and modelling sustainable two-horizon retirement spending.

- **Frontend:** Pure HTML5, CSS3, and Vanilla JavaScript (ES Modules) with CDN-loaded `@supabase/supabase-js@2` and `chart.js@4` — hosted statically on GitHub Pages (no build step, no `node_modules`).
- **Backend:** Supabase (PostgreSQL 17, Auth with mandatory TOTP MFA, Row-Level Security, Edge Functions, Vault, `pg_cron`, and `pg_net`).
- **Currency & Market Focus:** GBP (`£`), UK brokers and tax wrappers (`ISA`, `SIPP`, `GIA`, `CASH`, `PROPERTY`, `MORTGAGE`), LSE ETFs, OEICs, and UK Treasury Gilts.

---

## Key Features

1. **Dashboard (`#/dashboard`)**
   - Consolidated Net Worth and single-day movement (`£` and `%`), price freshness pill, manual **Refresh Prices** action (with 60-second cooldown), Pot summary cards, and an Asset Class breakdown donut chart.
2. **Holdings (`#/holdings`)**
   - Filterable table (Pot, Broker, Holder, Wrapper, Asset Class) backed by `v_current_holdings`.
   - Rows color-coded by asset class to match the Dashboard donut chart: Equities (`E`, sky blue), Fixed Income/Gilts (`T`, indigo), Cash & Near-Cash (`C`, emerald), and Property (`P`, amber), with matching left borders and class badges.
   - Stale-price (>30m during LSE hours) and active-override indicators, plus CSV export.
   - Admin **Update Price** (for `MANUAL` assets) / **Override** (for live assets) modal requiring a one-line commentary and showing the last 5 recorded changes from `manual_valuation_history`.
3. **Transaction Ledger (`#/ledger`)**
   - Immutable audit trail of transactions with CSV export and an Admin **Add Transaction** modal.
   - Database-enforced sign conventions (`chk_tx_quantity_sign`): the modal automatically negates quantities on `SELL`, `WITHDRAWAL`, `TRANSFER_OUT`, and `FEE` so administrators enter positive magnitudes.
4. **Allocation & Rebalancing (`#/rebalance`)**
   - Scope selector across **Combined**, **Working Capital**, and **Pensions** (`60/30/10` and `70/30/0` default targets with drift tolerance).
   - Target vs. actual progress bars with drift (`£` / `%`) and tax-wrapper-aware trade tickets prioritizing **`ISA` → `SIPP` → `GIA`** (same-wrapper swaps first, with CGT warning badges on any `GIA` trades).
5. **Sustainable Spending Runway (`#/spending`)**
   - Interactive two-horizon engine solving for maximum safe spend across both the **Working Capital bridge** (to SIPP access age) and the **full lifetime horizon**.
   - Supports **pension tax haircut** (15% default gross-up), **non-discretionary floor** (£40,000 default), **age-65 discretionary spending taper** (1.5%/yr to a 50% floor), and a 25-iteration binary search solver returning the binding constraint (`bridge` vs. `lifetime`).
   - Live sliders bound via `requestAnimationFrame` updating KPIs and a Chart.js stacked area runway chart.
   - **External Cashflow Events** table (e.g. B2L rental income, part-time income, mortgages, State Pensions) with **inline editing** and instant recalculation.

---

## Repository Structure

```text
/
├── README.md                                  # Project documentation & development history
├── index.html                                 # Static SPA entry point
├── css/
│   ├── tokens.css                             # Design tokens & asset-class color variables
│   └── app.css                                # Layout, components, row tints & modal styles
├── js/
│   ├── config.js                              # Public Supabase URL & publishable key (no secrets)
│   ├── supabaseClient.js                      # Supabase client, auth/MFA context, modal/toast helpers
│   ├── router.js                              # Hash router, mandatory AAL2 MFA gate & role-based nav
│   ├── utils/
│   │   └── formatters.js                      # GBP/pct/date formatters, staleness & CSV export
│   ├── engines/
│   │   ├── rebalance.js                       # Pure JS allocation & wrapper-aware trade ticket engine
│   │   └── spending.js                        # Pure JS two-horizon runway & binary search solver
│   └── views/
│       ├── login.js                           # Email/password sign-in & TOTP MFA enroll/verify flow
│       ├── dashboard.js                       # Net worth KPIs, pot cards & asset class donut
│       ├── holdings.js                        # Filterable holdings, row tints, price modal & history
│       ├── ledger.js                          # Transaction ledger & Admin add-transaction modal
│       ├── rebalance.js                       # Drift bars & ISA -> SIPP -> GIA trade tickets
│       └── spending.js                        # Live runway sliders, chart & inline-editable events
└── supabase/
    ├── migrations/
    │   ├── 001_schema.sql                     # Core tables, enums, indexes & sign/default constraints
    │   ├── 002_views.sql                      # security_invoker v_current_holdings view
    │   ├── 003_rls_policies.sql               # RLS policies & mandatory AAL2 MFA enforcement
    │   ├── 004_cron_jobs.sql                  # pg_cron + pg_net 15m LSE price sync via Vault
    │   └── 005_historisation.sql              # daily_holding_snapshots, manual_valuation_history & cron
    └── functions/
        └── sync-market-prices/
            ├── index.ts                       # Edge Function: cadence routing, auth & error isolation
            └── giltPricer.ts                  # FT UK yield curve cache, fallback & gilt pricing
```

---

## Security & Access Control

- **Mandatory TOTP MFA (`aal2`):** Every authenticated session must enroll or verify a TOTP authenticator factor before any database rows are returned or any portfolio route is accessible.
- **Role-Adaptive Navigation & Database RLS:**
  - `admin`: Full access across all pots and views, plus mutations (Add Transaction, Save Scenario, Update Price / Override, Refresh Prices).
  - `household_viewer`: Read-only access across household views and pots, plus manual price refresh.
  - `pot_viewer`: Strictly scoped at the Postgres RLS layer to assigned pots via `user_pot_access` — sees only `#/dashboard` and `#/holdings`, and receives 0 rows from unassigned pots, allocation targets, and spending scenarios.
- **No Secrets in Repository:** `js/config.js` contains only the public Supabase project URL and publishable key (`sb_publishable_...`). Privileged keys (`sb_secret_...` / legacy `service_role`) live strictly in Supabase Vault and Edge Function runtime secrets.
- **Non-Exposed RLS Helpers (Live DB):** The `SECURITY DEFINER` RLS helper functions (`is_mfa_verified`, `is_admin`, `is_household_member`, `has_pot_access`) are hosted in a non-exposed `private` schema in the live database (`005_security_hardening` applied via Supabase migrations) so they are not callable over `/rest/v1/rpc`.
- **Views & Explicit Grants:** `v_current_holdings` uses `WITH (security_invoker = true)`. Explicit `GRANT`s are configured on the live project for `authenticated` and `service_role` on all tables, views, and sequences while RLS remains enforced on every table.

---

## Automated Market Pricing & Historisation

### Market Price Sync (`sync-market-prices`)
- Scheduled via `pg_cron` + `pg_net` every 15 minutes during LSE market hours (`*/15 8-16 * * 1-5` UTC), authenticating using Vault secrets (`project_url` and `service_role_key`).
- Accepts both modern Supabase secret keys (`SUPABASE_SECRET_KEYS` / `sb_secret_...`) and legacy `SUPABASE_SERVICE_ROLE_KEY`, plus authenticated `admin`/`household_viewer` JWTs (with a 60-second manual refresh cooldown).
- **Cadence routing:**
  - `INTRADAY_15M`: Fetches Yahoo Finance v8 chart data (`range=1d` so `chartPreviousClose` reflects the previous trading day's close rather than two days prior) with `LON:` mapped to `.L`, multiplied deterministically by `instruments.price_scale` (e.g. `0.01` for GBp-quoted tickers).
  - `DAILY_NAV`: 12-hour TTL; supports optional `FUND_NAV_API_URL` or Yahoo fallback, preserving existing/manual prices with a warning if an OEIC ISIN returns 404.
  - `GILT_FEED`: Fetches and caches the UK Gilt yield curve from FT Markets once per batch in `yield_curve_cache`, falling back to cached/stale curves on fetch failure without writing `NULL`/`NaN`.
  - `MANUAL`: Skipped by automated sync; managed through the Holdings modal.

### Daily Historisation & Manual Valuation Audit Log
- `daily_holding_snapshots`: Captures an idempotent nightly snapshot (`0 0 * * *` UTC) of every active row from `v_current_holdings` via `public.capture_daily_holding_snapshots(CURRENT_DATE)` with indefinite retention and pot-scoped RLS.
- `manual_valuation_history`: Automatically populated by trigger `trg_log_manual_valuation` whenever `instruments.manual_price_override` changes, recording old price, new price, required commentary, author (`auth.uid()`), and timestamp.

---

## Setup & Operations

1. **Database Migrations:** Apply `supabase/migrations/001_schema.sql` through `005_historisation.sql` in order. On projects where new tables are not automatically exposed to the Data API, grant `SELECT, INSERT, UPDATE, DELETE` on tables (and `SELECT` on `v_current_holdings`, plus sequence `USAGE, SELECT`) to `authenticated` and `service_role`.
2. **Vault Secrets (for `pg_cron`):**
   ```sql
   SELECT vault.create_secret('https://<project-ref>.supabase.co', 'project_url');
   SELECT vault.create_secret('<sb_secret_key>', 'service_role_key');
   ```
3. **Edge Function:** Deploy `supabase/functions/sync-market-prices` (`index.ts` and `giltPricer.ts`) with `verify_jwt = false` (the function enforces its own secret-key and JWT role checks).
4. **User Provisioning:** Create users in Supabase Auth, then insert matching rows into `public.user_profiles` (setting `role` to `admin`, `household_viewer`, or `pot_viewer`). For `pot_viewer` accounts, map allowed pots in `public.user_pot_access`.
5. **Frontend Hosting:** Update `js/config.js` with the project URL and publishable key and serve the repository root directly via GitHub Pages (or any static host such as Cloudflare Pages, Netlify, or Vercel).

---

## Development History

| Date | Commit / PR | Summary |
| :--- | :--- | :--- |
| 2026-12-17 | `bbbf1ae` | Initial repository creation (`scaling-octo-broccoli`). |
| 2026-12-17 | `03cca06` | Added initial v1 system specification. |
| 2026-12-17 | `0fda52b` (#1) | Refined v1 design (transaction sign constraint, account-scoped `transactions` RLS, Vault-backed cron secrets, deterministic `price_scale`, OEIC fallback, pension tax haircut, age-65 discretionary taper, and dual bridge/lifetime safe-spend constraint) and implemented the full 4-phase platform (SQL migrations `001`–`004`, `sync-market-prices` Edge Function + `giltPricer.ts`, pure JS rebalance/spending engines, and zero-build static UI across all 6 views). |
| 2026-12-17 | `8695516` (#2) | Configured live Supabase project URL and publishable key in `js/config.js`; applied migrations, seeded portfolio holdings/targets/base-case scenario, moved RLS helper functions to a non-exposed `private` schema, and granted Data API table privileges on the live Supabase project (`eu-west-2`). |
| 2026-12-17 | `698477d` (#3) | Updated `sync-market-prices` (v2) to accept modern `SUPABASE_SECRET_KEYS` (`sb_secret_...`) alongside legacy `SUPABASE_SERVICE_ROLE_KEY`, enabling automated `pg_cron` syncs via Vault. |
| 2026-12-17 | `8e0f8b3` (#4) | Fixed a concurrent `navigate()` / `hashchange` race condition in `js/router.js` that caused duplicate MFA enrollment errors, and updated `js/views/login.js` to unenroll stale unverified TOTP factors before enrolling. |
| 2026-12-17 | `50f969b` (#5) | Fixed TOTP QR code rendering in `js/views/login.js` by properly URI-encoding Supabase's SVG data URI and assigning it via DOM `img.src` at a fixed square size. |
| 2026-12-17 | `b898f96` (#6) | Enabled inline editing of external cashflow streams (label, type, start/end year, annual amount) in `js/views/spending.js` with live KPI and chart recalculation. |
| 2026-12-18 | `9198f98` (#7) | Switched Yahoo Finance v8 chart requests in `sync-market-prices` (v3) from `range=2d` to `range=1d` so `daily_change_pct` compares against the previous trading day's close rather than two days prior. |
| 2026-12-18 | `666284b` | Added temporary implementation plan document (since removed and consolidated here). |
| 2026-12-18 | `1a06ce9` (#8) | Added Holdings table asset-class row color-coding and badges (`css/tokens.css`, `css/app.css`, `js/views/holdings.js`), created `supabase/migrations/005_historisation.sql` (`daily_holding_snapshots` + midnight UTC `pg_cron` job, `manual_valuation_history` + automatic trigger), updated the Holdings modal with required commentary and last-5 history entries, applied migration and live Data API grants, and verified idempotent snapshot capture (`30` rows). |
| 2026-12-22 | *current PR* | Removed leftover planning/specification markdown files and consolidated all project documentation and development history into this single `README.md`. |
