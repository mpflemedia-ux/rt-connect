import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.49.1";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json"
};

function normMyPhone(raw: string): string | null {
  const cleaned = String(raw || "").trim().replace(/[^0-9+]/g, "");
  let digits = cleaned.replace(/^\+/, "");
  if (digits.startsWith("0")) digits = "60" + digits.slice(1);
  if (!/^60[1-9][0-9]{7,9}$/.test(digits)) return null;
  return digits;
}

function formatDisplayPhone(digits: string): string {
  return "+" + digits;
}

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

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return jsonRes({ error: "Method not allowed" }, 405);

  try {
    const body = await req.json();
    const krtId = String(body.krt_id || "").trim();
    const fullName = String(body.full_name || "").trim();
    const unitAddress = String(body.unit_address || "").trim();
    const password = String(body.password || "");
    const pdpa = body.pdpa_consent === true;
    const digits = normMyPhone(body.phone || "");

    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(krtId)) {
      return jsonRes({ error: "KRT tidak sah." }, 400);
    }
    if (fullName.length < 2 || fullName.length > 120) {
      return jsonRes({ error: "Nama penuh diperlukan." }, 400);
    }
    if (unitAddress.length < 2 || unitAddress.length > 200) {
      return jsonRes({ error: "Alamat / no. rumah diperlukan." }, 400);
    }
    if (!digits) {
      return jsonRes({ error: "No. telefon Malaysia tidak sah (cth. 012-3456789 atau +60123456789)." }, 400);
    }
    const passwordErr = newPasswordError(password);
    if (passwordErr) return passwordErr;
    if (!pdpa) {
      return jsonRes({ error: "Persetujuan PDPA diperlukan." }, 400);
    }

    const admin = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
      { auth: { autoRefreshToken: false, persistSession: false } }
    );

    const ip = (req.headers.get("x-forwarded-for") || req.headers.get("cf-connecting-ip") || "unknown").split(",")[0].trim();
    const [{ data: ipOk }, { data: phOk }, { data: krtOk }] = await Promise.all([
      admin.rpc("rt_svc_check_rate_limit", { p_bucket: "signup_ip:" + ip, p_window_seconds: 900, p_max_hits: 15 }),
      admin.rpc("rt_svc_check_rate_limit", { p_bucket: "signup_ph:" + digits, p_window_seconds: 3600, p_max_hits: 5 }),
      admin.rpc("rt_svc_krt_exists", { p_krt_id: krtId })
    ]);
    if (!ipOk || !phOk) {
      return jsonRes({ error: "Terlalu banyak percubaan. Sila cuba lagi sebentar nanti." }, 429);
    }
    if (!krtOk) {
      return jsonRes({ error: "KRT tidak dijumpai." }, 404);
    }

    const synthEmail = digits + "@phone.rtconnect.local";
    const { data: conflict, error: confErr } = await admin.rpc("rt_svc_check_phone_conflict", {
      p_phone_digits: digits,
      p_synth_email: synthEmail
    });
    if (confErr) throw confErr;
    if (conflict) {
      return jsonRes({ error: "Nombor telefon ini sudah didaftarkan. Sila log masuk atau hubungi AJK KRT." }, 409);
    }

    const displayPhone = formatDisplayPhone(digits);
    const { data: created, error: createErr } = await admin.auth.admin.createUser({
      email: synthEmail,
      password,
      email_confirm: true,
      user_metadata: {
        rt_phone_user: true,
        rt_phone: digits,
        rt_registration: { krtId, fullName, unitAddress, phone: displayPhone, pdpa: true }
      }
    });
    if (createErr || !created?.user) {
      const weak = weakPasswordResponse(createErr);
      if (weak) return weak;
      const msg = String(createErr?.message || "");
      if (/already|exists|registered|duplicate/i.test(msg)) {
        return jsonRes({ error: "Nombor telefon ini sudah didaftarkan. Sila log masuk atau hubungi AJK KRT." }, 409);
      }
      return jsonRes({ error: "Pendaftaran gagal. Sila cuba lagi." }, 400);
    }

    const { error: memErr } = await admin.rpc("rt_svc_insert_pending_member", {
      p_krt_id: krtId,
      p_user_id: created.user.id,
      p_full_name: fullName,
      p_unit_address: unitAddress,
      p_phone: displayPhone
    });
    if (memErr) {
      await admin.auth.admin.deleteUser(created.user.id).catch(() => {});
      throw memErr;
    }

    return jsonRes({ ok: true, email: synthEmail, phone: displayPhone, status: "pending" }, 201);
  } catch (err) {
    const weak = weakPasswordResponse(err);
    if (weak) return weak;
    console.error("rt-phone-signup error:", err);
    return jsonRes({ error: "Ralat pelayan. Sila cuba lagi." }, 500);
  }
});
