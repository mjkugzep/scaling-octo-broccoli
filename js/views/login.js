// Login & Mandatory TOTP MFA Enrollment / Verification View
import { showToast, supabase } from "../supabaseClient.js";
import { escapeHtml } from "../utils/formatters.js";

export async function renderLoginView(root, ctx, onVerified) {
  if (!ctx.configured) {
    root.innerHTML = `
      <div class="auth-wrapper">
        <div class="auth-card">
          <h2 class="page-title">Configuration Required</h2>
          <p class="page-subtitle" style="margin-top:8px;">
            Update <code>js/config.js</code> with your Supabase <code>SUPABASE_URL</code> and
            <code>SUPABASE_ANON_KEY</code> before signing in.
          </p>
        </div>
      </div>`;
    return;
  }

  // Step 1: Email + Password sign-in
  if (!ctx.session) {
    root.innerHTML = `
      <div class="auth-wrapper">
        <div class="auth-card">
          <div class="brand" style="border:none;padding:0;margin-bottom:18px;">
            <div class="brand-mark">FP</div>
            <div>
              <div class="brand-title">Family Portfolio</div>
              <div class="brand-sub">Secure Sign-In · MFA Required</div>
            </div>
          </div>
          <form id="login-form">
            <div class="field">
              <label for="login-email">Email</label>
              <input id="login-email" class="input" type="email" autocomplete="email" required />
            </div>
            <div class="field">
              <label for="login-password">Password</label>
              <input id="login-password" class="input" type="password" autocomplete="current-password" required />
            </div>
            <button type="submit" class="btn btn-primary btn-block">Sign In</button>
            <p id="login-error" class="text-negative" style="margin-top:12px;font-size:12px;"></p>
          </form>
        </div>
      </div>`;

    root.querySelector("#login-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const email = root.querySelector("#login-email").value.trim();
      const password = root.querySelector("#login-password").value;
      const errEl = root.querySelector("#login-error");
      errEl.textContent = "";

      const { error } = await supabase.auth.signInWithPassword({ email, password });
      if (error) {
        errEl.textContent = error.message;
        return;
      }
      onVerified();
    });
    return;
  }

  // Step 2: Mandatory TOTP MFA Gate (AAL2)
  const { data: factorsData, error: factorsErr } = await supabase.auth.mfa.listFactors();
  if (factorsErr) {
    root.innerHTML = `<div class="auth-wrapper"><div class="auth-card"><p class="text-negative">${escapeHtml(factorsErr.message)}</p></div></div>`;
    return;
  }

  const verifiedTotp = (factorsData?.totp || []).find((f) => f.status === "verified");
  const unverifiedTotps = (factorsData?.all || factorsData?.totp || []).filter(
    (f) => f.factor_type === "totp" && f.status === "unverified"
  );

  if (verifiedTotp) {
    root.innerHTML = `
      <div class="auth-wrapper">
        <div class="auth-card">
          <h2 class="page-title">Two-Factor Verification</h2>
          <p class="page-subtitle">Enter the 6-digit code from your authenticator app to unlock portfolio data.</p>
          <form id="mfa-verify-form" style="margin-top:18px;">
            <div class="field">
              <label for="totp-code">Authenticator Code</label>
              <input id="totp-code" class="input mono" type="text" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" placeholder="000000" autocomplete="one-time-code" required />
            </div>
            <button type="submit" class="btn btn-primary btn-block">Verify &amp; Continue</button>
            <p id="mfa-error" class="text-negative" style="margin-top:12px;font-size:12px;"></p>
          </form>
          <button id="mfa-signout" type="button" class="btn btn-ghost btn-sm btn-block" style="margin-top:10px;">Sign Out</button>
        </div>
      </div>`;

    root.querySelector("#mfa-signout").addEventListener("click", async () => {
      await supabase.auth.signOut();
      onVerified();
    });

    root.querySelector("#mfa-verify-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const code = root.querySelector("#totp-code").value.trim();
      const errEl = root.querySelector("#mfa-error");
      errEl.textContent = "";

      const { error } = await supabase.auth.mfa.challengeAndVerify({
        factorId: verifiedTotp.id,
        code,
      });
      if (error) {
        errEl.textContent = error.message;
        return;
      }
      showToast("MFA verified", "success");
      onVerified();
    });
    return;
  }

  // Clean up any stale unverified TOTP factors before enrolling a fresh one
  for (const stale of unverifiedTotps) {
    await supabase.auth.mfa.unenroll({ factorId: stale.id });
  }

  // No verified TOTP factor -> Enroll new TOTP factor with QR code
  const { data: enrollData, error: enrollErr } = await supabase.auth.mfa.enroll({
    factorType: "totp",
    friendlyName: `Family Portfolio (${Date.now().toString(36)})`,
  });

  if (enrollErr || !enrollData) {
    root.innerHTML = `<div class="auth-wrapper"><div class="auth-card"><p class="text-negative">MFA enrollment failed: ${escapeHtml(enrollErr?.message || "Unknown error")}</p></div></div>`;
    return;
  }

  const qrRaw = enrollData.totp?.qr_code || "";
  const secret = enrollData.totp?.secret || "";

  root.innerHTML = `
    <div class="auth-wrapper">
      <div class="auth-card">
        <h2 class="page-title">Set Up Authenticator App</h2>
        <p class="page-subtitle">MFA is mandatory to view portfolio data. Scan this QR code in Google Authenticator, 1Password, or Authy.</p>
        <div class="qr-box"><img id="mfa-qr-img" alt="TOTP QR Code" width="200" height="200" style="display:block;width:200px;height:200px;" /></div>
        <div class="field">
          <label>Manual Setup Secret</label>
          <input class="input mono" type="text" readonly value="${escapeHtml(secret)}" />
        </div>
        <form id="mfa-enroll-form">
          <div class="field">
            <label for="enroll-code">Enter 6-Digit Verification Code</label>
            <input id="enroll-code" class="input mono" type="text" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" placeholder="000000" required />
          </div>
          <button type="submit" class="btn btn-primary btn-block">Activate MFA</button>
          <p id="enroll-error" class="text-negative" style="margin-top:12px;font-size:12px;"></p>
        </form>
      </div>
    </div>`;

  const qrImg = root.querySelector("#mfa-qr-img");
  if (qrImg && qrRaw) {
    const svgMatch = qrRaw.match(/<svg[\s\S]*<\/svg>/i);
    qrImg.src = svgMatch
      ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgMatch[0])}`
      : qrRaw;
  }

  root.querySelector("#mfa-enroll-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const code = root.querySelector("#enroll-code").value.trim();
    const errEl = root.querySelector("#enroll-error");
    errEl.textContent = "";

    const { error } = await supabase.auth.mfa.challengeAndVerify({
      factorId: enrollData.id,
      code,
    });
    if (error) {
      errEl.textContent = error.message;
      return;
    }
    showToast("Authenticator enrolled and verified", "success");
    onVerified();
  });
}
