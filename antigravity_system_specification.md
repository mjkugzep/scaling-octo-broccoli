# Family Portfolio & Drawdown Platform (v1) — Antigravity Build Spec

> **AGENT EXECUTION DIRECTIVES (MINIMIZE TOKENS & CREDITS):**
>
> 1. **Zero-Build Frontend:** Pure HTML5, CSS3, and Vanilla JS (ES Modules) via CDN (`@supabase/supabase-js@2`, `chart.js@4`). **DO NOT** run `npm init`, install packages, or add Vite/React/TypeScript to the frontend.
>
> 2. **Strict File Manifest:** Create ONLY the files listed in Section 1. Do not add boilerplate docs, tests, or unused assets unless explicitly requested.
>
> 3. **Batch Execution:** Execute in 4 sequential phases (1: SQL Migrations → 2: Edge Function → 3: Pure JS Engines → 4: Static UI). Write complete files in one pass; avoid iterative re-reads or speculative refactoring.
>
> 4. **No Secrets in Repo:** Only `SUPABASE_URL` and `SUPABASE_ANON_KEY` placeholders belong in `js/config.js`. Market data API keys live strictly in Supabase Edge Function secrets (`Deno.env.get`).

## 1. Repository File Manifest

```text
/
├── index.html
├── css/
│   ├── tokens.css
│   └── app.css
├── js/
│   ├── config.js
│   ├── supabaseClient.js
│   ├── router.js
│   ├── utils/
│   │   └── formatters.js
│   ├── engines/
│   │   ├── rebalance.js
│   │   └── spending.js
│   └── views/
│       ├── login.js
│       ├── dashboard.js
│       ├── holdings.js
│       ├── ledger.js
│       ├── rebalance.js
│       └── spending.js
└── supabase/
    ├── migrations/
    │   ├── 001_schema.sql
    │   ├── 002_views.sql
    │   ├── 003_rls_policies.sql
    │   └── 004_cron_jobs.sql
    └── functions/
        └── sync-market-prices/
            ├── index.ts
            └── giltPricer.ts
```

## 2. Phase 1: Supabase SQL Migrations

### `supabase/migrations/001_schema.sql`

```sql
CREATE TYPE app_role AS ENUM ('admin', 'household_viewer', 'pot_viewer');
CREATE TYPE tax_wrapper AS ENUM ('ISA', 'SIPP', 'GIA', 'CASH', 'PROPERTY', 'MORTGAGE');
CREATE TYPE asset_class AS ENUM ('E', 'T', 'C', 'P');
CREATE TYPE instrument_type AS ENUM ('ETF', 'OEIC', 'GILT', 'CASH', 'PROPERTY', 'MORTGAGE');
CREATE TYPE pricing_cadence AS ENUM ('INTRADAY_15M', 'DAILY_NAV', 'GILT_FEED', 'MANUAL');
CREATE TYPE tx_type AS ENUM (
  'OPENING_BALANCE', 'BUY', 'SELL', 'DEPOSIT', 'WITHDRAWAL',
  'TRANSFER_IN', 'TRANSFER_OUT', 'DIVIDEND', 'INTEREST', 'FEE', 'VALUATION_ADJ'
);

CREATE TABLE user_profiles (
  user_id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  full_name TEXT NOT NULL,
  holder_code TEXT,
  role app_role NOT NULL DEFAULT 'pot_viewer',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE pots (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL UNIQUE,
  pot_group TEXT NOT NULL CHECK (pot_group IN ('working_capital', 'pension', 'family_capital', 'property')),
  include_in_household_allocation BOOLEAN NOT NULL DEFAULT true,
  include_in_spending_pool BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE user_pot_access (
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  pot_id UUID NOT NULL REFERENCES pots(id) ON DELETE CASCADE,
  PRIMARY KEY (user_id, pot_id)
);

CREATE TABLE accounts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  pot_id UUID NOT NULL REFERENCES pots(id) ON DELETE RESTRICT,
  broker TEXT NOT NULL,
  holder_code TEXT NOT NULL,
  account_ref TEXT,
  wrapper tax_wrapper NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE instruments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  ticker TEXT NOT NULL UNIQUE,
  isin TEXT,
  name TEXT NOT NULL,
  instrument_type instrument_type NOT NULL,
  asset_class asset_class NOT NULL,
  pricing_cadence pricing_cadence NOT NULL,
  currency TEXT NOT NULL DEFAULT 'GBP',
  price_scale NUMERIC NOT NULL DEFAULT 1,
  maturity_date DATE,
  coupon_rate NUMERIC(6,4),
  par_value NUMERIC(12,4) DEFAULT 1.0000,
  manual_price_override NUMERIC(18,6),
  manual_override_reason TEXT,
  manual_override_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE instrument_prices (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  instrument_id UUID NOT NULL REFERENCES instruments(id) ON DELETE CASCADE,
  price_gbp NUMERIC(18,6) NOT NULL,
  daily_change_pct NUMERIC(10,6) DEFAULT 0,
  source TEXT NOT NULL,
  fetched_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_instrument_prices_latest ON instrument_prices (instrument_id, fetched_at DESC);

CREATE TABLE yield_curve_cache (
  id TEXT PRIMARY KEY DEFAULT 'UK_GILT_FT',
  curve JSONB NOT NULL, -- [{ "years": 0.0833, "yield": 4.45 }, ...]
  fetched_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE transactions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
  instrument_id UUID NOT NULL REFERENCES instruments(id) ON DELETE RESTRICT,
  tx_date DATE NOT NULL,
  tx_type tx_type NOT NULL,
  -- Sign convention: BUY/DEPOSIT/TRANSFER_IN/DIVIDEND/INTEREST > 0;
  -- SELL/WITHDRAWAL/TRANSFER_OUT/FEE < 0; OPENING_BALANCE/VALUATION_ADJ may be +/- (e.g. negative mortgage balance).
  quantity NUMERIC(18,6) NOT NULL,
  unit_price_gbp NUMERIC(18,6) NOT NULL,
  fees_gbp NUMERIC(14,2) NOT NULL DEFAULT 0,
  total_gbp NUMERIC(18,2) GENERATED ALWAYS AS ((quantity * unit_price_gbp) + fees_gbp) STORED,
  notes TEXT,
  created_by UUID REFERENCES auth.users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_tx_quantity_sign CHECK (
    (tx_type IN ('BUY', 'DEPOSIT', 'TRANSFER_IN', 'DIVIDEND', 'INTEREST') AND quantity >= 0)
    OR (tx_type IN ('SELL', 'WITHDRAWAL', 'TRANSFER_OUT', 'FEE') AND quantity <= 0)
    OR (tx_type IN ('OPENING_BALANCE', 'VALUATION_ADJ'))
  )
);
CREATE INDEX idx_transactions_acct_inst ON transactions (account_id, instrument_id, tx_date);

CREATE TABLE allocation_targets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  scope TEXT NOT NULL UNIQUE CHECK (scope IN ('combined_investable', 'working_capital', 'pension')),
  target_equity_pct NUMERIC(5,2) NOT NULL,
  target_fixed_income_pct NUMERIC(5,2) NOT NULL,
  target_cash_pct NUMERIC(5,2) NOT NULL,
  drift_tolerance_pct NUMERIC(5,2) NOT NULL DEFAULT 2.00,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_targets_sum_100 CHECK (target_equity_pct + target_fixed_income_pct + target_cash_pct = 100.00)
);

CREATE TABLE spending_scenarios (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  is_default BOOLEAN NOT NULL DEFAULT false,
  current_age NUMERIC(4,1) NOT NULL DEFAULT 48.0,
  pension_access_age INT NOT NULL DEFAULT 58,
  horizon_years INT NOT NULL DEFAULT 42,
  expected_real_return_pct NUMERIC(5,2) NOT NULL DEFAULT 3.50,
  inflation_pct NUMERIC(5,2) NOT NULL DEFAULT 2.50,
  base_annual_spend_gbp NUMERIC(14,2) NOT NULL DEFAULT 60000.00,
  non_discretionary_spend_gbp NUMERIC(14,2) NOT NULL DEFAULT 40000.00,
  taper_start_age INT NOT NULL DEFAULT 65,
  discretionary_taper_pct NUMERIC(5,2) NOT NULL DEFAULT 1.50,
  discretionary_floor_pct NUMERIC(5,2) NOT NULL DEFAULT 50.00,
  pension_tax_rate_pct NUMERIC(5,2) NOT NULL DEFAULT 15.00,
  cashflow_events JSONB NOT NULL DEFAULT '[]'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX idx_spending_scenarios_single_default
  ON spending_scenarios (is_default) WHERE is_default = true;
```

### `supabase/migrations/002_views.sql`

Create `v_current_holdings` with `WITH (security_invoker = true)`:

* Aggregate `SUM(quantity)` per `(account_id, instrument_id)` from `transactions` where `ABS(SUM(quantity)) > 0.000001`.
* Join `accounts` (`pot_id`, `broker`, `holder_code`, `account_ref`, `wrapper`), `pots` (`name`, `pot_group`, `include_in_household_allocation`, `include_in_spending_pool`), `instruments` (`ticker`, `isin`, `name`, `instrument_type`, `asset_class`, `pricing_cadence`, `price_scale`, `manual_price_override`, `manual_override_at`), and lateral latest row from `instrument_prices`.
* Compute:
  * `effective_price_gbp = COALESCE(i.manual_price_override, lp.price_gbp, 1.0)` *(CASH, PROPERTY, and negative-quantity MORTGAGE rows default cleanly to `1.0`)*
  * `market_value_gbp = total_quantity * effective_price_gbp`
  * `daily_change_gbp = market_value_gbp * COALESCE(lp.daily_change_pct, 0) / 100.0`
  * `is_override_active = (i.manual_price_override IS NOT NULL)`
  * `last_price_at = COALESCE(i.manual_override_at, lp.fetched_at)`

### `supabase/migrations/003_rls_policies.sql`

* Enable RLS on all 10 tables.
* Create `SECURITY DEFINER` helpers (`SET search_path = public`):
  * `is_mfa_verified()`: returns `true` if `(auth.jwt()->>'aal') = 'aal2'` (include a comment noting how to relax temporarily during initial local seed).
  * `is_admin()`: `is_mfa_verified()` AND `user_profiles.role = 'admin'`.
  * `is_household_member()`: `is_mfa_verified()` AND `user_profiles.role IN ('admin', 'household_viewer')`.
  * `has_pot_access(p_pot_id UUID)`: `is_household_member()` OR (`is_mfa_verified()` AND exists in `user_pot_access`).
* Policies:
  * `user_profiles`, `user_pot_access`: `SELECT` own rows (`user_id = auth.uid()`) or `is_admin()`; write `is_admin()`.
  * `pots`, `accounts`: `SELECT` via `has_pot_access(id)` / `has_pot_access(pot_id)`; write `is_admin()`.
  * `transactions`: `SELECT` via `EXISTS (SELECT 1 FROM accounts a WHERE a.id = transactions.account_id AND has_pot_access(a.pot_id))`; write `is_admin()`.
  * `instruments`, `instrument_prices`, `yield_curve_cache`: `SELECT` if `is_mfa_verified()`; write `is_admin()` *(Edge Function uses Service Role key, bypassing RLS)*.
  * `allocation_targets`, `spending_scenarios`: `SELECT` via `is_household_member()`; write `is_admin()`.

### `supabase/migrations/004_cron_jobs.sql`

* Enable `pg_cron` and `pg_net` extensions if not enabled.
* Schedule `sync-market-prices` every 15 minutes during LSE hours (`*/15 8-16 * * 1-5`) via `net.http_post`, reading the Edge Function URL and `SERVICE_ROLE_KEY` from `vault.decrypted_secrets` (never hardcode keys in SQL).

## 3. Phase 2: Edge Function (`supabase/functions/sync-market-prices/`)

### `index.ts`

* **Auth:** Accept either Service Role header (cron) OR authenticated user JWT with role `admin` or `household_viewer` (manual refresh). Enforce a 60-second cooldown on manual refresh by checking `MAX(fetched_at)` in `instrument_prices`.
* **Cadence Routing:**
  * `MANUAL`: Skip.
  * `DAILY_NAV`: Skip if latest `fetched_at` < 12 hours ago (unless `{ force: true }` in body). Fetch via `FUND_NAV_API_URL` if configured, else attempt Yahoo Finance using `ticker`/`isin`; if an OEIC ISIN (e.g. `GB00B8XYYQ86`) returns no quote, record a warning in `errors` and leave the existing/manual price intact.
  * `INTRADAY_15M`: Fetch delayed quote via `MARKET_DATA_API_URL` / `MARKET_DATA_API_KEY` env vars (default adapter: Yahoo Finance v8 chart endpoint `https://query1.finance.yahoo.com/v8/finance/chart/{ticker}` with `LON:` mapped to `.L` suffix). Always multiply raw quote by explicit `instruments.price_scale` (e.g. `0.01` for pence-quoted `GBp` tickers, `1` for `GBP`) so scaling is deterministic.
  * `GILT_FEED`: Call `getUkYieldCurve(supabase, force)` from `./giltPricer.ts` **once per batch**. For each `GILT_FEED` instrument with `maturity_date` and `coupon_rate`, compute `price_gbp = estimateGiltPrice(inst.maturity_date, inst.coupon_rate, curve)` and bulk-insert into `instrument_prices` with `source = curveResult.source`.
* **Error Isolation:** Wrap each instrument (and the gilt batch) in `try/catch`. Never insert `NULL`/`NaN`. Return JSON `{ updated_count, skipped_count, errors, timestamp }` with CORS headers.

### `giltPricer.ts` (Use Verbatim)

```ts
import { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";

export interface YieldPoint {
  years: number;
  yield: number; // Percentage, e.g. 4.25
}

export interface CurveResult {
  curve: YieldPoint[];
  source: "ft_yield_curve" | "ft_yield_curve_cached" | "ft_yield_curve_stale";
}

const FT_BONDS_URL = "https://markets.ft.com/data/bonds";
const CACHE_TTL_MS = 15 * 60 * 1000; // 15 minutes

const MATURITIES = [
  { label: "1 Month", years: 1 / 12 },
  { label: "3 Month", years: 3 / 12 },
  { label: "6 Month", years: 6 / 12 },
  { label: "1 Year", years: 1 },
  { label: "2 Year", years: 2 },
  { label: "3 Year", years: 3 },
  { label: "4 Year", years: 4 },
  { label: "5 Year", years: 5 },
  { label: "7 Year", years: 7 },
  { label: "8 Year", years: 8 },
  { label: "9 Year", years: 9 },
  { label: "10 Year", years: 10 },
  { label: "15 Year", years: 15 },
  { label: "20 Year", years: 20 },
  { label: "30 Year", years: 30 },
];

export async function getUkYieldCurve(
  supabase: SupabaseClient,
  forceRefresh = false
): Promise<CurveResult> {
  const { data: cached } = await supabase
    .from("yield_curve_cache")
    .select("curve, fetched_at")
    .eq("id", "UK_GILT_FT")
    .maybeSingle();

  const cacheAgeMs = cached?.fetched_at
    ? Date.now() - new Date(cached.fetched_at).getTime()
    : Infinity;

  if (!forceRefresh && cached?.curve?.length && cacheAgeMs < CACHE_TTL_MS) {
    return { curve: cached.curve as YieldPoint[], source: "ft_yield_curve_cached" };
  }

  try {
    const res = await fetch(FT_BONDS_URL, {
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
        Accept: "text/html,application/xhtml+xml",
      },
    });

    const html = await res.text();
    if (!res.ok || html.toLowerCase().includes("cloudflare")) {
      throw new Error(`FT blocked or HTTP ${res.status}`);
    }

    const ukIdx = html.indexOf("United Kingdom yield curve");
    const searchArea = ukIdx > -1 ? html.substring(ukIdx, ukIdx + 10000) : html;

    const curve: YieldPoint[] = [];
    for (const mat of MATURITIES) {
      const regex = new RegExp(
        `${mat.label}[\\s\\S]{0,100}?<\\/td>\\s*<td[^>]*>\\s*(-?[0-9.]+)`,
        "i"
      );
      const match = searchArea.match(regex);
      if (match?.[1]) {
        curve.push({ years: mat.years, yield: parseFloat(match[1]) });
      }
    }

    if (curve.length === 0) {
      throw new Error("FT yield curve parse returned 0 points");
    }

    curve.sort((a, b) => a.years - b.years);

    await supabase.from("yield_curve_cache").upsert({
      id: "UK_GILT_FT",
      curve,
      fetched_at: new Date().toISOString(),
    });

    return { curve, source: "ft_yield_curve" };
  } catch (err) {
    console.warn("FT yield curve fetch failed, using cached fallback:", err);
    if (cached?.curve?.length) {
      return { curve: cached.curve as YieldPoint[], source: "ft_yield_curve_stale" };
    }
    throw err;
  }
}

function interpolateYield(yearsToMaturity: number, curve: YieldPoint[]): number {
  if (yearsToMaturity <= curve[0].years) return curve[0].yield;
  const last = curve[curve.length - 1];
  if (yearsToMaturity >= last.years) return last.yield;

  for (let i = 0; i < curve.length - 1; i++) {
    const low = curve[i];
    const high = curve[i + 1];
    if (yearsToMaturity >= low.years && yearsToMaturity <= high.years) {
      const t = (yearsToMaturity - low.years) / (high.years - low.years);
      return low.yield + t * (high.yield - low.yield);
    }
  }
  return last.yield;
}

export function estimateGiltPrice(
  maturityDate: string | Date,
  coupon: number,
  curve: YieldPoint[],
  asOfDate: Date = new Date()
): number {
  const target = new Date(maturityDate);
  const yearsToMaturity =
    (target.getTime() - asOfDate.getTime()) / (1000 * 60 * 60 * 24 * 365.25);

  if (yearsToMaturity <= 0) return 1.0;

  const annualCoupon = coupon < 0.2 ? coupon * 100 : coupon;
  const matchedYield = interpolateYield(yearsToMaturity, curve);

  const y = matchedYield / 100 / 2;
  const c = annualCoupon / 2;
  const n = yearsToMaturity * 2;

  const estimatedPrice =
    y === 0
      ? c * n + 100
      : c * ((1 - Math.pow(1 + y, -n)) / y) + 100 * Math.pow(1 + y, -n);

  return Math.round((estimatedPrice / 100) * 10000) / 10000;
}
```

## 4. Phase 3: Pure JS Calculation Engines (No DOM Dependencies)

### `js/engines/rebalance.js`

Export:

1. `calculateAllocation(holdings, target, scope)`:
   * Filters `holdings` by `scope` (`combined_investable` = `working_capital` + `pension`, `working_capital`, or `pension`) and `asset_class IN ('E', 'T', 'C')`.
   * Returns `{ total_gbp, classes: { E, T, C } }` where each class has `{ actual_gbp, actual_pct, target_pct, target_gbp, drift_gbp, drift_pct, out_of_tolerance }`.
2. `generateWrapperAwareTrades(holdings, allocationResult)`:
   * Priority order: `ISA` (1) → `SIPP` (2) → `GIA` (3).
   * Match overweight (`drift_gbp > 0`) to underweight (`drift_gbp < 0`) within the **same wrapper first** to avoid CGT.
   * Only spill into `GIA` if tax-sheltered capacity is exhausted; set `tax_note = 'Taxable GIA — Check CGT'` on any `GIA` trade.
   * Return array of `{ account_id, broker, holder_code, wrapper, action: 'SELL'|'BUY', asset_class, amount_gbp, tax_note }`.

### `js/engines/spending.js`

Export:

1. `projectRunway(params)`:
   * `params`: `{ workingCapitalGbp, pensionGbp, currentAge, pensionAccessAge, horizonYears, realReturnPct, baseAnnualSpendGbp, nonDiscretionarySpendGbp = 40000, taperStartAge = 65, discretionaryTaperPct = 1.5, discretionaryFloorPct = 50, pensionTaxRatePct = 15, cashflowEvents }`.
   * Loops `t = 0 .. horizonYears` (`age = currentAge + t`):
     * **Target spend with age taper:** If `age < taperStartAge` (or `discretionaryTaperPct === 0`), `targetSpend = baseAnnualSpendGbp`; else `discretionary = MAX(0, baseAnnualSpendGbp - nonDiscretionarySpendGbp)` and `targetSpend = MIN(baseAnnualSpendGbp, nonDiscretionarySpendGbp) + MAX(discretionary * (1 - discretionaryTaperPct / 100)^(age - taperStartAge), discretionary * (discretionaryFloorPct / 100))`.
     * **External cashflows:** `netExternal = SUM(income) - SUM(expense)` for active events in `currentYear + t`; `netDrawNeeded = MAX(0, targetSpend - netExternal)`.
     * **Two-horizon drawdown & pension tax:** Draw from `wcBalance` first. If `age < pensionAccessAge` and `netDrawNeeded > wcBalance`, set `bridgeShortfall = true` (do not touch pension). Once `age >= pensionAccessAge`, draw any remainder from `pensionBalance` grossed up by `1 / (1 - pensionTaxRatePct / 100)`.
     * Compound remaining positive balances by `(1 + realReturnPct / 100)`.
   * Returns `{ years: [{ year, age, targetSpend, wcBalance, pensionBalance, totalBalance, drawdown }], bridgeShortfall: boolean, terminalWealth: number }`.
2. `solveMaxSafeSpend(params, targetTerminalWealth = 0)`:
   * 25-iteration binary search on `baseAnnualSpendGbp` (`[0, 500000]`) using `projectRunway`, requiring **both** `!result.bridgeShortfall` **and** `result.terminalWealth >= targetTerminalWealth` for a candidate spend to be feasible.
   * Returns `{ maxAnnualSpendGbp, maxMonthlySpendGbp, initialWithdrawalRatePct, bindingConstraint: 'bridge' | 'lifetime' }`.

## 5. Phase 4: Vanilla Frontend Architecture

### Auth, MFA & Routing (`js/supabaseClient.js`, `js/router.js`)

* On load, check `supabase.auth.getSession()` and `supabase.auth.mfa.getAuthenticatorAssuranceLevel()`.
* If unauthenticated → render `#/login`.
* If `currentLevel !== 'aal2'`:
  * If no TOTP factor enrolled → render QR code enrollment flow (`mfa.enroll({ factorType: 'totp' })`).
  * If TOTP factor exists → render 6-digit TOTP challenge (`mfa.challengeAndVerify`).
* Fetch `user_profiles` to get `role`.
* **Role-Adaptive Nav:**
  * `pot_viewer`: Only `#/dashboard` and `#/holdings`. Block all other routes.
  * `household_viewer`: All views, read-only (hide Admin mutation buttons).
  * `admin`: All views + "Add Transaction" modal + "Save Scenario" + "Manual Price Override" + "Refresh Prices".

### Views (`js/views/*.js`)

1. **`dashboard.js`**: Total Net Worth, Daily Change (£ / %), Price Freshness pill + "Refresh Prices" button, Pot summary cards, and Asset Class breakdown donut (Chart.js).
2. **`holdings.js`**: Filterable table (Pot, Broker, Holder, Wrapper, Asset Class) reading `v_current_holdings`, amber badge for `is_override_active` or stale prices (>30m during market hours), plus "Export CSV" button.
3. **`ledger.js`**: Chronological `transactions` table + "Export CSV" + Admin "Add Transaction" modal (auto-negating `quantity` on `SELL`, `WITHDRAWAL`, `TRANSFER_OUT`, and `FEE` so Admins enter positive magnitudes).
4. **`rebalance.js`**: Scope selector (`Combined` / `Working Capital` / `Pensions`), target vs. actual progress bars with drift £/%, and Wrapper-Aware Trade Ticket table.
5. **`spending.js`**: Live sliders (Base Annual Spend, Real Return %, Horizon Years) plus compact inputs for Pension Tax % and Age-65 Discretionary Taper bound to `requestAnimationFrame`/input events updating KPIs (`Safe Monthly Spend`, `Safe Annual Spend`, `Bridge Status`, `Binding Constraint`, `Terminal Wealth`) and a Chart.js stacked area runway chart, plus editable Cashflow Events list and Admin "Save Scenario" button.

## 6. Acceptance Criteria (Verify Once Per Phase)

1. **RLS:** `pot_viewer` gets 0 rows from `spending_scenarios`, `allocation_targets`, and unassigned pots/accounts/transactions; `household_viewer` cannot `INSERT/UPDATE/DELETE`.
2. **Pricing:** `sync-market-prices` scales GBX→GBP cleanly via `price_scale`, caches the FT UK yield curve in `yield_curve_cache`, and falls back to the cached curve on FT failure (or logs OEIC warnings) without writing `NULL`.
3. **Engines:** `rebalance.js` prioritizes `ISA`/`SIPP` over `GIA`; `spending.js` binary search respects both the Working Capital bridge and lifetime horizon (with pension tax haircut & age-65 taper) and updates Chart.js smoothly.
4. **Hosting:** Static files run directly on GitHub Pages with zero console errors and mandatory TOTP MFA gate.