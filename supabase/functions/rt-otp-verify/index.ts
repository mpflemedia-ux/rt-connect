// rt-otp-verify: check a WhatsApp OTP and return a one-time verification token.
// With purpose "reset" + new_password, also sets the new password for the phone account.
import { createClient, SupabaseClient } from "npm:@supabase/supabase-js@2.49.1";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-rt-otp-test",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json"
};

function jsonRes(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: CORS });
}

const WEAK_PASSWORD_MSG = "Kata laluan mesti sekurang-kurangnya 8 aksara dan mengandungi huruf dan nombor.";

function newPasswordError(password: string): Response | null {
  if (password.length < 8 || !/[A-Za-z]/.test(password) || !/[0-9]/.test(password)) {
    return jsonRes({ code: "weak_password", error: WEAK_PASSWORD_MSG }, 400);
  }
  if (password.length > 128) {
    return jsonRes({ code: "password_too_long", error: "Kata laluan tidak boleh melebihi 128 aksara." }, 400);
  }
  return null;
}

function isWeakPasswordError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as { code?: string; error_code?: string; name?: string; message?: string; msg?: string };
  return e.code === "weak_password" || e.error_code === "weak_password" || e.name === "AuthWeakPasswordError" ||
    /weak.?password|password should be|password should contain|password is too (short|weak)/i.test(String(e.message || e.msg || ""));
}

function weakPasswordResponse(err: unknown): Response | null {
  if (!isWeakPasswordError(err)) return null;
  const e = err as { message?: string; msg?: string; reasons?: string[] };
  if (e.reasons?.includes("pwned") || /known to be weak|easy to guess|pwned|leaked password/i.test(String(e.message || e.msg || ""))) {
    return jsonRes({ code: "weak_password_pwned", error: "Kata laluan ini terlalu mudah diteka atau pernah bocor. Sila pilih kata laluan lain." }, 400);
  }
  return jsonRes({ code: "weak_password", error: WEAK_PASSWORD_MSG }, 400);
}

function normMyPhone(raw: string): string | null {
  const cleaned = String(raw || "").trim().replace(/[^0-9+]/g, "");
  let digits = cleaned.replace(/^\+/, "");
  if (digits.startsWith("0")) digits = "60" + digits.slice(1);
  if (!/^60[1-9][0-9]{7,9}$/.test(digits)) return null;
  return digits;
}

function adminClient(): SupabaseClient {
  return createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { autoRefreshToken: false, persistSession: false }
  });
}

function clientIp(req: Request): string {
  return (req.headers.get("x-forwarded-for") || req.headers.get("cf-connecting-ip") || "unknown").split(",")[0].trim();
}

const enc = new TextEncoder();

async function sha256Hex(s: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", enc.encode(s));
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");
}

// HMAC-SHA256 keyed by a server-only secret, so a DB leak alone cannot brute-force 6-digit codes.
async function hmacHex(msg: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw", enc.encode(Deno.env.get("RT_OTP_PEPPER") || Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(msg));
  return Array.from(new Uint8Array(sig), (b) => b.toString(16).padStart(2, "0")).join("");
}

function randomDigits(n = 6): string {
  let out = "";
  while (out.length < n) {
    const b = new Uint8Array(1);
    crypto.getRandomValues(b);
    if (b[0] < 250) out += String(b[0] % 10);
  }
  return out;
}

function randomToken(): string {
  const b = new Uint8Array(32);
  crypto.getRandomValues(b);
  return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
}

type ProviderName = "meta" | "twilio" | "mock" | "off";

async function mockConfig(admin: SupabaseClient): Promise<{ mock_enabled: boolean; mock_key_hash: string | null }> {
  const { data } = await admin.rpc("rt_svc_otp_mock_config");
  return { mock_enabled: !!data?.mock_enabled, mock_key_hash: data?.mock_key_hash || null };
}

// Feature flag. ON only if the selected provider's secrets exist. Mock only if rt.otp_config.mock_enabled.
async function resolveProvider(admin: SupabaseClient): Promise<{ enabled: boolean; provider: ProviderName }> {
  const forced = (Deno.env.get("RT_OTP_PROVIDER") || "").trim().toLowerCase();
  if (forced === "off") return { enabled: false, provider: "off" };
  const metaOk = !!(Deno.env.get("RT_WA_TOKEN") && Deno.env.get("RT_WA_PHONE_ID") && Deno.env.get("RT_WA_TEMPLATE"));
  const twilioOk = !!(Deno.env.get("RT_TWILIO_ACCOUNT_SID") && Deno.env.get("RT_TWILIO_AUTH_TOKEN") &&
    Deno.env.get("RT_TWILIO_VERIFY_SERVICE_SID"));
  if (forced === "meta") return metaOk ? { enabled: true, provider: "meta" } : { enabled: false, provider: "off" };
  if (forced === "twilio") return twilioOk ? { enabled: true, provider: "twilio" } : { enabled: false, provider: "off" };
  if (forced !== "mock") {
    if (metaOk) return { enabled: true, provider: "meta" };
    if (twilioOk) return { enabled: true, provider: "twilio" };
  }
  const mc = await mockConfig(admin);
  if (mc.mock_enabled && mc.mock_key_hash) return { enabled: true, provider: "mock" };
  return { enabled: false, provider: "off" };
}

async function checkTwilio(phone: string, code: string): Promise<boolean> {
  const sid = Deno.env.get("RT_TWILIO_ACCOUNT_SID")!;
  const tok = Deno.env.get("RT_TWILIO_AUTH_TOKEN")!;
  const svc = Deno.env.get("RT_TWILIO_VERIFY_SERVICE_SID")!;
  const form = new URLSearchParams({ To: "+" + phone, Code: code });
  const r = await fetch(`https://verify.twilio.com/v2/Services/${svc}/VerificationCheck`, {
    method: "POST",
    headers: { "Authorization": "Basic " + btoa(sid + ":" + tok), "Content-Type": "application/x-www-form-urlencoded" },
    body: form.toString()
  });
  const j = await r.json().catch(() => ({}));
  return r.ok && j.status === "approved";
}

const ERR_MSG: Record<string, string> = {
  no_code: "Tiada kod aktif. Sila tekan 'Hantar kod ke WhatsApp'.",
  expired: "Kod telah tamat tempoh. Sila minta kod baru.",
  too_many_attempts: "Terlalu banyak cubaan salah. Sila minta kod baru.",
  wrong_code: "Kod tidak betul.",
  rate: "Terlalu banyak percubaan. Sila cuba lagi sebentar nanti."
};

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return jsonRes({ error: "Method not allowed" }, 405);
  try {
    const body = await req.json().catch(() => ({}));
    const admin = adminClient();
    const prov = await resolveProvider(admin);
    if (!prov.enabled) return jsonRes({ enabled: false, error: "Pengesahan WhatsApp belum diaktifkan." }, 409);

    const phone = normMyPhone(body.phone || "");
    if (!phone) return jsonRes({ error: "No. telefon Malaysia tidak sah." }, 400);
    const purpose = body.purpose === "reset" ? "reset" : "signup";
    const code = String(body.code || "").replace(/\D/g, "");
    if (!/^\d{6}$/.test(code)) return jsonRes({ error: "Sila masukkan kod 6 digit." }, 400);

    const newPassword = body.new_password === undefined ? null : String(body.new_password);
    if (purpose === "reset" && newPassword !== null) {
      const passwordErr = newPasswordError(newPassword);
      if (passwordErr) return passwordErr;
    }

    let codeHash = await hmacHex(`${purpose}:${phone}:${code}`);
    if (prov.provider === "twilio") {
      const ok = await checkTwilio(phone, code);
      // Twilio decides validity; map result onto our stored marker row.
      codeHash = ok ? "twilio:pending" : "twilio:wrong";
    }
    const token = randomToken();
    const tokenHash = await sha256Hex(token);
    const { data: v, error } = await admin.rpc("rt_svc_otp_verify", {
      p_phone: phone, p_purpose: purpose, p_code_hash: codeHash, p_token_hash: tokenHash
    });
    if (error) throw error;
    if (!v?.ok) {
      const e = String(v?.error || "wrong_code");
      return jsonRes({ error: ERR_MSG[e] || "Kod tidak sah.", code: e, attempts_left: v?.attempts_left }, e === "rate" ? 429 : 400);
    }

    if (purpose === "reset" && newPassword !== null) {
      const consumed = await admin.rpc("rt_svc_otp_consume", { p_phone: phone, p_purpose: "reset", p_token_hash: tokenHash });
      if (!consumed.data) return jsonRes({ error: "Token tidak sah." }, 400);
      const { data: uid } = await admin.rpc("rt_svc_phone_user_id", { p_phone: phone });
      if (!uid) return jsonRes({ error: "Tiada akaun telefon untuk nombor ini." }, 404);
      const { error: uErr } = await admin.auth.admin.updateUserById(uid, { password: newPassword });
      if (uErr) {
        const weak = weakPasswordResponse(uErr);
        if (weak) return weak;
        throw uErr;
      }
      return jsonRes({ ok: true, reset: true });
    }

    return jsonRes({ ok: true, otp_token: token, expires_in: 900 });
  } catch (err) {
    const weak = weakPasswordResponse(err);
    if (weak) return weak;
    console.error("rt-otp-verify error:", err);
    return jsonRes({ error: "Ralat pelayan. Sila cuba lagi." }, 500);
  }
});
