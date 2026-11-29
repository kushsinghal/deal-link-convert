// Converter API for your other websites: one secret key, priority order and fallback configured from the admin dashboard.
import crypto from "node:crypto";
import { mongo } from "./db.server";
import { getSettings, HttpError } from "./core.server";
import { cleanAffiliate, socialLink } from "./affiliate.server";
import { detectStore, findUrls, isShortLink } from "./engine.server";
import { takeRateLimit } from "./rate-limit.server";

const MAX_LINKS = 20;
const PER_MINUTE = 120;
const hash = (k: string) => crypto.createHash("sha256").update(k).digest("hex");
const col = async () => (await mongo()).collection("converter_api");
const logsCol = async () => (await mongo()).collection("converter_api_logs");

export async function apiKeyStatus() {
  const row: any = await (await col()).findOne({ _id: "main" as any }, { projection: { _id: 0, hash: 0 } });
  const s = await getSettings();
  const order = (s.api_converter_order as string[] | undefined) || ["extrape", "sankmo", "earnkaro"];
  const disabled = (s.api_converter_disabled as string[] | undefined) || [];
  const primary = order.find((k) => !disabled.includes(k)) || "extrape";
  return { has_key: !!row?.hint, hint: row?.hint || null, created_at: row?.created_at || null, last_used_at: row?.last_used_at || null, uses: row?.uses || 0, order, disabled, primary, per_minute: PER_MINUTE, max_links: MAX_LINKS };
}

/** A new key replaces the old one at once; the full key is shown only now. */
export async function newApiKey() {
  const key = `dl_${crypto.randomBytes(24).toString("base64url")}`;
  await (await col()).updateOne({ _id: "main" as any }, { $set: { hash: hash(key), hint: `dl_••••${key.slice(-4)}`, created_at: new Date().toISOString(), uses: 0, last_used_at: null } }, { upsert: true });
  return { key, ...(await apiKeyStatus()) };
}

export async function removeApiKey() {
  await (await col()).updateOne({ _id: "main" as any }, { $unset: { hash: "", hint: "" }, $set: { removed_at: new Date().toISOString() } });
  return apiKeyStatus();
}

async function checkKey(request: Request) {
  const given = (request.headers.get("x-api-key") || (request.headers.get("authorization") || "").replace(/^Bearer\s+/i, "")).trim();
  if (!given) throw new HttpError(401, "Send your DealLoot converter key in the X-API-Key header");
  const row: any = await (await col()).findOne({ _id: "main" as any });
  const a = Buffer.from(hash(given)), b = Buffer.from(String(row?.hash || ""));
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) throw new HttpError(401, "Wrong or old converter key");
  if (!await takeRateLimit("converter-api", PER_MINUTE, 60_000)) throw new HttpError(429, `Too many links: up to ${PER_MINUTE} requests per minute`);
}

/** Your saved tokens, using the api_converter_order and api_converter_disabled from admin settings.
 *  EarnKaro is included only if the admin explicitly adds it to api_converter_order.
 *  affiliate_chains and affiliate_routes are cleared so per-store overrides from the main website do not bleed through. */
async function apiSettings() {
  const s = await getSettings();
  const apiOrder: string[] = (s.api_converter_order as string[] | undefined)?.length ? (s.api_converter_order as string[]) : ["extrape", "sankmo", "earnkaro"];
  const apiDisabled: string[] = (s.api_converter_disabled as string[] | undefined) || [];
  // Ensure all three converters appear in the order list (extras at the end, never used unless enabled)
  const fullOrder = [...new Set([...apiOrder, "extrape", "sankmo", "earnkaro"])];
  return { ...s, converter_order: fullOrder, converter_disabled: [...new Set([...apiDisabled])], affiliate_chains: {}, affiliate_routes: {}, _api_primary: apiOrder.find((k) => !apiDisabled.includes(k)) || "extrape" };
}

/** Hedge delay in ms: how long to wait before starting the backup converter.
 *  Sankmo via Telegram takes 5–8 s → 7 s head-start.
 *  Sankmo via token (fast HTTP) takes ~200–800 ms → 2 s head-start (enough room before EarnKaro wins).
 *  EarnKaro HTTP API takes 3–15 s → 12 s head-start (its own timeout is 15 s).
 *  ExtraPe is fast (< 2 s) → standard 0.9 s hedge so Sankmo/EarnKaro kick in quickly as backup. */
function apiHedgeMs(settings: any): number {
  const primary: string = (settings as any)._api_primary || "extrape";
  if (primary === "sankmo") {
    // If user switched Sankmo to fast token mode, give it 2 s before EarnKaro hedges.
    // Even on a slow network Sankmo token finishes within 2 s; Telegram mode needs the full 7 s.
    const tokenMode = !!(settings as any).sankmo_prefer_token && !!String((settings as any).sankmo_token || "").trim();
    return tokenMode ? 2000 : 7000;
  }
  if (primary === "earnkaro") return 12000;
  return 900;
}

const shopLink = (u: string) => { try { return !socialLink(u) && (detectStore(u) !== "Other" || isShortLink(u)); } catch { return false; } };

async function convertOne(url: string, settings: any) {
  const original = String(url || "").trim();
  if (!/^https?:\/\//i.test(original) || original.length > 2048) return { ok: false, original, cleaned: null as string | null, converted: null, store: null, service: null, status: "unsupported" as const, error: "Not a valid http(s) link" };
  const { hedgedConvert } = await import("./private-reader.server");
  const conv = await import("./telegram-converter.server");
  const db = await mongo();
  const step: any = await cleanAffiliate(original, settings, true);
  if (!step.pending || step.store === "Other") {
    return {
      ok: false, original, cleaned: step.cleaned || null, converted: null, store: step.store, service: null,
      status: step.own ? ("own" as const) : ("unsupported" as const),
      error: step.own ? "Already your affiliate link" : "Not a supported shop link",
    };
  }
  // Always do a fresh conversion — never serve cached results for API requests.
  // We still write the result to converter_memory so the Telegram channel reader
  // can benefit from already-converted links (its recall() path is unaffected).
  const key = conv.reuseKey(step.cleaned);
  const r: any = await hedgedConvert(step, settings, apiHedgeMs(settings));
  const ok = !r?.error && r?.changed && r.converted;
  if (ok && !r.shared) void conv.remember(db, [[key, { converted: r.converted, service: r.service || null }, 7 * 86400_000]]).catch(() => {});
  // debug_info: visible in logs to diagnose converter routing issues
  const debug_info = `primary=${(settings as any)._api_primary || "?"} prefer_token=${!!((settings as any).sankmo_prefer_token)} has_token=${!!String((settings as any).sankmo_token || "").trim()}`;
  return ok
    ? { ok: true, original, cleaned: step.cleaned, converted: r.converted, store: step.store, service: r.service || null, cached: false, status: "converted" as const, error: null, debug_info }
    : { ok: false, original, cleaned: step.cleaned, converted: null, store: step.store, service: null, status: "failed" as const, error: String(r?.error || "Not converted").slice(0, 200), debug_info };
}

/** Body: {"url": "..."} or {"urls": [...]} or {"text": "post with links"}. Unconverted links come back with ok:false. */
export async function apiConvert(request: Request, body: any) {
  await checkKey(request);
  const settings = await apiSettings();
  const text = typeof body.text === "string" ? body.text : null;
  const mode = text !== null ? "text" : Array.isArray(body.urls) ? "urls" : "url";
  const list: string[] = text !== null ? [...new Set(findUrls(text).map((u) => u.replace(/[.,;!]+$/, "")).filter(shopLink))]
    : Array.isArray(body.urls) ? body.urls.map(String) : body.url ? [String(body.url)] : [];
  if (!list.length) throw new HttpError(400, text !== null ? "No shop links found in text" : "Send {\"url\": \"https://...\"}, {\"urls\": [...]} or {\"text\": \"...\"}");
  if (list.length > MAX_LINKS) throw new HttpError(400, `Up to ${MAX_LINKS} links per request`);
  const started = Date.now();
  const rawResults = await Promise.all(list.map((u) => convertOne(u, settings).catch((e) => ({ ok: false, original: u, cleaned: null as string | null, converted: null, store: null, service: null, status: "failed" as const, error: String(e?.message || e).slice(0, 200) }))));
  const ms = Date.now() - started;
  const now = new Date().toISOString();
  const caller = (request.headers.get("origin") || request.headers.get("referer") || "").slice(0, 200) || null;
  void (await col()).updateOne({ _id: "main" as any }, { $set: { last_used_at: now }, $inc: { uses: rawResults.filter((r) => r.ok).length } }).catch(() => {});
  const logRows = rawResults.map((r) => ({
    id: crypto.randomUUID(),
    created_at: now,
    mode,
    caller,
    status: r.status,
    original: r.original,
    cleaned: r.cleaned,
    converted: r.converted,
    store: r.store,
    service: r.service,
    cached: !!(r as any).cached,
    error: r.error,
    debug_info: (r as any).debug_info || null,
    ms,
  }));
  void (await logsCol()).insertMany(logRows).catch(() => {});
  const results = rawResults.map(({ cleaned: _c, status: _s, ...pub }) => pub);
  if (text !== null) {
    let out = text;
    for (const r of results) if (r.ok) out = out.split(r.original).join(r.converted!);
    return { text: out, results, converted: results.filter((r) => r.ok).length, ms };
  }
  return body.url && !Array.isArray(body.urls) ? { ...results[0], ms } : { results, converted: results.filter((r) => r.ok).length, ms };
}

export async function apiLogs(limit = 200) {
  const n = Math.min(Math.max(Number(limit) || 200, 1), 500);
  const [status, logs] = await Promise.all([
    apiKeyStatus(),
    (await logsCol()).find({}, { projection: { _id: 0 } }).sort({ created_at: -1 }).limit(n).toArray(),
  ]);
  const counts = { converted: 0, own: 0, failed: 0, unsupported: 0, cached: 0 };
  const by_service: Record<string, number> = {};
  const by_store: Record<string, number> = {};
  for (const row of logs as any[]) {
    if (row.status in counts) (counts as any)[row.status]++;
    if (row.cached) counts.cached++;
    if (row.status === "converted" && row.service) by_service[row.service] = (by_service[row.service] || 0) + 1;
    if (row.store && row.store !== "Other") by_store[row.store] = (by_store[row.store] || 0) + 1;
  }
  return {
    status,
    summary: { total: logs.length, ...counts, by_service, by_store },
    logs,
  };
}

export async function clearApiLogs() {
  await (await logsCol()).deleteMany({});
  return { ok: true };
}

/** Remove cached converted links from converter_memory.
 *  Pass service="ExtraPe" (or "Sankmo"/"EarnKaro") to wipe only that service's cache entries.
 *  Omit to clear everything. This is shared with the private channel reader — no re-posts happen,
 *  but the next conversion for each product will make a fresh API call. */
export async function clearConverterCache(service?: string) {
  const db = await mongo();
  const col = db.collection("converter_memory");
  const filter = service ? { "v.service": service } : {};
  const { deletedCount } = await col.deleteMany(filter);
  return { ok: true, deleted: deletedCount, service: service || "all" };
}
