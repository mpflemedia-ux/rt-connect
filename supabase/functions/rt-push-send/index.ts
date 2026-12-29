import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.49.1";
import webpush from "npm:web-push@3.6.7";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-rt-push-secret",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json"
};

function jsonRes(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: CORS });
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return jsonRes({ error: "Method not allowed" }, 405);

  try {
    const admin = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
      { auth: { autoRefreshToken: false, persistSession: false } }
    );

    const { data: cfg, error: cfgErr } = await admin.rpc("rt_svc_get_push_config");
    if (cfgErr || !cfg) return jsonRes({ error: "Push config unavailable" }, 500);

    const pubKey = Deno.env.get("RT_VAPID_PUBLIC_KEY") || cfg.vapid_public_key;
    const privKey = Deno.env.get("RT_VAPID_PRIVATE_KEY") || cfg.vapid_private_key;
    const subject = Deno.env.get("RT_VAPID_SUBJECT") || cfg.vapid_subject || "mailto:krtpenchala@gmail.com";
    const internalSecret = Deno.env.get("RT_PUSH_INTERNAL_SECRET") || cfg.internal_secret;

    if (!pubKey || !privKey) return jsonRes({ error: "VAPID keys not configured" }, 500);

    const body = await req.json();
    const providedSecret = req.headers.get("x-rt-push-secret") || "";
    let authorized = Boolean(internalSecret && providedSecret && providedSecret === internalSecret);

    // Also allow authenticated committee members to trigger SRS reminder for their KRT
    if (!authorized) {
      const authHeader = req.headers.get("authorization") || req.headers.get("Authorization") || "";
      const token = authHeader.replace(/^Bearer\s+/i, "").trim();
      if (token && body.krt_id) {
        const { data: caller } = await admin.auth.getUser(token);
        if (caller?.user) {
          const { data: isComm } = await admin.rpc("rt_svc_is_committee", { p_uid: caller.user.id, p_krt_id: body.krt_id }).catch(() => ({ data: false }));
          if (isComm) authorized = true;
        }
      }
    }
    if (!authorized) return jsonRes({ error: "Unauthorized" }, 401);

    const krtId = String(body.krt_id || "").trim();
    if (!krtId) return jsonRes({ error: "krt_id required" }, 400);
    const userIds = Array.isArray(body.user_ids) && body.user_ids.length ? body.user_ids : null;

    const { data: subs, error: subErr } = await admin.rpc("rt_svc_list_push_targets", {
      p_krt_id: krtId,
      p_user_ids: userIds
    });
    if (subErr) throw subErr;
    const list = Array.isArray(subs) ? subs : [];
    if (!list.length) return jsonRes({ ok: true, sent: 0, pruned: 0 });

    webpush.setVapidDetails(subject, pubKey, privKey);
    const payload = JSON.stringify({
      title: String(body.title || "RT Connect"),
      body: String(body.body || ""),
      url: String(body.url || "./")
    });

    let sent = 0, pruned = 0, failed = 0;
    await Promise.all(list.map(async (s: { endpoint: string; p256dh: string; auth: string }) => {
      try {
        await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload);
        sent++;
      } catch (err: unknown) {
        const statusCode = (err as { statusCode?: number })?.statusCode;
        if (statusCode === 404 || statusCode === 410) {
          await admin.rpc("rt_svc_prune_push_endpoint", { p_endpoint: s.endpoint });
          pruned++;
        } else {
          failed++;
        }
      }
    }));

    return jsonRes({ ok: true, sent, pruned, failed });
  } catch (err) {
    console.error("rt-push-send error:", err);
    return jsonRes({ error: "Push send failed" }, 500);
  }
});
