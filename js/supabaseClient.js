// Supabase Client, Auth/MFA State, Toast & Modal Helpers
import { SUPABASE_ANON_KEY, SUPABASE_URL } from "./config.js";

export const isConfigured =
  !SUPABASE_URL.includes("YOUR_PROJECT_REF") &&
  !SUPABASE_ANON_KEY.includes("YOUR_SUPABASE");

export const supabase = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
  auth: {
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: true,
  },
});

export function showToast(message, type = "info") {
  const container = document.getElementById("toast-container");
  if (!container) return;
  const el = document.createElement("div");
  el.className = `toast ${type}`;
  el.textContent = message;
  container.appendChild(el);
  setTimeout(() => el.remove(), 4200);
}

export function openModal(html, onBind) {
  const root = document.getElementById("modal-root");
  if (!root) return;
  root.innerHTML = `<div class="modal-card">${html}</div>`;
  root.classList.remove("hidden");

  const close = () => {
    root.classList.add("hidden");
    root.innerHTML = "";
  };

  root.onclick = (e) => {
    if (e.target === root) close();
  };

  if (typeof onBind === "function") {
    onBind(root, close);
  }
  return close;
}

export async function getAuthContext() {
  if (!isConfigured) {
    return { configured: false, session: null, aal: null, profile: null };
  }

  const { data: sessionData, error: sessionErr } = await supabase.auth.getSession();
  if (sessionErr || !sessionData?.session) {
    return { configured: true, session: null, aal: null, profile: null };
  }

  const { data: aalData } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
  const currentLevel = aalData?.currentLevel ?? "aal1";

  if (currentLevel !== "aal2") {
    return {
      configured: true,
      session: sessionData.session,
      aal: aalData,
      profile: null,
    };
  }

  const { data: profile } = await supabase
    .from("user_profiles")
    .select("user_id, full_name, holder_code, role")
    .eq("user_id", sessionData.session.user.id)
    .maybeSingle();

  return {
    configured: true,
    session: sessionData.session,
    aal: aalData,
    profile: profile ?? {
      user_id: sessionData.session.user.id,
      full_name: sessionData.session.user.email,
      holder_code: null,
      role: "pot_viewer",
    },
  };
}

export async function triggerMarketPriceSync(force = false) {
  const { data: sessionData } = await supabase.auth.getSession();
  const token = sessionData?.session?.access_token;
  if (!token) throw new Error("Not authenticated");

  const res = await fetch(`${SUPABASE_URL}/functions/v1/sync-market-prices`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
      apikey: SUPABASE_ANON_KEY,
    },
    body: JSON.stringify({ force }),
  });

  const payload = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(payload?.error || `Price sync failed (HTTP ${res.status})`);
  }
  return payload;
}
