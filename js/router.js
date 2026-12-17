// Hash Router with Mandatory TOTP MFA (AAL2) Gate & Role-Adaptive Navigation
import { getAuthContext, supabase } from "./supabaseClient.js";
import { escapeHtml } from "./utils/formatters.js";
import { renderLoginView } from "./views/login.js";
import { renderDashboardView } from "./views/dashboard.js";
import { renderHoldingsView } from "./views/holdings.js";
import { renderLedgerView } from "./views/ledger.js";
import { renderRebalanceView } from "./views/rebalance.js";
import { renderSpendingView } from "./views/spending.js";

const ROUTES = {
  "#/dashboard": { label: "Dashboard", roles: ["admin", "household_viewer", "pot_viewer"], render: renderDashboardView },
  "#/holdings": { label: "Holdings", roles: ["admin", "household_viewer", "pot_viewer"], render: renderHoldingsView },
  "#/ledger": { label: "Ledger", roles: ["admin", "household_viewer"], render: renderLedgerView },
  "#/rebalance": { label: "Rebalance", roles: ["admin", "household_viewer"], render: renderRebalanceView },
  "#/spending": { label: "Spending Runway", roles: ["admin", "household_viewer"], render: renderSpendingView },
};

let currentCleanup = null;
let navSeq = 0;

function renderNavigation(profile, activeHash) {
  const sidebar = document.getElementById("sidebar");
  const navLinks = document.getElementById("nav-links");
  const userBadge = document.getElementById("user-badge");

  if (!profile) {
    sidebar.classList.add("hidden");
    return;
  }

  sidebar.classList.remove("hidden");
  const role = profile.role || "pot_viewer";

  navLinks.innerHTML = Object.entries(ROUTES)
    .filter(([, cfg]) => cfg.roles.includes(role))
    .map(
      ([hash, cfg]) =>
        `<a href="${hash}" class="nav-link ${hash === activeHash ? "active" : ""}">${escapeHtml(cfg.label)}</a>`
    )
    .join("");

  const roleLabel =
    role === "admin" ? "Administrator" : role === "household_viewer" ? "Household Viewer" : "Pot Viewer";
  userBadge.innerHTML = `<strong>${escapeHtml(profile.full_name)}</strong><span>${escapeHtml(roleLabel)} · MFA Verified</span>`;
}

export async function navigate() {
  const mySeq = ++navSeq;
  const root = document.getElementById("view-root");
  if (typeof currentCleanup === "function") {
    currentCleanup();
    currentCleanup = null;
  }

  const ctx = await getAuthContext();
  if (mySeq !== navSeq) return;
  const rawHash = window.location.hash || "#/dashboard";

  // Unconfigured, unauthenticated, or missing AAL2 MFA -> force #/login
  if (!ctx.configured || !ctx.session || ctx.aal?.currentLevel !== "aal2") {
    renderNavigation(null, "#/login");
    if (window.location.hash !== "#/login") {
      history.replaceState(null, "", "#/login");
    }
    currentCleanup = await renderLoginView(root, ctx, () => {
      history.replaceState(null, "", "#/dashboard");
      navigate();
    });
    return;
  }

  const role = ctx.profile?.role || "pot_viewer";
  let targetHash = rawHash;
  if (!ROUTES[targetHash] || !ROUTES[targetHash].roles.includes(role)) {
    targetHash = "#/dashboard";
    history.replaceState(null, "", targetHash);
  }

  renderNavigation(ctx.profile, targetHash);
  root.innerHTML = `<div class="loading-state">Loading ${escapeHtml(ROUTES[targetHash].label)}…</div>`;

  try {
    currentCleanup = await ROUTES[targetHash].render(root, ctx);
  } catch (err) {
    console.error("View render error:", err);
    root.innerHTML = `<div class="card"><h3 class="card-title">Unable to load view</h3><p class="text-muted">${escapeHtml(err.message)}</p></div>`;
  }
}

document.getElementById("signout-btn")?.addEventListener("click", async () => {
  await supabase.auth.signOut();
  window.location.hash = "#/login";
  navigate();
});

window.addEventListener("hashchange", navigate);
window.addEventListener("DOMContentLoaded", navigate);
