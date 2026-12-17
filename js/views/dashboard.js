// Dashboard View: Net Worth, Daily Change, Price Freshness, Pot Cards, Asset Class Donut
import { showToast, supabase, triggerMarketPriceSync } from "../supabaseClient.js";
import {
  ASSET_CLASS_LABELS,
  escapeHtml,
  formatGBP,
  formatRelativeMinutes,
  formatSignedGBP,
  formatSignedPct,
} from "../utils/formatters.js";

export async function renderDashboardView(root, ctx) {
  let chartInstance = null;

  async function loadAndRender() {
    const { data: holdings, error } = await supabase
      .from("v_current_holdings")
      .select("*");

    if (error) throw error;
    const rows = holdings || [];

    const totalNetWorth = rows.reduce((s, r) => s + (Number(r.market_value_gbp) || 0), 0);
    const totalDailyChange = rows.reduce((s, r) => s + (Number(r.daily_change_gbp) || 0), 0);
    const prevValue = totalNetWorth - totalDailyChange;
    const dailyPct = prevValue !== 0 ? (totalDailyChange / prevValue) * 100 : 0;

    // Latest price timestamp across priced instruments
    const latestPriceAt = rows
      .map((r) => r.last_price_at)
      .filter(Boolean)
      .sort()
      .pop();

    // Group by Pot
    const potMap = new Map();
    for (const r of rows) {
      const key = r.pot_id;
      if (!potMap.has(key)) {
        potMap.set(key, {
          name: r.pot_name,
          pot_group: r.pot_group,
          value: 0,
          daily: 0,
          count: 0,
        });
      }
      const p = potMap.get(key);
      p.value += Number(r.market_value_gbp) || 0;
      p.daily += Number(r.daily_change_gbp) || 0;
      p.count += 1;
    }

    // Group by Asset Class (positive values for donut)
    const classTotals = { E: 0, T: 0, C: 0, P: 0 };
    for (const r of rows) {
      if (classTotals[r.asset_class] !== undefined) {
        classTotals[r.asset_class] += Number(r.market_value_gbp) || 0;
      }
    }

    const canRefresh = ["admin", "household_viewer"].includes(ctx.profile?.role);
    const dailyClass = totalDailyChange >= 0 ? "text-positive" : "text-negative";

    root.innerHTML = `
      <div class="page-header">
        <div>
          <h1 class="page-title">Portfolio Dashboard</h1>
          <p class="page-subtitle">Consolidated family holdings valued in GBP</p>
        </div>
        <div class="toolbar">
          <span class="badge badge-info">Prices: ${escapeHtml(formatRelativeMinutes(latestPriceAt))}</span>
          ${canRefresh ? `<button id="refresh-prices-btn" class="btn btn-secondary btn-sm">Refresh Prices</button>` : ""}
        </div>
      </div>

      <div class="kpi-grid">
        <div class="card">
          <div class="kpi-label">Total Net Worth</div>
          <div class="kpi-value">${escapeHtml(formatGBP(totalNetWorth, true))}</div>
          <div class="kpi-sub">${rows.length} active positions</div>
        </div>
        <div class="card">
          <div class="kpi-label">Daily Change</div>
          <div class="kpi-value ${dailyClass}">${escapeHtml(formatSignedGBP(totalDailyChange, true))}</div>
          <div class="kpi-sub ${dailyClass}">${escapeHtml(formatSignedPct(dailyPct))} today</div>
        </div>
        <div class="card">
          <div class="kpi-label">Equities &amp; Fixed Income</div>
          <div class="kpi-value">${escapeHtml(formatGBP(classTotals.E + classTotals.T, true))}</div>
          <div class="kpi-sub">Eq ${escapeHtml(formatGBP(classTotals.E, true))} · FI ${escapeHtml(formatGBP(classTotals.T, true))}</div>
        </div>
        <div class="card">
          <div class="kpi-label">Cash &amp; Property Equity</div>
          <div class="kpi-value">${escapeHtml(formatGBP(classTotals.C + classTotals.P, true))}</div>
          <div class="kpi-sub">Cash ${escapeHtml(formatGBP(classTotals.C, true))} · Prop ${escapeHtml(formatGBP(classTotals.P, true))}</div>
        </div>
      </div>

      <div class="two-col">
        <div class="card">
          <div class="card-header">
            <h2 class="card-title">Pot Summary</h2>
          </div>
          ${
            potMap.size === 0
              ? `<div class="empty-state">No holdings visible for your account yet.</div>`
              : `<div class="kpi-grid" style="margin-bottom:0;">
                  ${Array.from(potMap.values())
                    .sort((a, b) => b.value - a.value)
                    .map((p) => {
                      const cls = p.daily >= 0 ? "text-positive" : "text-negative";
                      return `
                        <div class="card" style="background:var(--bg-input);padding:16px;">
                          <div class="kpi-label">${escapeHtml(p.name)}</div>
                          <div class="kpi-value" style="font-size:20px;">${escapeHtml(formatGBP(p.value, true))}</div>
                          <div class="kpi-sub"><span class="${cls}">${escapeHtml(formatSignedGBP(p.daily, true))}</span> · ${p.count} items</div>
                        </div>`;
                    })
                    .join("")}
                </div>`
          }
        </div>

        <div class="card">
          <div class="card-header">
            <h2 class="card-title">Asset Class Breakdown</h2>
          </div>
          <div class="chart-container">
            <canvas id="asset-donut-chart"></canvas>
          </div>
        </div>
      </div>
    `;

    // Render Chart.js Donut
    const canvas = root.querySelector("#asset-donut-chart");
    if (chartInstance) chartInstance.destroy();
    const chartData = ["E", "T", "C", "P"].map((k) => Math.max(0, classTotals[k]));
    chartInstance = new window.Chart(canvas, {
      type: "doughnut",
      data: {
        labels: ["E", "T", "C", "P"].map((k) => ASSET_CLASS_LABELS[k]),
        datasets: [
          {
            data: chartData,
            backgroundColor: ["#38bdf8", "#818cf8", "#10b981", "#f59e0b"],
            borderColor: "#111827",
            borderWidth: 2,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        cutout: "65%",
        plugins: {
          legend: {
            position: "bottom",
            labels: { color: "#94a3b8", padding: 14, boxWidth: 12 },
          },
          tooltip: {
            callbacks: {
              label: (item) => `${item.label}: ${formatGBP(item.raw, true)}`,
            },
          },
        },
      },
    });

    // Manual refresh handler
    root.querySelector("#refresh-prices-btn")?.addEventListener("click", async (e) => {
      const btn = e.currentTarget;
      btn.disabled = true;
      btn.textContent = "Refreshing…";
      try {
        const res = await triggerMarketPriceSync(false);
        showToast(
          `Updated ${res.updated_count} prices (${res.skipped_count} skipped, ${res.errors?.length || 0} warnings)`,
          "success"
        );
        await loadAndRender();
      } catch (err) {
        showToast(err.message, "error");
        btn.disabled = false;
        btn.textContent = "Refresh Prices";
      }
    });
  }

  await loadAndRender();

  return () => {
    if (chartInstance) chartInstance.destroy();
  };
}
