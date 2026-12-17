// Pure JS Two-Horizon Spending & Drawdown Runway Engine (No DOM dependencies)

/**
 * Compute target annual spend at a given age, incorporating age-65 discretionary taper.
 */
function computeTargetSpendAtAge({
  age,
  baseAnnualSpendGbp,
  nonDiscretionarySpendGbp,
  taperStartAge,
  discretionaryTaperPct,
  discretionaryFloorPct,
}) {
  if (age < taperStartAge || discretionaryTaperPct <= 0) {
    return baseAnnualSpendGbp;
  }
  const nonDisc = Math.min(baseAnnualSpendGbp, Math.max(0, nonDiscretionarySpendGbp));
  const discretionary = Math.max(0, baseAnnualSpendGbp - nonDisc);
  const yearsPastTaper = age - taperStartAge;
  const tapered = discretionary * Math.pow(1 - discretionaryTaperPct / 100, yearsPastTaper);
  const floor = discretionary * (Math.max(0, discretionaryFloorPct) / 100);
  return nonDisc + Math.max(tapered, floor);
}

/**
 * Project annual Working Capital and Pension balances over horizonYears.
 */
export function projectRunway(params) {
  const {
    workingCapitalGbp = 0,
    pensionGbp = 0,
    currentAge = 48,
    pensionAccessAge = 58,
    horizonYears = 42,
    realReturnPct = 3.5,
    baseAnnualSpendGbp = 60000,
    nonDiscretionarySpendGbp = 40000,
    taperStartAge = 65,
    discretionaryTaperPct = 1.5,
    discretionaryFloorPct = 50,
    pensionTaxRatePct = 15,
    cashflowEvents = [],
    startYear = new Date().getFullYear(),
  } = params || {};

  let wcBalance = Number(workingCapitalGbp) || 0;
  let pensionBalance = Number(pensionGbp) || 0;
  const growthFactor = 1 + (Number(realReturnPct) || 0) / 100;
  const netPensionKeepFactor = Math.max(0.05, 1 - (Number(pensionTaxRatePct) || 0) / 100);

  let bridgeShortfall = false;
  const years = [];

  for (let t = 0; t <= horizonYears; t++) {
    const year = startYear + t;
    const age = Number((currentAge + t).toFixed(1));

    const targetSpend = computeTargetSpendAtAge({
      age,
      baseAnnualSpendGbp,
      nonDiscretionarySpendGbp,
      taperStartAge,
      discretionaryTaperPct,
      discretionaryFloorPct,
    });

    // External income/expenses active in this calendar year
    let netExternal = 0;
    for (const ev of cashflowEvents) {
      const fromY = Number(ev.start_year ?? ev.startYear ?? startYear);
      const toY = Number(ev.end_year ?? ev.endYear ?? fromY);
      if (year >= fromY && year <= toY) {
        const amt = Number(ev.amount_gbp ?? ev.amount ?? 0);
        if (ev.type === "expense") {
          netExternal -= Math.abs(amt);
        } else {
          netExternal += amt;
        }
      }
    }

    const netDrawNeeded = Math.max(0, targetSpend - netExternal);
    const surplus = Math.max(0, netExternal - targetSpend);

    let drawdown = 0;

    if (surplus > 0) {
      wcBalance += surplus;
    } else if (netDrawNeeded > 0) {
      if (age < pensionAccessAge) {
        // Pre-SIPP bridge: only Working Capital can fund spending
        wcBalance -= netDrawNeeded;
        drawdown = netDrawNeeded;
        if (wcBalance < -0.01) {
          bridgeShortfall = true;
        }
      } else {
        // Post-SIPP access: draw Working Capital first, then Pension (grossed up for tax)
        const fromWc = Math.min(Math.max(0, wcBalance), netDrawNeeded);
        wcBalance -= fromWc;
        const remainingNet = netDrawNeeded - fromWc;
        let grossFromPension = 0;
        if (remainingNet > 0) {
          grossFromPension = remainingNet / netPensionKeepFactor;
          pensionBalance -= grossFromPension;
        }
        drawdown = fromWc + grossFromPension;
      }
    }

    // Compound positive balances (negative balances represent deficit, do not compound upward)
    if (wcBalance > 0) wcBalance *= growthFactor;
    if (pensionBalance > 0) pensionBalance *= growthFactor;

    const totalBalance = wcBalance + pensionBalance;
    years.push({
      year,
      age,
      targetSpend: Number(targetSpend.toFixed(2)),
      wcBalance: Number(wcBalance.toFixed(2)),
      pensionBalance: Number(pensionBalance.toFixed(2)),
      totalBalance: Number(totalBalance.toFixed(2)),
      drawdown: Number(drawdown.toFixed(2)),
    });
  }

  const terminalWealth = years.length > 0 ? years[years.length - 1].totalBalance : 0;

  return {
    years,
    bridgeShortfall,
    terminalWealth: Number(terminalWealth.toFixed(2)),
  };
}

/**
 * 25-iteration binary search on baseAnnualSpendGbp [0, 500000]
 * respecting BOTH !bridgeShortfall and terminalWealth >= targetTerminalWealth.
 */
export function solveMaxSafeSpend(params, targetTerminalWealth = 0) {
  const totalInitial = (Number(params?.workingCapitalGbp) || 0) + (Number(params?.pensionGbp) || 0);

  let low = 0;
  let high = 500000;

  for (let i = 0; i < 25; i++) {
    const mid = (low + high) / 2;
    const res = projectRunway({ ...params, baseAnnualSpendGbp: mid });
    const feasible = !res.bridgeShortfall && res.terminalWealth >= targetTerminalWealth;
    if (feasible) {
      low = mid;
    } else {
      high = mid;
    }
  }

  // Probe slightly above the converged spend to identify the binding constraint
  const probe = projectRunway({ ...params, baseAnnualSpendGbp: low + 250 });
  const bindingConstraint = probe.bridgeShortfall ? "bridge" : "lifetime";

  const maxAnnualSpendGbp = Number(low.toFixed(2));
  const maxMonthlySpendGbp = Number((low / 12).toFixed(2));
  const initialWithdrawalRatePct =
    totalInitial > 0 ? Number(((low / totalInitial) * 100).toFixed(2)) : 0;

  return {
    maxAnnualSpendGbp,
    maxMonthlySpendGbp,
    initialWithdrawalRatePct,
    bindingConstraint,
  };
}
