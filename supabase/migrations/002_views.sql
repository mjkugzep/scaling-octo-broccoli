-- Phase 1: Security-Invoker Current Holdings View

CREATE OR REPLACE VIEW v_current_holdings
WITH (security_invoker = true) AS
WITH aggregated AS (
  SELECT
    t.account_id,
    t.instrument_id,
    SUM(t.quantity) AS total_quantity
  FROM transactions t
  GROUP BY t.account_id, t.instrument_id
  HAVING ABS(SUM(t.quantity)) > 0.000001
),
valued AS (
  SELECT
    agg.account_id,
    a.pot_id,
    p.name AS pot_name,
    p.pot_group,
    p.include_in_household_allocation,
    p.include_in_spending_pool,
    a.broker,
    a.holder_code,
    a.account_ref,
    a.wrapper,
    agg.instrument_id,
    i.ticker,
    i.isin,
    i.name AS instrument_name,
    i.instrument_type,
    i.asset_class,
    i.pricing_cadence,
    i.currency,
    i.price_scale,
    agg.total_quantity,
    COALESCE(i.manual_price_override, lp.price_gbp, 1.0)::NUMERIC(18,6) AS effective_price_gbp,
    COALESCE(lp.daily_change_pct, 0)::NUMERIC(10,6) AS daily_change_pct,
    (i.manual_price_override IS NOT NULL) AS is_override_active,
    i.manual_override_reason,
    lp.source AS price_source,
    COALESCE(i.manual_override_at, lp.fetched_at) AS last_price_at
  FROM aggregated agg
  JOIN accounts a ON a.id = agg.account_id
  JOIN pots p ON p.id = a.pot_id
  JOIN instruments i ON i.id = agg.instrument_id
  LEFT JOIN LATERAL (
    SELECT ip.price_gbp, ip.daily_change_pct, ip.source, ip.fetched_at
    FROM instrument_prices ip
    WHERE ip.instrument_id = i.id
    ORDER BY ip.fetched_at DESC
    LIMIT 1
  ) lp ON true
  WHERE a.is_active = true
)
SELECT
  v.*,
  (v.total_quantity * v.effective_price_gbp)::NUMERIC(18,2) AS market_value_gbp,
  ((v.total_quantity * v.effective_price_gbp) * v.daily_change_pct / 100.0)::NUMERIC(18,2) AS daily_change_gbp
FROM valued v;
