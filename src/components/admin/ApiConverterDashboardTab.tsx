import { useEffect, useMemo, useState } from "react";
import { RefreshCw, Trash2, Copy, Search } from "lucide-react";
import { toast } from "sonner";
import { api, errMsg } from "@/lib/api";
import { formatKolkata } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Panel, ghostBtn, fieldCls } from "./Panel";
import { ApiConverterOrderPanel } from "./ApiConverterOrderPanel";

type LogRow = {
  id: string;
  created_at: string;
  mode?: "url" | "urls" | "text";
  caller?: string | null;
  status: "converted" | "own" | "failed" | "unsupported";
  original: string;
  cleaned?: string | null;
  converted?: string | null;
  store?: string | null;
  service?: string | null;
  cached?: boolean;
  error?: string | null;
  ms?: number;
  debug_info?: string | null;
};

type ApiLogsResponse = {
  status: {
    has_key: boolean;
    hint: string | null;
    uses: number;
    last_used_at: string | null;
    order: string[];
    disabled: string[];
    primary: string;
  };
  summary: {
    total: number;
    converted: number;
    own: number;
    failed: number;
    unsupported: number;
    cached: number;
    by_service: Record<string, number>;
    by_store: Record<string, number>;
  };
  logs: LogRow[];
};

const STATUS_CLS: Record<string, string> = {
  converted: "bg-emerald-50 text-emerald-700",
  own: "bg-amber-50 text-amber-800",
  failed: "bg-rose-50 text-rose-600",
  unsupported: "bg-slate-100 text-slate-600",
};

const STATUS_LABEL: Record<string, string> = {
  converted: "Converted",
  own: "Already yours",
  failed: "Failed",
  unsupported: "Unsupported",
};

const SERVICE_CLS: Record<string, string> = {
  ExtraPe: "bg-emerald-100 text-emerald-800",
  Sankmo: "bg-violet-100 text-violet-800",
  EarnKaro: "bg-blue-100 text-blue-800",
};

const FILTERS = [
  ["all", "All"],
  ["converted", "Converted"],
  ["own", "Already yours"],
  ["failed", "Failed"],
  ["unsupported", "Unsupported"],
] as const;

const LinkRow = ({ label, url, onCopy }: { label: string; url?: string | null | undefined; onCopy?: ((u: string) => void) | undefined }) => (
  <div className="flex flex-wrap items-center gap-2 break-all font-mono text-[11px] text-slate-600">
    <span className="font-sans font-semibold text-slate-800">{label}:</span>
    {url ? (
      <>
        <a href={url} target="_blank" rel="noreferrer" className="underline-offset-2 hover:underline">
          {url}
        </a>
        {onCopy && (
          <button
            type="button"
            onClick={() => onCopy(url)}
            title={`Copy ${label.toLowerCase()}`}
            className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-1.5 py-0.5 font-sans text-[10px] font-semibold text-slate-700 hover:bg-slate-100"
          >
            <Copy className="h-3 w-3" /> Copy
          </button>
        )}
      </>
    ) : (
      <span>—</span>
    )}
  </div>
);

const ServiceBreakdown = ({ by_service, total_converted }: { by_service: Record<string, number>; total_converted: number }) => {
  const entries = Object.entries(by_service).sort((a, b) => b[1] - a[1]);
  if (!entries.length) return null;
  return (
    <div className="mb-5 rounded-xl border border-slate-200 bg-white p-4">
      <p className="mb-3 text-xs font-semibold uppercase tracking-wide text-slate-500">Converter breakdown (last {entries.reduce((s, [, n]) => s + n, 0)} converted)</p>
      <div className="flex flex-wrap gap-4">
        {entries.map(([service, count]) => {
          const pct = total_converted > 0 ? Math.round((count / total_converted) * 100) : 0;
          return (
            <div key={service} data-testid={`service-breakdown-${service.toLowerCase()}`} className="flex flex-col items-center gap-1">
              <div
                className={`flex h-16 w-16 items-center justify-center rounded-full text-xl font-black ${SERVICE_CLS[service] || "bg-slate-100 text-slate-700"}`}
              >
                {count}
              </div>
              <span className="text-xs font-semibold text-slate-700">{service}</span>
              <span className="text-[10px] text-slate-500">{pct}%</span>
            </div>
          );
        })}
      </div>
      <div className="mt-3 flex h-2 overflow-hidden rounded-full bg-slate-100">
        {entries.map(([service, count]) => {
          const pct = total_converted > 0 ? (count / total_converted) * 100 : 0;
          const bg = service === "ExtraPe" ? "bg-emerald-500" : service === "Sankmo" ? "bg-violet-500" : "bg-blue-400";
          return <div key={service} title={`${service}: ${count}`} className={`${bg} transition-all`} style={{ width: `${pct}%` }} />;
        })}
      </div>
    </div>
  );
};

export const ApiConverterDashboardTab = () => {
  const [data, setData] = useState<ApiLogsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<string>("all");
  const [query, setQuery] = useState("");

  const load = async () => {
    setLoading(true);
    try {
      const res = await api.get("/converter-api/logs");
      setData(res.data);
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { void load(); }, []);

  const clear = async () => {
    if (!window.confirm("Clear all external API conversion logs? The total usage counter on your key will stay.")) return;
    try {
      await api.delete("/converter-api/logs");
      toast.success("API conversion logs cleared");
      await load();
    } catch (e) {
      toast.error(errMsg(e));
    }
  };

  const clearServiceCache = async (service: string) => {
    if (!window.confirm(`Clear all cached "${service}" affiliate links from converter memory?\n\nThis affects both the API converter and the private channel reader. No deals will be re-posted — the next conversion for each product will just make a fresh API call through your current priority order.`)) return;
    try {
      await api.delete(`/converter-api/converter-cache?service=${encodeURIComponent(service)}`);
      toast.success(`${service} cached links cleared — next conversions will use your current priority order`);
      await load();
    } catch (e) {
      toast.error(errMsg(e));
    }
  };

  const copy = (text: string) => {
    void navigator.clipboard.writeText(text).then(() => toast.success("Copied"));
  };

  const logs = data?.logs ?? [];
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return logs.filter((row) => {
      if (filter !== "all" && row.status !== filter) return false;
      if (!q) return true;
      return [row.original, row.cleaned, row.converted, row.store, row.service, row.caller, row.error]
        .filter(Boolean)
        .some((v) => String(v).toLowerCase().includes(q));
    });
  }, [logs, filter, query]);

  const summary = data?.summary;
  const st = data?.status;
  const successRate = summary && summary.total > 0 ? Math.round((summary.converted / summary.total) * 100) : 0;
  const stores = Object.entries(summary?.by_store || {}).sort((a, b) => b[1] - a[1]).slice(0, 8);

  // Which converter is configured as primary (from server)
  const primary: string = st?.primary ?? (st?.order?.[0] || "extrape");
  const isPrimarySankmo = primary === "sankmo";

  // Capitalised service name for looking up by_service (engine stores "ExtraPe", "Sankmo", "EarnKaro")
  const SVC_LABEL: Record<string, string> = { extrape: "ExtraPe", sankmo: "Sankmo", earnkaro: "EarnKaro" };
  const primaryLabel = SVC_LABEL[primary] ?? "ExtraPe";
  const fallbackLabel = isPrimarySankmo ? "ExtraPe" : "Sankmo";

  const primaryCount = summary?.by_service?.[primaryLabel] ?? 0;
  const fallbackCount = summary?.by_service?.[fallbackLabel] ?? 0;

  // All 3 service cards with their priority position from current order
  const activeOrder: string[] = st?.order ?? ["extrape", "sankmo", "earnkaro"];
  const activeDisabled: string[] = st?.disabled ?? [];
  const SVC_KEY: Record<string, string> = { ExtraPe: "extrape", Sankmo: "sankmo", EarnKaro: "earnkaro" };
  const SVC_COLOR: Record<string, string> = { ExtraPe: "text-emerald-700", Sankmo: "text-violet-700", EarnKaro: "text-blue-700" };
  const priorityPos = (label: string) => { const idx = activeOrder.indexOf(SVC_KEY[label] ?? ""); return idx === -1 ? null : idx + 1; };
  const isDisabled = (label: string) => activeDisabled.includes(SVC_KEY[label] ?? "");

  // If primary is Sankmo but ExtraPe is winning most conversions → show mismatch warning
  const mismatch = isPrimarySankmo && fallbackCount > 0 && fallbackCount > primaryCount;

  return (
    <div className="space-y-6">
      {/* Converter priority order */}
      <ApiConverterOrderPanel onOrderChange={() => void load()} />

      {/* Stats + logs */}
      <Panel
        testid="api-converter-dashboard-panel"
        title="External Website Converter Logs"
        desc="Every link sent from your other websites via POST /api/public/v1/convert: what came in, how it was cleaned, and the affiliate link returned."
        action={
          <div className="flex items-center gap-2">
            <Button data-testid="api-dashboard-refresh" className={ghostBtn} onClick={load} disabled={loading}>
              <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} />
            </Button>
            {logs.length > 0 && (
              <Button data-testid="api-dashboard-clear" className={ghostBtn} onClick={clear}>
                <Trash2 className="mr-1.5 h-4 w-4" /> Clear logs
              </Button>
            )}
            {/* Clear cached links for a specific service so the next conversion uses the current priority order */}
            {(summary?.by_service?.["ExtraPe"] ?? 0) > 0 && (
              <Button
                data-testid="api-dashboard-clear-extrape-cache"
                className={`${ghostBtn} text-amber-700 hover:text-amber-900`}
                title="Remove old ExtraPe cached links — next conversions will freshly convert through your current priority order (affects API + reader, no re-posts)"
                onClick={() => clearServiceCache("ExtraPe")}
              >
                <Trash2 className="mr-1.5 h-4 w-4" /> Clear ExtraPe cache
              </Button>
            )}
          </div>
        }
      >
        {/* Summary cards */}
        <div className="mb-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <div className="rounded-xl border border-slate-200 bg-[#F5F2EA] p-3.5">
            <p className="font-mono text-[11px] uppercase text-slate-500">All-time converted</p>
            <p data-testid="api-stat-uses" className="mt-1 text-2xl font-black text-slate-900">
              {st?.uses ?? 0}
            </p>
            <p className="mt-1 text-xs text-slate-600">
              {st?.has_key ? `Key ${st.hint}` : "API key is off"}
              {st?.last_used_at ? ` · last ${formatKolkata(st.last_used_at)}` : ""}
            </p>
          </div>

          <div className="rounded-xl border border-slate-200 bg-[#F5F2EA] p-3.5">
            <p className="font-mono text-[11px] uppercase text-slate-500">Recent success rate</p>
            <p data-testid="api-stat-rate" className="mt-1 text-2xl font-black text-emerald-700">
              {successRate}%
            </p>
            <p className="mt-1 text-xs text-slate-600">
              {summary?.converted ?? 0} converted of {summary?.total ?? 0} logged
            </p>
          </div>

          {/* One card per converter — shows priority position + count */}
          {["ExtraPe", "Sankmo", "EarnKaro"].map((label) => {
            const pos = priorityPos(label);
            const off = isDisabled(label);
            const count = summary?.by_service?.[label] ?? 0;
            const colorCls = off ? "text-slate-400" : SVC_COLOR[label] ?? "text-slate-700";
            const isSlow = label === "Sankmo";
            return (
              <div key={label} className={`rounded-xl border p-3.5 ${off ? "border-slate-200 bg-slate-50 opacity-60" : "border-slate-200 bg-[#F5F2EA]"}`}>
                <p className="font-mono text-[11px] uppercase text-slate-500">
                  {label}{" "}
                  {pos !== null && !off && (
                    <span className={`normal-case font-semibold ${pos === 1 ? "text-emerald-700" : "text-slate-400"}`}>
                      (#{pos}{pos === 1 ? " — primary" : ""})
                    </span>
                  )}
                  {off && <span className="normal-case font-semibold text-slate-400">(off)</span>}
                </p>
                <p data-testid={`api-stat-${label.toLowerCase()}`} className={`mt-1 text-2xl font-black ${mismatch && label === "ExtraPe" && isPrimarySankmo ? "text-amber-600" : colorCls}`}>
                  {count}
                </p>
                <p className="mt-1 text-xs text-slate-500">
                  {isSlow ? "via Telegram — up to 8 s" : "fast HTTP API"}
                </p>
              </div>
            );
          })}
        </div>

        {/* Mismatch warning: Sankmo is priority 1 but ExtraPe is winning most conversions */}
        {mismatch && (
          <div className="mb-5 rounded-xl border border-amber-300 bg-amber-50 p-3.5 text-xs text-amber-900">
            <span className="font-semibold">⚠ Sankmo is set as priority 1, but ExtraPe is converting more links.</span>{" "}
            Sankmo (via Telegram) can take 5–8 s per link. ExtraPe now waits 7 s before it kicks in as fallback, so Sankmo
            should win if it responds in time. If you still see ExtraPe winning, check that your Telegram session is active
            and Sankmo bot is responding quickly.
          </div>
        )}

        {/* Converter breakdown circles + bar */}
        {summary && summary.converted > 0 && (
          <ServiceBreakdown by_service={summary.by_service} total_converted={summary.converted} />
        )}

        {/* Top stores */}
        {stores.length > 0 && (
          <div className="mb-4 flex flex-wrap items-center gap-1.5 text-xs">
            <span className="mr-1 font-semibold text-slate-600">Top stores:</span>
            {stores.map(([store, count]) => (
              <span key={store} className="rounded-full border border-slate-200 bg-white px-2.5 py-0.5 font-medium text-slate-700">
                {store} ({count})
              </span>
            ))}
          </div>
        )}

        {/* Skipped / Failed card */}
        {summary && (summary.own + summary.failed + summary.unsupported) > 0 && (
          <div className="mb-4 rounded-xl border border-slate-200 bg-[#F5F2EA] p-3.5 text-xs text-slate-600">
            <span className="font-semibold">Not converted:</span>{" "}
            {summary.own > 0 && <span>{summary.own} already yours · </span>}
            {summary.failed > 0 && <span className="text-rose-600">{summary.failed} failed · </span>}
            {summary.unsupported > 0 && <span>{summary.unsupported} unsupported</span>}
            {summary.cached > 0 && <span className="ml-2 text-emerald-600">({summary.cached} served from cache)</span>}
          </div>
        )}

        {/* Filters + search */}
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap gap-1.5">
            {FILTERS.map(([key, label]) => (
              <button
                key={key}
                type="button"
                data-testid={`api-filter-${key}`}
                onClick={() => setFilter(key)}
                className={`rounded-full border px-3 py-1 text-xs font-semibold transition-colors ${
                  filter === key
                    ? "border-slate-900 bg-slate-900 text-white"
                    : "border-slate-300 bg-white text-slate-700 hover:bg-slate-100"
                }`}
              >
                {label}
              </button>
            ))}
          </div>
          <div className="relative w-full sm:w-72">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <Input
              data-testid="api-dashboard-search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter by URL, store, or site…"
              className={`${fieldCls} pl-8 text-xs`}
            />
          </div>
        </div>

        {/* Log rows */}
        <div className="space-y-2">
          {filtered.map((row) => (
            <div
              key={row.id}
              data-testid={`api-log-${row.id}`}
              className="space-y-1.5 rounded-xl border border-slate-200 bg-[#F5F2EA] p-3 text-sm"
            >
              <div className="flex flex-wrap items-center gap-2">
                <span className={`rounded-full px-2 py-0.5 font-mono text-[10px] uppercase ${STATUS_CLS[row.status] || ""}`}>
                  {STATUS_LABEL[row.status] || row.status}
                </span>
                <span className="font-semibold">@{row.store || "Unknown"}</span>
                {row.service && row.status === "converted" && (
                  <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${SERVICE_CLS[row.service] || "bg-slate-100 text-slate-700"}`}>
                    via {row.service}
                  </span>
                )}
                {row.cached && (
                  <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-800">
                    cached
                  </span>
                )}
                {row.mode && (
                  <span className="rounded-full bg-sky-50 px-2 py-0.5 font-mono text-[10px] text-sky-800">
                    {row.mode}
                  </span>
                )}
                {row.caller && (
                  <span className="max-w-xs truncate rounded-full bg-white px-2 py-0.5 text-[11px] text-slate-600" title={row.caller}>
                    {row.caller}
                  </span>
                )}
                <span className="font-mono text-[11px] text-slate-500">
                  {formatKolkata(row.created_at)}
                  {row.ms != null ? ` · ${row.ms}ms` : ""}
                </span>
              </div>

              <LinkRow label="Input" url={row.original} />
              <LinkRow label="Clean" url={row.cleaned} />
              <LinkRow label="Your link" url={row.converted} onCopy={row.converted ? copy : undefined} />

              {row.status === "own" && (
                <p className="text-xs text-amber-800">Already your affiliate link — not converted again.</p>
              )}
              {row.error && row.status !== "own" && <p className="text-xs text-rose-600">{row.error}</p>}
              {(row as any).debug_info && <p className="text-xs text-slate-400 font-mono">{(row as any).debug_info}</p>}
            </div>
          ))}

          {!loading && filtered.length === 0 && (
            <p data-testid="api-dashboard-empty" className="text-sm text-slate-500">
              {logs.length === 0
                ? "No external API conversions logged yet. Requests to POST /api/public/v1/convert will appear here."
                : "No conversions match your current filter."}
            </p>
          )}
        </div>
      </Panel>
    </div>
  );
};
