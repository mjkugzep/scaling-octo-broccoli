// Rebalance View: Scope Selector, Target vs Actual Drift Bars, Wrapper-Aware Trade Tickets
import { supabase } from "../supabaseClient.js";
import { calculateAllocation, generateWrapperAwareTrades } from "../engines/rebalance.js";
import {
  ASSET_CLASS_LABELS,
  escapeHtml,
  formatGBP,
  formatPct,
  formatSignedGBP,
  formatSignedPct,
} from "../utils/formatters.js";

const DEFAULT_TARGETS = {
  combined_investable: { target_equity_pct: 60, target_fixed_income_pct: 30, target_cash_pct: 10, drift_tolerance_pct: 2 },
  working_capital: { target_equity_pct: 60, target_fixed_income_pct: 30, target_cash_pct: 10, drift_tolerance_pct: 2 },
  pension: { target_equity_pct: 70, target_fixed_income_pct: 30, target_cash_pct: 0, drift_tolerance_pct: 2 },
};

const BAR_COLORS = { E: "#38bdf8", T: "#818cf8", C: "#10b981" };

export async function renderRebalanceView(root) {
  let scope = "combined_investable";

  const [holdRes, targetRes] = await Promise.all([
    supabase.from("v_current_holdings").select("*"),
    supabase.from("allocation_targets").select("*"),
  ]);

  if (holdRes.error) throw holdRes.error;
  const holdings = holdRes.data || [];
  const targetsByScope = { ...DEFAULT_TARGETS };
  for (const t of targetRes.data || []) {
    targetsByScope[t.scope] = t;
  }

  function render() {
    const target = targetsByScope[scope] || DEFAULT_TARGETS[scope];
    const allocation = calculateAllocation(holdings, target, scope);
    const trades = generateWrapperAwareTrades(holdings, allocation);

    root.innerHTML = `
      <div class="page-header">
        <div>
          <h1 class="page-title">Allocation &amp; Rebalancing</h1>
          <p class="page-subtitle">Investable total: ${escapeHtml(formatGBP(allocation.total_gbp, true))} · Drift tolerance ±${escapeHtml(formatPct(allocation.drift_tolerance_pct, 1))}</p>
        </div>
        <div class="toolbar">
          <button class="btn btn-sm ${scope === "combined_investable" ? "btn-primary" : "btn-secondary"}" data-scope="combined_investable">Combined</button>
          <button class="btn btn-sm ${scope === "working_capital" ? "btn-primary" : "btn-secondary"}" data-scope="working_capital">Working Capital</button>
          <button class="btn btn-sm ${scope === "pension" ? "btn-primary" : "btn-secondary"}" data-scope="pension">Pensions</button>
        </div>
      </div>

      <div class="card" style="margin-bottom:24px;">
        <div class="card-header">
          <h2 class="card-title">Target vs. Actual Split</h2>
        </div>
        ${["E", "T", "C"]
          .map((cls) => {
            const c = allocation.classes[cls];
            const badge = c.out_of_tolerance
              ? `<span class="badge badge-warning">Out of tolerance (${escapeHtml(formatSignedPct(c.drift_pct))})</span>`
              : `<span class="badge badge-positive">On target (${escapeHtml(formatSignedPct(c.drift_pct))})</span>`;
            return `
              <div class="drift-row">
                <div class="drift-meta">
                  <div>
                    <strong>${escapeHtml(ASSET_CLASS_LABELS[cls])}</strong>
                    <span class="text-muted"> · Actual ${escapeHtml(formatPct(c.actual_pct, 1))} vs Target ${escapeHtml(formatPct(c.target_pct, 1))}</span>
                  </div>
                  <div class="mono">
                    ${escapeHtml(formatGBP(c.actual_gbp, true))}
                    <span class="${c.drift_gbp > 0 ? "text-warning" : "text-positive"}" style="margin-left:8px;">(${escapeHtml(formatSignedGBP(c.drift_gbp, true))})</span>
                    <span style="margin-left:8px;">${badge}</span>
                  </div>
                </div>
                <div class="progress-track">
                  <div class="progress-fill" style="width:${Math.min(100, Math.max(0, c.actual_pct))}%;background:${BAR_COLORS[cls]};"></div>
                  <div class="progress-target-marker" style="left:${Math.min(100, Math.max(0, c.target_pct))}%;" title="Target ${c.target_pct}%"></div>
                </div>
              </div>`;
          })
          .join("")}
      </div>

      <div class="card">
        <div class="card-header">
          <h2 class="card-title">Wrapper-Aware Trade Ticket</h2>
          <span class="badge badge-info">Priority: ISA → SIPP → GIA</span>
        </div>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Wrapper</th>
                <th>Broker</th>
                <th>Holder</th>
                <th>Action</th>
                <th>Asset Class</th>
                <th class="text-right">Amount (GBP)</th>
                <th>Tax Note</th>
              </tr>
            </thead>
            <tbody>
              ${
                trades.length === 0
                  ? `<tr><td colspan="7" class="empty-state">Portfolio is balanced within threshold — no trades required.</td></tr>`
                  : trades
                      .map(
                        (t) => `
                        <tr>
                          <td><span class="badge badge-info">${escapeHtml(t.wrapper)}</span></td>
                          <td>${escapeHtml(t.broker)}</td>
                          <td>${escapeHtml(t.holder_code)}</td>
                          <td><span class="badge ${t.action === "SELL" ? "badge-negative" : "badge-positive"}">${escapeHtml(t.action)}</span></td>
                          <td>${escapeHtml(ASSET_CLASS_LABELS[t.asset_class] || t.asset_class)}</td>
                          <td class="text-right mono"><strong>${escapeHtml(formatGBP(t.amount_gbp, true))}</strong></td>
                          <td>${
                            t.wrapper === "GIA"
                              ? `<span class="badge badge-warning">${escapeHtml(t.tax_note)}</span>`
                              : `<span class="text-muted">${escapeHtml(t.tax_note)}</span>`
                          }</td>
                        </tr>`
                      )
                      .join("")
              }
            </tbody>
          </table>
        </div>
      </div>
    `;

    root.querySelectorAll("[data-scope]").forEach((btn) => {
      btn.addEventListener("click", () => {
        scope = btn.dataset.scope;
        render();
      });
    });
  }

  render();
}
