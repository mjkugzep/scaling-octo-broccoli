// Ledger View: Chronological Transactions, Export CSV, Admin Add Transaction Modal
import { openModal, showToast, supabase } from "../supabaseClient.js";
import { escapeHtml, exportRowsToCsv, formatGBP } from "../utils/formatters.js";

const OUTFLOW_TYPES = new Set(["SELL", "WITHDRAWAL", "TRANSFER_OUT", "FEE"]);
const TX_TYPES = [
  "BUY",
  "SELL",
  "DEPOSIT",
  "WITHDRAWAL",
  "TRANSFER_IN",
  "TRANSFER_OUT",
  "DIVIDEND",
  "INTEREST",
  "FEE",
  "OPENING_BALANCE",
  "VALUATION_ADJ",
];

export async function renderLedgerView(root, ctx) {
  const isAdmin = ctx.profile?.role === "admin";
  let transactions = [];
  let accounts = [];
  let instruments = [];

  async function loadData() {
    const [txRes, acctRes, instRes] = await Promise.all([
      supabase
        .from("transactions")
        .select("*, accounts(broker, holder_code, wrapper, account_ref), instruments(ticker, name)")
        .order("tx_date", { ascending: false })
        .order("created_at", { ascending: false })
        .limit(500),
      supabase.from("accounts").select("id, broker, holder_code, wrapper, account_ref").eq("is_active", true).order("broker"),
      supabase.from("instruments").select("id, ticker, name").order("ticker"),
    ]);

    if (txRes.error) throw txRes.error;
    transactions = txRes.data || [];
    accounts = acctRes.data || [];
    instruments = instRes.data || [];
  }

  function openAddTransactionModal() {
    const today = new Date().toISOString().slice(0, 10);
    openModal(
      `
      <h2 class="card-title" style="font-size:18px;margin-bottom:6px;">Add Transaction</h2>
      <p class="page-subtitle" style="margin-bottom:16px;">Enter positive quantities for sells/withdrawals/fees — the ledger applies the outflow sign automatically.</p>
      <form id="add-tx-form">
        <div class="field-row">
          <div class="field">
            <label for="tx-date">Date</label>
            <input id="tx-date" class="input" type="date" value="${today}" required />
          </div>
          <div class="field">
            <label for="tx-type">Type</label>
            <select id="tx-type" class="select" required>
              ${TX_TYPES.map((t) => `<option value="${t}">${t}</option>`).join("")}
            </select>
          </div>
        </div>
        <div class="field">
          <label for="tx-account">Account</label>
          <select id="tx-account" class="select" required>
            ${accounts
              .map(
                (a) =>
                  `<option value="${a.id}">${escapeHtml(a.broker)} · ${escapeHtml(a.holder_code)} · ${escapeHtml(a.wrapper)}${a.account_ref ? ` (${escapeHtml(a.account_ref)})` : ""}</option>`
              )
              .join("")}
          </select>
        </div>
        <div class="field">
          <label for="tx-instrument">Instrument</label>
          <select id="tx-instrument" class="select" required>
            ${instruments.map((i) => `<option value="${i.id}">${escapeHtml(i.ticker)} — ${escapeHtml(i.name)}</option>`).join("")}
          </select>
        </div>
        <div class="field-row">
          <div class="field">
            <label for="tx-qty">Quantity</label>
            <input id="tx-qty" class="input mono" type="number" step="0.000001" required />
          </div>
          <div class="field">
            <label for="tx-price">Unit Price (GBP)</label>
            <input id="tx-price" class="input mono" type="number" step="0.000001" value="1" required />
          </div>
          <div class="field">
            <label for="tx-fees">Fees (GBP)</label>
            <input id="tx-fees" class="input mono" type="number" step="0.01" value="0" />
          </div>
        </div>
        <div class="field">
          <label for="tx-notes">Notes</label>
          <input id="tx-notes" class="input" type="text" placeholder="Optional reference or rationale" />
        </div>
        <div class="toolbar" style="justify-content:flex-end;margin-top:16px;">
          <button type="button" id="tx-cancel" class="btn btn-ghost">Cancel</button>
          <button type="submit" class="btn btn-primary">Record Transaction</button>
        </div>
      </form>`,
      (modalEl, close) => {
        modalEl.querySelector("#tx-cancel").addEventListener("click", close);
        modalEl.querySelector("#add-tx-form").addEventListener("submit", async (e) => {
          e.preventDefault();
          const txType = modalEl.querySelector("#tx-type").value;
          const rawQty = Number(modalEl.querySelector("#tx-qty").value);
          // Auto-negate outflow types so Admins enter positive magnitudes
          const signedQty = OUTFLOW_TYPES.has(txType)
            ? -Math.abs(rawQty)
            : ["BUY", "DEPOSIT", "TRANSFER_IN", "DIVIDEND", "INTEREST"].includes(txType)
            ? Math.abs(rawQty)
            : rawQty;

          const payload = {
            tx_date: modalEl.querySelector("#tx-date").value,
            tx_type: txType,
            account_id: modalEl.querySelector("#tx-account").value,
            instrument_id: modalEl.querySelector("#tx-instrument").value,
            quantity: signedQty,
            unit_price_gbp: Number(modalEl.querySelector("#tx-price").value),
            fees_gbp: Number(modalEl.querySelector("#tx-fees").value) || 0,
            notes: modalEl.querySelector("#tx-notes").value.trim() || null,
            created_by: ctx.session?.user?.id || null,
          };

          const { error } = await supabase.from("transactions").insert(payload);
          if (error) {
            showToast(error.message, "error");
            return;
          }
          showToast("Transaction recorded", "success");
          close();
          await loadData();
          render();
        });
      }
    );
  }

  function render() {
    root.innerHTML = `
      <div class="page-header">
        <div>
          <h1 class="page-title">Transaction Ledger</h1>
          <p class="page-subtitle">Immutable audit trail (${transactions.length} entries shown)</p>
        </div>
        <div class="toolbar">
          <button id="export-ledger-csv" class="btn btn-secondary btn-sm">Export CSV</button>
          ${isAdmin ? `<button id="add-tx-btn" class="btn btn-primary btn-sm">+ Add Transaction</button>` : ""}
        </div>
      </div>

      <div class="card">
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Date</th>
                <th>Type</th>
                <th>Account</th>
                <th>Instrument</th>
                <th class="text-right">Quantity</th>
                <th class="text-right">Unit Price</th>
                <th class="text-right">Fees</th>
                <th class="text-right">Total (GBP)</th>
                <th>Notes</th>
              </tr>
            </thead>
            <tbody>
              ${
                transactions.length === 0
                  ? `<tr><td colspan="9" class="empty-state">No transactions recorded yet.</td></tr>`
                  : transactions
                      .map((tx) => {
                        const acct = tx.accounts || {};
                        const inst = tx.instruments || {};
                        const badgeCls = OUTFLOW_TYPES.has(tx.tx_type)
                          ? "badge-negative"
                          : tx.tx_type === "DIVIDEND" || tx.tx_type === "INTEREST"
                          ? "badge-positive"
                          : "badge-info";
                        return `
                          <tr>
                            <td class="mono">${escapeHtml(tx.tx_date)}</td>
                            <td><span class="badge ${badgeCls}">${escapeHtml(tx.tx_type)}</span></td>
                            <td>${escapeHtml(acct.broker || "")} · ${escapeHtml(acct.holder_code || "")} <span class="text-muted">(${escapeHtml(acct.wrapper || "")})</span></td>
                            <td><strong>${escapeHtml(inst.ticker || "")}</strong> <span class="text-muted">${escapeHtml(inst.name || "")}</span></td>
                            <td class="text-right mono">${Number(tx.quantity).toLocaleString("en-GB", { maximumFractionDigits: 4 })}</td>
                            <td class="text-right mono">${escapeHtml(formatGBP(tx.unit_price_gbp))}</td>
                            <td class="text-right mono">${escapeHtml(formatGBP(tx.fees_gbp))}</td>
                            <td class="text-right mono"><strong>${escapeHtml(formatGBP(tx.total_gbp))}</strong></td>
                            <td class="text-muted">${escapeHtml(tx.notes || "")}</td>
                          </tr>`;
                      })
                      .join("")
              }
            </tbody>
          </table>
        </div>
      </div>
    `;

    root.querySelector("#add-tx-btn")?.addEventListener("click", openAddTransactionModal);
    root.querySelector("#export-ledger-csv")?.addEventListener("click", () => {
      exportRowsToCsv(
        `ledger-${new Date().toISOString().slice(0, 10)}.csv`,
        [
          { label: "Date", key: "tx_date" },
          { label: "Type", key: "tx_type" },
          { label: "Broker", value: (r) => r.accounts?.broker || "" },
          { label: "Holder", value: (r) => r.accounts?.holder_code || "" },
          { label: "Wrapper", value: (r) => r.accounts?.wrapper || "" },
          { label: "Ticker", value: (r) => r.instruments?.ticker || "" },
          { label: "Quantity", key: "quantity" },
          { label: "Unit Price GBP", key: "unit_price_gbp" },
          { label: "Fees GBP", key: "fees_gbp" },
          { label: "Total GBP", key: "total_gbp" },
          { label: "Notes", key: "notes" },
        ],
        transactions
      );
    });
  }

  await loadData();
  render();
}
