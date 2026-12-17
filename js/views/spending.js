// Spending Runway View: Interactive Sliders, Two-Horizon Solver, Stacked Area Chart, Cashflow Events
import { showToast, supabase } from "../supabaseClient.js";
import { projectRunway, solveMaxSafeSpend } from "../engines/spending.js";
import { escapeHtml, formatGBP, formatPct } from "../utils/formatters.js";

export async function renderSpendingView(root, ctx) {
  const isAdmin = ctx.profile?.role === "admin";
  let chartInstance = null;
  let rafPending = false;

  const [holdRes, scenRes] = await Promise.all([
    supabase.from("v_current_holdings").select("pot_group, include_in_spending_pool, asset_class, market_value_gbp"),
    supabase.from("spending_scenarios").select("*").order("is_default", { ascending: false }).limit(1),
  ]);

  if (holdRes.error) throw holdRes.error;
  const holdings = holdRes.data || [];

  const workingCapitalGbp = holdings
    .filter((h) => h.pot_group === "working_capital" && h.include_in_spending_pool !== false && h.asset_class !== "P")
    .reduce((s, h) => s + (Number(h.market_value_gbp) || 0), 0);

  const pensionGbp = holdings
    .filter((h) => h.pot_group === "pension" && h.include_in_spending_pool !== false && h.asset_class !== "P")
    .reduce((s, h) => s + (Number(h.market_value_gbp) || 0), 0);

  const saved = scenRes.data?.[0];
  const state = {
    id: saved?.id || null,
    name: saved?.name || "Base Case",
    currentAge: Number(saved?.current_age ?? 48),
    pensionAccessAge: Number(saved?.pension_access_age ?? 58),
    horizonYears: Number(saved?.horizon_years ?? 42),
    realReturnPct: Number(saved?.expected_real_return_pct ?? 3.5),
    baseAnnualSpendGbp: Number(saved?.base_annual_spend_gbp ?? 60000),
    nonDiscretionarySpendGbp: Number(saved?.non_discretionary_spend_gbp ?? 40000),
    taperStartAge: Number(saved?.taper_start_age ?? 65),
    discretionaryTaperPct: Number(saved?.discretionary_taper_pct ?? 1.5),
    discretionaryFloorPct: Number(saved?.discretionary_floor_pct ?? 50),
    pensionTaxRatePct: Number(saved?.pension_tax_rate_pct ?? 15),
    cashflowEvents: Array.isArray(saved?.cashflow_events) ? structuredClone(saved.cashflow_events) : [],
  };

  function getEngineParams() {
    return {
      workingCapitalGbp,
      pensionGbp,
      currentAge: state.currentAge,
      pensionAccessAge: state.pensionAccessAge,
      horizonYears: state.horizonYears,
      realReturnPct: state.realReturnPct,
      baseAnnualSpendGbp: state.baseAnnualSpendGbp,
      nonDiscretionarySpendGbp: state.nonDiscretionarySpendGbp,
      taperStartAge: state.taperStartAge,
      discretionaryTaperPct: state.discretionaryTaperPct,
      discretionaryFloorPct: state.discretionaryFloorPct,
      pensionTaxRatePct: state.pensionTaxRatePct,
      cashflowEvents: state.cashflowEvents,
    };
  }

  function updateSimulation() {
    const params = getEngineParams();
    const runway = projectRunway(params);
    const safe = solveMaxSafeSpend(params, 0);

    root.querySelector("#kpi-safe-monthly").textContent = formatGBP(safe.maxMonthlySpendGbp, true);
    root.querySelector("#kpi-safe-annual").textContent = formatGBP(safe.maxAnnualSpendGbp, true);
    root.querySelector("#kpi-iwr").textContent = `Initial withdrawal rate: ${formatPct(safe.initialWithdrawalRatePct)}`;

    const bridgeEl = root.querySelector("#kpi-bridge");
    bridgeEl.textContent = runway.bridgeShortfall ? "Shortfall" : "Funded";
    bridgeEl.className = `kpi-value ${runway.bridgeShortfall ? "text-negative" : "text-positive"}`;

    root.querySelector("#kpi-constraint").textContent =
      safe.bindingConstraint === "bridge"
        ? "Constrained by Working Capital bridge"
        : "Constrained by lifetime runway";

    const termEl = root.querySelector("#kpi-terminal");
    termEl.textContent = formatGBP(runway.terminalWealth, true);
    termEl.className = `kpi-value ${runway.terminalWealth < 0 ? "text-negative" : "text-positive"}`;

    root.querySelector("#lbl-spend").textContent = formatGBP(state.baseAnnualSpendGbp, true);
    root.querySelector("#lbl-return").textContent = formatPct(state.realReturnPct, 2);
    root.querySelector("#lbl-horizon").textContent = `${state.horizonYears} yrs (to age ${Math.round(state.currentAge + state.horizonYears)})`;

    const labels = runway.years.map((y) => `${y.year} (${Math.floor(y.age)})`);
    const wcSeries = runway.years.map((y) => Math.max(0, y.wcBalance));
    const penSeries = runway.years.map((y) => Math.max(0, y.pensionBalance));

    if (!chartInstance) {
      const ctx2d = root.querySelector("#runway-chart");
      chartInstance = new window.Chart(ctx2d, {
        type: "line",
        data: {
          labels,
          datasets: [
            {
              label: "Working Capital",
              data: wcSeries,
              fill: true,
              backgroundColor: "rgba(16, 185, 129, 0.25)",
              borderColor: "#10b981",
              pointRadius: 0,
              tension: 0.2,
              stack: "wealth",
            },
            {
              label: "Pensions",
              data: penSeries,
              fill: true,
              backgroundColor: "rgba(56, 189, 248, 0.25)",
              borderColor: "#38bdf8",
              pointRadius: 0,
              tension: 0.2,
              stack: "wealth",
            },
          ],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          animation: false,
          interaction: { mode: "index", intersect: false },
          scales: {
            x: { ticks: { color: "#94a3b8", maxTicksLimit: 10 }, grid: { color: "rgba(148,163,184,0.08)" } },
            y: {
              stacked: true,
              ticks: { color: "#94a3b8", callback: (v) => formatGBP(v, true) },
              grid: { color: "rgba(148,163,184,0.08)" },
            },
          },
          plugins: {
            legend: { labels: { color: "#94a3b8" } },
            tooltip: {
              callbacks: {
                label: (item) => `${item.dataset.label}: ${formatGBP(item.raw, true)}`,
              },
            },
          },
        },
      });
    } else {
      chartInstance.data.labels = labels;
      chartInstance.data.datasets[0].data = wcSeries;
      chartInstance.data.datasets[1].data = penSeries;
      chartInstance.update("none");
    }
  }

  function scheduleUpdate() {
    if (rafPending) return;
    rafPending = true;
    requestAnimationFrame(() => {
      rafPending = false;
      updateSimulation();
    });
  }

  function renderEventsList() {
    const tbody = root.querySelector("#events-tbody");
    if (!tbody) return;
    if (state.cashflowEvents.length === 0) {
      tbody.innerHTML = `<tr><td colspan="5" class="empty-state">No external cashflow events configured (e.g. State Pension, B2L net income, mortgage payoff).</td></tr>`;
      return;
    }
    tbody.innerHTML = state.cashflowEvents
      .map(
        (ev, idx) => `
        <tr data-idx="${idx}">
          <td>
            <input class="input ev-edit-label" type="text" value="${escapeHtml(ev.label || "")}" style="width:100%;min-width:160px;" aria-label="Event label" />
          </td>
          <td>
            <select class="select ev-edit-type" aria-label="Event type">
              <option value="income" ${ev.type !== "expense" ? "selected" : ""}>Income</option>
              <option value="expense" ${ev.type === "expense" ? "selected" : ""}>Expense</option>
            </select>
          </td>
          <td>
            <div style="display:flex;align-items:center;gap:6px;">
              <input class="input mono ev-edit-start" type="number" value="${escapeHtml(ev.start_year)}" style="width:88px;" aria-label="Start year" />
              <span class="text-muted">–</span>
              <input class="input mono ev-edit-end" type="number" value="${escapeHtml(ev.end_year)}" style="width:88px;" aria-label="End year" />
            </div>
          </td>
          <td class="text-right">
            <input class="input mono text-right ev-edit-amount" type="number" step="100" value="${escapeHtml(ev.amount_gbp)}" style="width:120px;" aria-label="Annual amount GBP" />
          </td>
          <td class="text-right">
            <button type="button" class="btn btn-ghost btn-sm remove-ev-btn" data-idx="${idx}">Remove</button>
          </td>
        </tr>`
      )
      .join("");

    tbody.querySelectorAll("tr[data-idx]").forEach((tr) => {
      const idx = Number(tr.dataset.idx);
      tr.querySelector(".ev-edit-label")?.addEventListener("input", (e) => {
        state.cashflowEvents[idx].label = e.target.value;
      });
      tr.querySelector(".ev-edit-type")?.addEventListener("change", (e) => {
        state.cashflowEvents[idx].type = e.target.value;
        scheduleUpdate();
      });
      tr.querySelector(".ev-edit-start")?.addEventListener("input", (e) => {
        state.cashflowEvents[idx].start_year = Number(e.target.value) || 0;
        scheduleUpdate();
      });
      tr.querySelector(".ev-edit-end")?.addEventListener("input", (e) => {
        state.cashflowEvents[idx].end_year = Number(e.target.value) || 0;
        scheduleUpdate();
      });
      tr.querySelector(".ev-edit-amount")?.addEventListener("input", (e) => {
        state.cashflowEvents[idx].amount_gbp = Number(e.target.value) || 0;
        scheduleUpdate();
      });
    });

    tbody.querySelectorAll(".remove-ev-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.cashflowEvents.splice(Number(btn.dataset.idx), 1);
        renderEventsList();
        scheduleUpdate();
      });
    });
  }

  root.innerHTML = `
    <div class="page-header">
      <div>
        <h1 class="page-title">Sustainable Spending Runway</h1>
        <p class="page-subtitle">Working Capital: ${escapeHtml(formatGBP(workingCapitalGbp, true))} · Pensions: ${escapeHtml(formatGBP(pensionGbp, true))} (access age ${state.pensionAccessAge})</p>
      </div>
      <div class="toolbar">
        <button id="apply-safe-btn" class="btn btn-secondary btn-sm">Set Spend to Max Safe</button>
        ${isAdmin ? `<button id="save-scenario-btn" class="btn btn-primary btn-sm">Save Scenario</button>` : ""}
      </div>
    </div>

    <div class="kpi-grid">
      <div class="card">
        <div class="kpi-label">Safe Monthly Spend</div>
        <div id="kpi-safe-monthly" class="kpi-value text-positive">—</div>
        <div id="kpi-iwr" class="kpi-sub"></div>
      </div>
      <div class="card">
        <div class="kpi-label">Safe Annual Spend</div>
        <div id="kpi-safe-annual" class="kpi-value">—</div>
        <div id="kpi-constraint" class="kpi-sub"></div>
      </div>
      <div class="card">
        <div class="kpi-label">Bridge Status (to Age ${state.pensionAccessAge})</div>
        <div id="kpi-bridge" class="kpi-value">—</div>
        <div class="kpi-sub">Pre-SIPP Working Capital check</div>
      </div>
      <div class="card">
        <div class="kpi-label">Terminal Wealth</div>
        <div id="kpi-terminal" class="kpi-value">—</div>
        <div class="kpi-sub">At current slider spend (real terms)</div>
      </div>
    </div>

    <div class="two-col">
      <div class="card">
        <div class="card-header">
          <h2 class="card-title">Projected Real Wealth Runway</h2>
        </div>
        <div class="chart-container-lg">
          <canvas id="runway-chart"></canvas>
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <h2 class="card-title">Scenario Controls</h2>
        </div>
        <div class="slider-group">
          <div class="slider-header"><span>Base Annual Spend</span><strong id="lbl-spend" class="mono"></strong></div>
          <input id="sl-spend" type="range" min="15000" max="200000" step="1000" value="${state.baseAnnualSpendGbp}" />
        </div>
        <div class="slider-group">
          <div class="slider-header"><span>Expected Real Return</span><strong id="lbl-return" class="mono"></strong></div>
          <input id="sl-return" type="range" min="0" max="7" step="0.1" value="${state.realReturnPct}" />
        </div>
        <div class="slider-group">
          <div class="slider-header"><span>Horizon Years</span><strong id="lbl-horizon" class="mono"></strong></div>
          <input id="sl-horizon" type="range" min="10" max="60" step="1" value="${state.horizonYears}" />
        </div>
        <div class="field-row" style="margin-top:14px;">
          <div class="field">
            <label for="in-pen-tax">Pension Tax Haircut (%)</label>
            <input id="in-pen-tax" class="input mono" type="number" min="0" max="45" step="0.5" value="${state.pensionTaxRatePct}" />
          </div>
          <div class="field">
            <label for="in-taper">Age-65 Taper (%/yr)</label>
            <input id="in-taper" class="input mono" type="number" min="0" max="5" step="0.25" value="${state.discretionaryTaperPct}" />
          </div>
        </div>
        <div class="field-row">
          <div class="field">
            <label for="in-non-disc">Non-Discretionary (£/yr)</label>
            <input id="in-non-disc" class="input mono" type="number" min="0" max="200000" step="1000" value="${state.nonDiscretionarySpendGbp}" />
          </div>
          <div class="field">
            <label for="in-pen-age">SIPP Access Age</label>
            <input id="in-pen-age" class="input mono" type="number" min="55" max="70" step="1" value="${state.pensionAccessAge}" />
          </div>
        </div>
      </div>
    </div>

    <div class="card">
      <div class="card-header">
        <h2 class="card-title">External Cashflow Events</h2>
      </div>
      <form id="add-event-form" class="filter-bar" style="align-items:flex-end;">
        <input id="ev-label" class="input" type="text" placeholder="Label (e.g. State Pension)" required />
        <select id="ev-type" class="select">
          <option value="income">Income</option>
          <option value="expense">Expense</option>
        </select>
        <input id="ev-start" class="input mono" type="number" placeholder="Start Yr" value="${new Date().getFullYear()}" style="width:105px;" required />
        <input id="ev-end" class="input mono" type="number" placeholder="End Yr" value="${new Date().getFullYear() + 20}" style="width:105px;" required />
        <input id="ev-amount" class="input mono" type="number" placeholder="£ / year" step="100" style="width:130px;" required />
        <button type="submit" class="btn btn-secondary btn-sm">+ Add Event</button>
      </form>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Event</th>
              <th>Type</th>
              <th>Years</th>
              <th class="text-right">Annual Amount</th>
              <th></th>
            </tr>
          </thead>
          <tbody id="events-tbody"></tbody>
        </table>
      </div>
    </div>
  `;

  root.querySelector("#sl-spend").addEventListener("input", (e) => {
    state.baseAnnualSpendGbp = Number(e.target.value);
    scheduleUpdate();
  });
  root.querySelector("#sl-return").addEventListener("input", (e) => {
    state.realReturnPct = Number(e.target.value);
    scheduleUpdate();
  });
  root.querySelector("#sl-horizon").addEventListener("input", (e) => {
    state.horizonYears = Number(e.target.value);
    scheduleUpdate();
  });
  root.querySelector("#in-pen-tax").addEventListener("input", (e) => {
    state.pensionTaxRatePct = Number(e.target.value) || 0;
    scheduleUpdate();
  });
  root.querySelector("#in-taper").addEventListener("input", (e) => {
    state.discretionaryTaperPct = Number(e.target.value) || 0;
    scheduleUpdate();
  });
  root.querySelector("#in-non-disc").addEventListener("input", (e) => {
    state.nonDiscretionarySpendGbp = Number(e.target.value) || 0;
    scheduleUpdate();
  });
  root.querySelector("#in-pen-age").addEventListener("input", (e) => {
    state.pensionAccessAge = Number(e.target.value) || 58;
    scheduleUpdate();
  });

  root.querySelector("#apply-safe-btn").addEventListener("click", () => {
    const safe = solveMaxSafeSpend(getEngineParams(), 0);
    state.baseAnnualSpendGbp = Math.round(safe.maxAnnualSpendGbp / 500) * 500;
    root.querySelector("#sl-spend").value = state.baseAnnualSpendGbp;
    scheduleUpdate();
  });

  root.querySelector("#add-event-form").addEventListener("submit", (e) => {
    e.preventDefault();
    state.cashflowEvents.push({
      label: root.querySelector("#ev-label").value.trim(),
      type: root.querySelector("#ev-type").value,
      start_year: Number(root.querySelector("#ev-start").value),
      end_year: Number(root.querySelector("#ev-end").value),
      amount_gbp: Number(root.querySelector("#ev-amount").value),
    });
    root.querySelector("#ev-label").value = "";
    root.querySelector("#ev-amount").value = "";
    renderEventsList();
    scheduleUpdate();
  });

  root.querySelector("#save-scenario-btn")?.addEventListener("click", async () => {
    const payload = {
      name: state.name,
      is_default: true,
      current_age: state.currentAge,
      pension_access_age: state.pensionAccessAge,
      horizon_years: state.horizonYears,
      expected_real_return_pct: state.realReturnPct,
      base_annual_spend_gbp: state.baseAnnualSpendGbp,
      non_discretionary_spend_gbp: state.nonDiscretionarySpendGbp,
      taper_start_age: state.taperStartAge,
      discretionary_taper_pct: state.discretionaryTaperPct,
      discretionary_floor_pct: state.discretionaryFloorPct,
      pension_tax_rate_pct: state.pensionTaxRatePct,
      cashflow_events: state.cashflowEvents,
      updated_at: new Date().toISOString(),
    };

    const query = state.id
      ? supabase.from("spending_scenarios").update(payload).eq("id", state.id).select("id").single()
      : supabase.from("spending_scenarios").insert(payload).select("id").single();

    const { data, error } = await query;
    if (error) {
      showToast(error.message, "error");
      return;
    }
    state.id = data?.id || state.id;
    showToast("Scenario saved", "success");
  });

  renderEventsList();
  updateSimulation();

  return () => {
    if (chartInstance) chartInstance.destroy();
  };
}
