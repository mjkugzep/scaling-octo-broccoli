// Pure JS Rebalancing & Wrapper-Aware Trade Ticket Engine (No DOM dependencies)

const INVESTABLE_CLASSES = ["E", "T", "C"];
const WRAPPER_PRIORITY = { ISA: 1, SIPP: 2, GIA: 3, CASH: 4 };
const MIN_TRADE_GBP = 100;

function matchesScope(holding, scope) {
  if (!INVESTABLE_CLASSES.includes(holding.asset_class)) return false;
  if (holding.include_in_household_allocation === false) return false;
  if (scope === "working_capital") return holding.pot_group === "working_capital";
  if (scope === "pension") return holding.pot_group === "pension";
  // combined_investable = working_capital + pension
  return holding.pot_group === "working_capital" || holding.pot_group === "pension";
}

/**
 * Calculate actual vs. target allocation and drift for E (Equity), T (Fixed Income), C (Cash).
 */
export function calculateAllocation(holdings = [], target = {}, scope = "combined_investable") {
  const scoped = holdings.filter((h) => matchesScope(h, scope));
  const totals = { E: 0, T: 0, C: 0 };

  for (const h of scoped) {
    const val = Number(h.market_value_gbp) || 0;
    totals[h.asset_class] += val;
  }

  const totalGbp = totals.E + totals.T + totals.C;
  const targetPcts = {
    E: Number(target.target_equity_pct ?? 60),
    T: Number(target.target_fixed_income_pct ?? 30),
    C: Number(target.target_cash_pct ?? 10),
  };
  const tolerancePct = Number(target.drift_tolerance_pct ?? 2.0);

  const classes = {};
  for (const cls of INVESTABLE_CLASSES) {
    const actualGbp = totals[cls];
    const actualPct = totalGbp > 0 ? (actualGbp / totalGbp) * 100 : 0;
    const targetPct = targetPcts[cls];
    const targetGbp = (totalGbp * targetPct) / 100;
    const driftGbp = actualGbp - targetGbp;
    const driftPct = actualPct - targetPct;
    classes[cls] = {
      actual_gbp: Number(actualGbp.toFixed(2)),
      actual_pct: Number(actualPct.toFixed(2)),
      target_pct: Number(targetPct.toFixed(2)),
      target_gbp: Number(targetGbp.toFixed(2)),
      drift_gbp: Number(driftGbp.toFixed(2)),
      drift_pct: Number(driftPct.toFixed(2)),
      out_of_tolerance: Math.abs(driftPct) > tolerancePct,
    };
  }

  return {
    scope,
    total_gbp: Number(totalGbp.toFixed(2)),
    drift_tolerance_pct: tolerancePct,
    classes,
  };
}

/**
 * Generate tax-wrapper-aware trade tickets:
 * Priority: ISA (1) -> SIPP (2) -> GIA (3).
 * Matches overweight sells to underweight buys within the same wrapper first to avoid CGT,
 * only spilling into GIA if tax-sheltered capacity is exhausted.
 */
export function generateWrapperAwareTrades(holdings = [], allocationResult) {
  if (!allocationResult || !allocationResult.classes || allocationResult.total_gbp <= 0) {
    return [];
  }

  const scope = allocationResult.scope || "combined_investable";
  const scoped = holdings.filter((h) => matchesScope(h, scope));

  // Track remaining overweight (positive) and underweight (positive needed) per asset class
  const overweights = {};
  const underweights = {};
  for (const cls of INVESTABLE_CLASSES) {
    const drift = allocationResult.classes[cls]?.drift_gbp ?? 0;
    if (drift > MIN_TRADE_GBP) overweights[cls] = drift;
    if (drift < -MIN_TRADE_GBP) underweights[cls] = Math.abs(drift);
  }

  // Group available holdings by wrapper -> account -> asset class
  const accountPositions = new Map();
  for (const h of scoped) {
    const wrapper = h.wrapper;
    if (!WRAPPER_PRIORITY[wrapper]) continue;
    const val = Math.max(0, Number(h.market_value_gbp) || 0);
    if (val <= 0) continue;

    const key = `${h.account_id}::${h.asset_class}`;
    if (!accountPositions.has(key)) {
      accountPositions.set(key, {
        account_id: h.account_id,
        broker: h.broker,
        holder_code: h.holder_code,
        wrapper,
        asset_class: h.asset_class,
        available_gbp: 0,
      });
    }
    accountPositions.get(key).available_gbp += val;
  }

  const positions = Array.from(accountPositions.values()).sort((a, b) => {
    const pDiff = (WRAPPER_PRIORITY[a.wrapper] ?? 99) - (WRAPPER_PRIORITY[b.wrapper] ?? 99);
    if (pDiff !== 0) return pDiff;
    return b.available_gbp - a.available_gbp;
  });

  const trades = [];
  const wrappersInOrder = ["ISA", "SIPP", "GIA"];

  // Helper to record merged trades per (account_id, action, asset_class)
  const addTrade = (pos, action, assetClass, amountGbp) => {
    const rounded = Number(amountGbp.toFixed(2));
    if (rounded < MIN_TRADE_GBP) return;
    const existing = trades.find(
      (t) =>
        t.account_id === pos.account_id &&
        t.action === action &&
        t.asset_class === assetClass
    );
    if (existing) {
      existing.amount_gbp = Number((existing.amount_gbp + rounded).toFixed(2));
      return;
    }
    trades.push({
      account_id: pos.account_id,
      broker: pos.broker,
      holder_code: pos.holder_code,
      wrapper: pos.wrapper,
      action,
      asset_class: assetClass,
      amount_gbp: rounded,
      tax_note: pos.wrapper === "GIA" ? "Taxable GIA — Check CGT" : "Tax-Sheltered",
    });
  };

  // Pass 1: Same-wrapper swaps in strict priority order (ISA -> SIPP -> GIA)
  for (const wrapper of wrappersInOrder) {
    const wrapperPositions = positions.filter((p) => p.wrapper === wrapper);
    for (const pos of wrapperPositions) {
      const sellNeed = overweights[pos.asset_class] ?? 0;
      if (sellNeed < MIN_TRADE_GBP || pos.available_gbp < MIN_TRADE_GBP) continue;

      const totalUnderweight = Object.values(underweights).reduce((s, v) => s + v, 0);
      if (totalUnderweight < MIN_TRADE_GBP) break;

      const sellable = Math.min(sellNeed, pos.available_gbp, totalUnderweight);
      if (sellable < MIN_TRADE_GBP) continue;

      let remainingToAllocate = sellable;
      let actuallySold = 0;

      for (const targetCls of INVESTABLE_CLASSES) {
        if (targetCls === pos.asset_class) continue;
        const buyNeed = underweights[targetCls] ?? 0;
        if (buyNeed < MIN_TRADE_GBP || remainingToAllocate < MIN_TRADE_GBP) continue;

        const leg = Math.min(remainingToAllocate, buyNeed);
        if (leg < MIN_TRADE_GBP) continue;

        addTrade(pos, "BUY", targetCls, leg);
        underweights[targetCls] -= leg;
        remainingToAllocate -= leg;
        actuallySold += leg;
      }

      if (actuallySold >= MIN_TRADE_GBP) {
        addTrade(pos, "SELL", pos.asset_class, actuallySold);
        overweights[pos.asset_class] -= actuallySold;
        pos.available_gbp -= actuallySold;
      }
    }
  }

  return trades.sort((a, b) => {
    const pDiff = (WRAPPER_PRIORITY[a.wrapper] ?? 99) - (WRAPPER_PRIORITY[b.wrapper] ?? 99);
    if (pDiff !== 0) return pDiff;
    if (a.account_id !== b.account_id) return a.account_id.localeCompare(b.account_id);
    return a.action === "SELL" ? -1 : 1;
  });
}
