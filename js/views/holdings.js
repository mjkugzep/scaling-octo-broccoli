// Holdings View: Filterable Table, Override/Stale Badges, Admin Override Modal, CSV Export
import { openModal, showToast, supabase } from "../supabaseClient.js";
import {
  ASSET_CLASS_LABELS,
  escapeHtml,
  exportRowsToCsv,
  formatDateTime,
  formatGBP,
  formatSignedGBP,
  isPriceStale,
} from "../utils/formatters.js";

export async function renderHoldingsView(root, ctx) {
  const isAdmin = ctx.profile?.role === "admin";
  let allRows = [];
  const filters = { pot: "", broker: "", holder: "", wrapper: "", assetClass: "" };

  async function fetchHoldings() {
    const { data, error } = await supabase
      .from("v_current_holdings")
      .select("*")
      .order("market_value_gbp", { ascending: false });
    if (error) throw error;
    allRows = data || [];
  }

  function getFiltered() {
    return allRows.filter((r) => {
      if (filters.pot && r.pot_name !== filters.pot) return false;
      if (filters.broker && r.broker !== filters.broker) return false;
      if (filters.holder && r.holder_code !== filters.holder) return false;
      if (filters.wrapper && r.wrapper !== filters.wrapper) return false;
      if (filters.assetClass && r.asset_class !== filters.assetClass) return false;
      return true;
    });
  }

  function uniqueValues(key) {
    return Array.from(new Set(allRows.map((r) => r[key]).filter(Boolean))).sort();
  }

  function openOverrideModal(row) {
    const isManual = row.pricing_cadence === "MANUAL";
    const modalTitle = isManual ? "Update Manual Price" : "Manual Price Override";
    const priceLabel = isManual
      ? "New Price (GBP)"
      : "Override Price (GBP) — leave blank to clear override";

    openModal(
      `
      <h2 class="card-title" style="font-size:18px;margin-bottom:6px;">${modalTitle}</h2>
      <p class="page-subtitle" style="margin-bottom:16px;">${escapeHtml(row.instrument_name)} (${escapeHtml(row.ticker)})</p>
      <form id="override-form">
        <div class="field">
          <label for="ov-price">${priceLabel}</label>
          <input id="ov-price" class="input mono" type="number" step="0.000001" value="${row.is_override_active ? row.effective_price_gbp : ""}" placeholder="e.g. 1.0125" ${isManual ? "required" : ""} />
        </div>
        <div class="field">
          <label for="ov-reason">One-line commentary (required when setting a price)</label>
          <input id="ov-reason" class="input" type="text" maxlength="200" value="${escapeHtml(row.manual_override_reason || "")}" placeholder="e.g. Zoopla estimate Apr 2026 / Fixed-term maturity balance" />
        </div>
        <div class="toolbar" style="justify-content:flex-end;margin-top:16px;">
          <button type="button" id="ov-cancel" class="btn btn-ghost">Cancel</button>
          <button type="submit" class="btn btn-primary">${isManual ? "Save Price" : "Save Override"}</button>
        </div>
      </form>
      <div class="valuation-history">
        <h3 class="valuation-history-title">Recent Valuation History</h3>
        <div id="ov-history-body" class="text-muted" style="font-size:12px;">Loading history…</div>
      </div>`,
      (modalEl, close) => {
        modalEl.querySelector("#ov-cancel").addEventListener("click", close);

        // Load last 5 manual valuation history rows
        (async () => {
          const historyEl = modalEl.querySelector("#ov-history-body");
          const { data: hist, error: histErr } = await supabase
            .from("manual_valuation_history")
            .select("old_price_gbp, new_price_gbp, commentary, changed_at")
            .eq("instrument_id", row.instrument_id)
            .order("changed_at", { ascending: false })
            .limit(5);

          if (!historyEl) return;
          if (histErr) {
            historyEl.textContent = "Could not load history.";
            return;
          }
          if (!hist || hist.length === 0) {
            historyEl.textContent = "No manual price changes recorded yet.";
            return;
          }
          historyEl.innerHTML = `<ul class="valuation-history-list">${hist
            .map((h) => {
              const oldStr = h.old_price_gbp !== null ? formatGBP(h.old_price_gbp) : "—";
              const newStr = h.new_price_gbp !== null ? formatGBP(h.new_price_gbp) : "Cleared";
              return `
                <li class="valuation-history-item">
                  <div class="valuation-history-meta">
                    <span class="mono"><strong>${escapeHtml(oldStr)} → ${escapeHtml(newStr)}</strong></span>
                    <span class="text-muted">${escapeHtml(formatDateTime(h.changed_at))}</span>
                  </div>
                  <div>${escapeHtml(h.commentary || "")}</div>
                </li>`;
            })
            .join("")}</ul>`;
        })();

        modalEl.querySelector("#override-form").addEventListener("submit", async (e) => {
          e.preventDefault();
          const rawVal = modalEl.querySelector("#ov-price").value.trim();
          const reason = modalEl.querySelector("#ov-reason").value.trim();

          if (rawVal && !reason) {
            showToast("Please enter a one-line commentary for this price change.", "error");
            modalEl.querySelector("#ov-reason").focus();
            return;
          }

          const updatePayload = rawVal
            ? {
                manual_price_override: Number(rawVal),
                manual_override_reason: reason,
                manual_override_at: new Date().toISOString(),
              }
            : {
                manual_price_override: null,
                manual_override_reason: reason || "Manual override cleared",
                manual_override_at: new Date().toISOString(),
              };

          const { error } = await supabase
            .from("instruments")
            .update(updatePayload)
            .eq("id", row.instrument_id);

          if (error) {
            showToast(error.message, "error");
            return;
          }
          showToast(rawVal ? "Price updated & logged" : "Price override cleared & logged", "success");
          close();
          await fetchHoldings();
          render();
        });
      }
    );
  }

  function render() {
    const rows = getFiltered();
    const filteredTotal = rows.reduce((s, r) => s + (Number(r.market_value_gbp) || 0), 0);

    const selectHtml = (id, label, key, selected) => `
      <select id="${id}" class="select" aria-label="${label}">
        <option value="">All ${label}</option>
        ${uniqueValues(key)
          .map((v) => `<option value="${escapeHtml(v)}" ${v === selected ? "selected" : ""}>${escapeHtml(v)}</option>`)
          .join("")}
      </select>`;

    root.innerHTML = `
      <div class="page-header">
        <div>
          <h1 class="page-title">Holdings</h1>
          <p class="page-subtitle">${rows.length} positions · Subtotal ${escapeHtml(formatGBP(filteredTotal, true))}</p>
        </div>
        <div class="toolbar">
          <button id="export-holdings-csv" class="btn btn-secondary btn-sm">Export CSV</button>
        </div>
      </div>

      <div class="card">
        <div class="filter-bar">
          ${selectHtml("f-pot", "Pots", "pot_name", filters.pot)}
          ${selectHtml("f-broker", "Brokers", "broker", filters.broker)}
          ${selectHtml("f-holder", "Holders", "holder_code", filters.holder)}
          ${selectHtml("f-wrapper", "Wrappers", "wrapper", filters.wrapper)}
          <select id="f-class" class="select" aria-label="Asset Classes">
            <option value="">All Asset Classes</option>
            ${Object.entries(ASSET_CLASS_LABELS)
              .map(([k, lbl]) => `<option value="${k}" ${k === filters.assetClass ? "selected" : ""}>${k} — ${escapeHtml(lbl)}</option>`)
              .join("")}
          </select>
        </div>

        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Instrument</th>
                <th>Pot</th>
                <th>Broker / Ref</th>
                <th>Holder</th>
                <th>Wrapper</th>
                <th>Class</th>
                <th class="text-right">Quantity</th>
                <th class="text-right">Price (GBP)</th>
                <th class="text-right">Market Value</th>
                <th class="text-right">Daily Change</th>
                <th>Status</th>
                ${isAdmin ? "<th>Action</th>" : ""}
              </tr>
            </thead>
            <tbody>
              ${
                rows.length === 0
                  ? `<tr><td colspan="${isAdmin ? 12 : 11}" class="empty-state">No holdings match the active filters.</td></tr>`
                  : rows
                      .map((r) => {
                        const stale = isPriceStale(r.last_price_at, r.pricing_cadence);
                        const chgCls = Number(r.daily_change_gbp) >= 0 ? "text-positive" : "text-negative";
                        const statusBadge = r.is_override_active
                          ? `<span class="badge badge-warning" title="${escapeHtml(r.manual_override_reason || "Manual override")}">Override</span>`
                          : stale
                          ? `<span class="badge badge-warning" title="Last priced ${escapeHtml(formatDateTime(r.last_price_at))}">Stale</span>`
                          : `<span class="badge badge-positive">${escapeHtml(r.price_source || "OK")}</span>`;

                        return `
                          <tr class="holding-row" data-asset-class="${escapeHtml(r.asset_class || "")}">
                            <td>
                              <strong>${escapeHtml(r.instrument_name)}</strong>
                              <div class="text-muted mono" style="font-size:11px;">${escapeHtml(r.ticker)}</div>
                            </td>
                            <td>${escapeHtml(r.pot_name)}</td>
                            <td>
                              ${escapeHtml(r.broker)}
                              ${r.account_ref ? `<div class="text-muted mono" style="font-size:11px;">${escapeHtml(r.account_ref)}</div>` : ""}
                            </td>
                            <td><span class="badge badge-neutral">${escapeHtml(r.holder_code)}</span></td>
                            <td><span class="badge badge-info">${escapeHtml(r.wrapper)}</span></td>
                            <td><span class="badge badge-asset-${escapeHtml(r.asset_class || "neutral")}" title="${escapeHtml(ASSET_CLASS_LABELS[r.asset_class] || r.asset_class || "")}">${escapeHtml(r.asset_class)}</span></td>
                            <td class="text-right mono">${Number(r.total_quantity).toLocaleString("en-GB", { maximumFractionDigits: 4 })}</td>
                            <td class="text-right mono">${escapeHtml(formatGBP(r.effective_price_gbp))}</td>
                            <td class="text-right mono"><strong>${escapeHtml(formatGBP(r.market_value_gbp, true))}</strong></td>
                            <td class="text-right mono ${chgCls}">${escapeHtml(formatSignedGBP(r.daily_change_gbp, true))}</td>
                            <td>${statusBadge}</td>
                            ${
                              isAdmin
                                ? `<td><button class="btn btn-ghost btn-sm override-btn" data-id="${escapeHtml(r.instrument_id)}">${r.pricing_cadence === "MANUAL" ? "Update Price" : "Override"}</button></td>`
                                : ""
                            }
                          </tr>`;
                      })
                      .join("")
              }
            </tbody>
          </table>
        </div>
      </div>
    `;

    const bindFilter = (id, key) => {
      root.querySelector(`#${id}`)?.addEventListener("change", (e) => {
        filters[key] = e.target.value;
        render();
      });
    };
    bindFilter("f-pot", "pot");
    bindFilter("f-broker", "broker");
    bindFilter("f-holder", "holder");
    bindFilter("f-wrapper", "wrapper");
    bindFilter("f-class", "assetClass");

    root.querySelector("#export-holdings-csv")?.addEventListener("click", () => {
      exportRowsToCsv(
        `holdings-${new Date().toISOString().slice(0, 10)}.csv`,
        [
          { label: "Pot", key: "pot_name" },
          { label: "Broker", key: "broker" },
          { label: "Account Ref", key: "account_ref" },
          { label: "Holder", key: "holder_code" },
          { label: "Wrapper", key: "wrapper" },
          { label: "Ticker", key: "ticker" },
          { label: "Instrument", key: "instrument_name" },
          { label: "Asset Class", key: "asset_class" },
          { label: "Quantity", key: "total_quantity" },
          { label: "Price GBP", key: "effective_price_gbp" },
          { label: "Market Value GBP", key: "market_value_gbp" },
          { label: "Daily Change GBP", key: "daily_change_gbp" },
          { label: "Override Active", key: "is_override_active" },
        ],
        rows
      );
    });

    if (isAdmin) {
      root.querySelectorAll(".override-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
          const row = allRows.find((r) => r.instrument_id === btn.dataset.id);
          if (row) openOverrideModal(row);
        });
      });
    }
  }

  await fetchHoldings();
  render();
}
