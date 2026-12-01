// Notificações no telemóvel (Web Push) — Serras3D · Gestão
// - Chamada a cada 5 minutos pelo pg_cron (cabeçalho x-cron-secret): envia os avisos devolvidos por push_collect().
// - Chamada pela app com a sessão do utilizador ({test:true, workspace}): envia uma notificação de teste aos aparelhos dessa pessoa.
// As chaves VAPID estão no Vault (push_keys()).
import webpush from "npm:web-push@3.6.7";

const URL_ = Deno.env.get("SUPABASE_URL")!;
const SR = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const H = { apikey: SR, Authorization: `Bearer ${SR}`, "Content-Type": "application/json" };
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...CORS, "Content-Type": "application/json" } });
async function rpc(fn: string, args: Record<string, unknown> = {}) {
  const r = await fetch(`${URL_}/rest/v1/rpc/${fn}`, { method: "POST", headers: H, body: JSON.stringify(args) });
  if (!r.ok) throw new Error(`${fn}: ${await r.text()}`);
  const t = await r.text();
  return t ? JSON.parse(t) : null;
}
type Msg = { endpoint: string; p256dh: string; auth: string; title: string; body: string; url?: string; tag?: string };
async function sendAll(list: Msg[]) {
  if (!list.length) return { sent: 0, dropped: 0 };
  const k = await rpc("push_keys");
  webpush.setVapidDetails("https://gestao.serras3d.pt", k.public, k.private);
  let sent = 0, dropped = 0;
  for (const m of list) {
    try {
      await webpush.sendNotification({ endpoint: m.endpoint, keys: { p256dh: m.p256dh, auth: m.auth } }, JSON.stringify({ title: m.title, body: m.body, url: m.url || "#painel", tag: m.tag || "" }), { TTL: 3600, urgency: "high" });
      sent++;
    } catch (e) {
      const code = (e as { statusCode?: number }).statusCode;
      if (code === 404 || code === 410) { await rpc("push_drop", { p_endpoint: m.endpoint }).catch(() => {}); dropped++; }
      else console.error("push", code, (e as Error).message);
    }
  }
  return { sent, dropped };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  try {
    const body = await req.json().catch(() => ({}));
    const cron = req.headers.get("x-cron-secret");
    if (cron) {
      if (!(await rpc("backup_cron_ok", { p_secret: cron }))) return json({ error: "não autorizado" }, 401);
      const list: Msg[] = (await rpc("push_collect")) || [];
      return json({ ok: true, ...(await sendAll(list)) });
    }
    const auth = req.headers.get("Authorization") || "";
    const u = await fetch(`${URL_}/auth/v1/user`, { headers: { apikey: SR, Authorization: auth } });
    if (!u.ok) return json({ error: "Sessão inválida." }, 401);
    const user = await u.json(), ws = String(body.workspace || "");
    if (!/^[0-9a-f-]{36}$/.test(ws)) return json({ error: "Empresa inválida." }, 400);
    const subs = (await rpc("push_user_subs", { p_ws: ws, p_user: user.id })) || [];
    if (!subs.length) return json({ error: "Este utilizador não tem aparelhos com notificações ativas." }, 400);
    const r = await sendAll(subs.map((s: Msg) => ({ ...s, title: "Serras3D · Gestão", body: "As notificações estão a funcionar neste aparelho.", url: "#painel", tag: "teste" })));
    return json({ ok: true, ...r });
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : String(e) }, 500);
  }
});
