import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.49.1";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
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

function genTempPassword(): string {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  while (true) {
    const bytes = new Uint8Array(6);
    crypto.getRandomValues(bytes);
    let out = "RT-";
    for (let i = 0; i < bytes.length; i++) out += chars[bytes[i] % chars.length];
    if (!newPasswordError(out)) return out;
  }
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return jsonRes({ error: "Method not allowed" }, 405);

  try {
    const authHeader = req.headers.get("authorization") || req.headers.get("Authorization") || "";
    const token = authHeader.replace(/^Bearer\s+/i, "").trim();
    if (!token) return jsonRes({ error: "Not authenticated" }, 401);

    const body = await req.json();
    const memberId = String(body.member_id || "").trim();
    const action = String(body.action || "reset_password").trim();
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(memberId)) {
      return jsonRes({ error: "Invalid member_id" }, 400);
    }

    const admin = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
      { auth: { autoRefreshToken: false, persistSession: false } }
    );

    const { data: callerData, error: callerErr } = await admin.auth.getUser(token);
    if (callerErr || !callerData?.user) return jsonRes({ error: "Invalid session" }, 401);

    // Padam Ahli: pengerusi / platform_admin only (enforced inside rt_svc_delete_member).
    if (action === "delete_member") {
      const { data: callerData, error: callerErr } = await admin.auth.getUser(token);
      if (callerErr || !callerData?.user) return jsonRes({ error: "Invalid session" }, 401);
      const { data: del, error: delErr } = await admin.rpc("rt_svc_delete_member", {
        p_caller_uid: callerData.user.id,
        p_member_id: memberId
      });
      if (delErr) throw delErr;
      if (!del || !del.ok) return jsonRes({ error: del?.error || "Gagal memadam ahli." }, del?.status || 400);

      let authDeleted = false;
      let authNote: string | null = null;
      if (del.delete_auth_user === true && del.user_id) {
        const { error: authErr } = await admin.auth.admin.deleteUser(del.user_id);
        if (authErr) {
          authNote = "Keahlian RT dipadam, tetapi akaun log masuk dikekalkan.";
          console.error("rt delete member: auth delete failed", authErr.message);
        } else {
          authDeleted = true;
        }
      }
      return jsonRes({
        ok: true,
        deleted: true,
        full_name: del.full_name,
        auth_user_deleted: authDeleted,
        note: authNote,
        removed: del.removed || {}
      });
    }
    if (action !== "reset_password") return jsonRes({ error: "Unknown action" }, 400);

    const { data: check, error: chkErr } = await admin.rpc("rt_svc_verify_reset_target", {
      p_caller_uid: callerData.user.id,
      p_member_id: memberId
    });
    if (chkErr) throw chkErr;
    if (!check || !check.ok) {
      return jsonRes({ error: check?.error || "Forbidden" }, (check?.protected === true || check?.error === "Committee role required") ? 403 : 400);
    }

    const { data: resetAllowed, error: guardErr } = await admin.rpc("rt_svc_platform_admin_reset_allowed", {
      p_caller_uid: callerData.user.id,
      p_target_uid: check.user_id
    });
    if (guardErr) throw guardErr;
    if (resetAllowed !== true) {
      return jsonRes({ error: "Akaun Admin Platform dilindungi. Hanya pemilik akaun boleh mengubahnya." }, 403);
    }

    let tempPassword = genTempPassword();
    let { error: updErr } = await admin.auth.admin.updateUserById(check.user_id, { password: tempPassword });
    for (let attempt = 0; attempt < 2 && updErr && isWeakPasswordError(updErr); attempt++) {
      tempPassword = genTempPassword();
      ({ error: updErr } = await admin.auth.admin.updateUserById(check.user_id, { password: tempPassword }));
    }
    if (updErr) {
      const weak = weakPasswordResponse(updErr);
      if (weak) return weak;
      throw updErr;
    }

    await admin.rpc("rt_svc_log_password_reset", { p_caller_uid: callerData.user.id, p_member_id: memberId })
      .then(() => {}, (e: unknown) => console.error("audit password reset failed", e));

    return jsonRes({
      ok: true,
      temp_password: tempPassword,
      full_name: check.full_name,
      phone: check.phone
    });
  } catch (err) {
    const weak = weakPasswordResponse(err);
    if (weak) return weak;
    console.error("rt-reset-phone-password error:", err);
    return jsonRes({ error: "Gagal set semula kata laluan." }, 500);
  }
});
