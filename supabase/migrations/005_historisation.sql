-- Phase 2: Daily Portfolio Historisation & Manual Valuation Audit Log

-- 1. Daily Holding Snapshots (indefinite retention, one row per active holding per day)
CREATE TABLE IF NOT EXISTS public.daily_holding_snapshots (
  snapshot_date DATE NOT NULL,
  account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  instrument_id UUID NOT NULL REFERENCES public.instruments(id) ON DELETE CASCADE,
  pot_id UUID NOT NULL REFERENCES public.pots(id) ON DELETE CASCADE,
  pot_name TEXT NOT NULL,
  pot_group TEXT NOT NULL,
  include_in_household_allocation BOOLEAN NOT NULL,
  include_in_spending_pool BOOLEAN NOT NULL,
  broker TEXT NOT NULL,
  holder_code TEXT NOT NULL,
  account_ref TEXT,
  wrapper public.tax_wrapper NOT NULL,
  ticker TEXT NOT NULL,
  isin TEXT,
  instrument_name TEXT NOT NULL,
  instrument_type public.instrument_type NOT NULL,
  asset_class public.asset_class NOT NULL,
  pricing_cadence public.pricing_cadence NOT NULL,
  total_quantity NUMERIC(18,6) NOT NULL,
  effective_price_gbp NUMERIC(18,6) NOT NULL,
  market_value_gbp NUMERIC(18,2) NOT NULL,
  daily_change_gbp NUMERIC(18,2) NOT NULL DEFAULT 0,
  is_override_active BOOLEAN NOT NULL DEFAULT false,
  price_source TEXT,
  captured_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (snapshot_date, account_id, instrument_id)
);

CREATE INDEX IF NOT EXISTS idx_daily_snapshots_pot_date
  ON public.daily_holding_snapshots (pot_id, snapshot_date DESC);

CREATE INDEX IF NOT EXISTS idx_daily_snapshots_date
  ON public.daily_holding_snapshots (snapshot_date DESC);

-- 2. Manual Valuation History (immutable log of manual/override price changes)
CREATE TABLE IF NOT EXISTS public.manual_valuation_history (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  instrument_id UUID NOT NULL REFERENCES public.instruments(id) ON DELETE CASCADE,
  old_price_gbp NUMERIC(18,6),
  new_price_gbp NUMERIC(18,6),
  commentary TEXT NOT NULL,
  changed_by UUID REFERENCES auth.users(id),
  changed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_manual_val_history_inst_date
  ON public.manual_valuation_history (instrument_id, changed_at DESC);

-- 3. Trigger: Automatically log every manual price change on instruments
CREATE OR REPLACE FUNCTION public.log_manual_valuation_change()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.manual_price_override IS DISTINCT FROM OLD.manual_price_override THEN
    INSERT INTO public.manual_valuation_history (
      instrument_id,
      old_price_gbp,
      new_price_gbp,
      commentary,
      changed_by,
      changed_at
    ) VALUES (
      NEW.id,
      OLD.manual_price_override,
      NEW.manual_price_override,
      COALESCE(NULLIF(TRIM(NEW.manual_override_reason), ''), 'Manual price updated'),
      auth.uid(),
      now()
    );
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_log_manual_valuation ON public.instruments;
CREATE TRIGGER trg_log_manual_valuation
  AFTER UPDATE OF manual_price_override, manual_override_reason
  ON public.instruments
  FOR EACH ROW
  EXECUTE FUNCTION public.log_manual_valuation_change();

-- 4. Snapshot Capture Function (idempotent upsert from v_current_holdings)
CREATE OR REPLACE FUNCTION public.capture_daily_holding_snapshots(
  p_snapshot_date DATE DEFAULT CURRENT_DATE
)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_count INTEGER;
BEGIN
  INSERT INTO public.daily_holding_snapshots (
    snapshot_date,
    account_id,
    instrument_id,
    pot_id,
    pot_name,
    pot_group,
    include_in_household_allocation,
    include_in_spending_pool,
    broker,
    holder_code,
    account_ref,
    wrapper,
    ticker,
    isin,
    instrument_name,
    instrument_type,
    asset_class,
    pricing_cadence,
    total_quantity,
    effective_price_gbp,
    market_value_gbp,
    daily_change_gbp,
    is_override_active,
    price_source,
    captured_at
  )
  SELECT
    p_snapshot_date,
    h.account_id,
    h.instrument_id,
    h.pot_id,
    h.pot_name,
    h.pot_group,
    h.include_in_household_allocation,
    h.include_in_spending_pool,
    h.broker,
    h.holder_code,
    h.account_ref,
    h.wrapper,
    h.ticker,
    h.isin,
    h.instrument_name,
    h.instrument_type,
    h.asset_class,
    h.pricing_cadence,
    h.total_quantity,
    h.effective_price_gbp,
    h.market_value_gbp,
    COALESCE(h.daily_change_gbp, 0),
    COALESCE(h.is_override_active, false),
    h.price_source,
    now()
  FROM public.v_current_holdings h
  ON CONFLICT (snapshot_date, account_id, instrument_id)
  DO UPDATE SET
    pot_id = EXCLUDED.pot_id,
    pot_name = EXCLUDED.pot_name,
    pot_group = EXCLUDED.pot_group,
    include_in_household_allocation = EXCLUDED.include_in_household_allocation,
    include_in_spending_pool = EXCLUDED.include_in_spending_pool,
    broker = EXCLUDED.broker,
    holder_code = EXCLUDED.holder_code,
    account_ref = EXCLUDED.account_ref,
    wrapper = EXCLUDED.wrapper,
    ticker = EXCLUDED.ticker,
    isin = EXCLUDED.isin,
    instrument_name = EXCLUDED.instrument_name,
    instrument_type = EXCLUDED.instrument_type,
    asset_class = EXCLUDED.asset_class,
    pricing_cadence = EXCLUDED.pricing_cadence,
    total_quantity = EXCLUDED.total_quantity,
    effective_price_gbp = EXCLUDED.effective_price_gbp,
    market_value_gbp = EXCLUDED.market_value_gbp,
    daily_change_gbp = EXCLUDED.daily_change_gbp,
    is_override_active = EXCLUDED.is_override_active,
    price_source = EXCLUDED.price_source,
    captured_at = now();

  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;

REVOKE ALL ON FUNCTION public.capture_daily_holding_snapshots(DATE) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.capture_daily_holding_snapshots(DATE) TO service_role;

-- 5. Row-Level Security Policies
ALTER TABLE public.daily_holding_snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.manual_valuation_history ENABLE ROW LEVEL SECURITY;

-- daily_holding_snapshots: pot-scoped read, admin-only write
CREATE POLICY daily_holding_snapshots_select ON public.daily_holding_snapshots
  FOR SELECT TO authenticated
  USING (private.has_pot_access(pot_id));

CREATE POLICY daily_holding_snapshots_insert ON public.daily_holding_snapshots
  FOR INSERT TO authenticated
  WITH CHECK (private.is_admin());

CREATE POLICY daily_holding_snapshots_update ON public.daily_holding_snapshots
  FOR UPDATE TO authenticated
  USING (private.is_admin())
  WITH CHECK (private.is_admin());

CREATE POLICY daily_holding_snapshots_delete ON public.daily_holding_snapshots
  FOR DELETE TO authenticated
  USING (private.is_admin());

-- manual_valuation_history: MFA-verified read, admin-only write
CREATE POLICY manual_valuation_history_select ON public.manual_valuation_history
  FOR SELECT TO authenticated
  USING (private.is_mfa_verified());

CREATE POLICY manual_valuation_history_insert ON public.manual_valuation_history
  FOR INSERT TO authenticated
  WITH CHECK (private.is_admin());

CREATE POLICY manual_valuation_history_update ON public.manual_valuation_history
  FOR UPDATE TO authenticated
  USING (private.is_admin())
  WITH CHECK (private.is_admin());

CREATE POLICY manual_valuation_history_delete ON public.manual_valuation_history
  FOR DELETE TO authenticated
  USING (private.is_admin());

-- 6. Nightly Midnight UTC Cron Job (00:00 UTC daily)
CREATE EXTENSION IF NOT EXISTS pg_cron;

SELECT cron.schedule(
  'capture-daily-holding-snapshots',
  '0 0 * * *',
  $$SELECT public.capture_daily_holding_snapshots(CURRENT_DATE);$$
);
