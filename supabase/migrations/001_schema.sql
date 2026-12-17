-- Phase 1: Core Schema for Family Portfolio & Drawdown Platform (v1)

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
CREATE INDEX idx_user_pot_access_pot ON user_pot_access (pot_id);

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
CREATE INDEX idx_accounts_pot_id ON accounts (pot_id);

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
  -- Sign convention: BUY/DEPOSIT/TRANSFER_IN/DIVIDEND/INTEREST >= 0;
  -- SELL/WITHDRAWAL/TRANSFER_OUT/FEE <= 0; OPENING_BALANCE/VALUATION_ADJ may be +/- (e.g. negative mortgage balance).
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
CREATE INDEX idx_transactions_instrument_id ON transactions (instrument_id);
CREATE INDEX idx_transactions_tx_date ON transactions (tx_date DESC);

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
