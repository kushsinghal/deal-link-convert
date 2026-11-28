import { useEffect, useState } from "react";
import { ArrowUp, ArrowDown } from "lucide-react";
import { toast } from "sonner";
import { api, errMsg } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Panel, ghostBtn } from "./Panel";

const NAMES: Record<string, string> = { extrape: "ExtraPe", sankmo: "Sankmo (via Telegram — may be slow)", earnkaro: "EarnKaro" };
const SHORT: Record<string, string> = { extrape: "ExtraPe", sankmo: "Sankmo", earnkaro: "EarnKaro" };
const ALL_CONVERTERS = ["extrape", "sankmo", "earnkaro"];

type Props = { onOrderChange?: (order: string[], disabled: string[]) => void };

export const ApiConverterOrderPanel = ({ onOrderChange }: Props) => {
  const [order, setOrder] = useState<string[]>(["extrape", "sankmo", "earnkaro"]);
  const [disabled, setDisabled] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);

  const load = async () => {
    try {
      const { data } = await api.get("/settings");
      const o: string[] = data.api_converter_order?.length ? data.api_converter_order : ["extrape", "sankmo", "earnkaro"];
      const d: string[] = data.api_converter_disabled || [];
      setOrder(o);
      setDisabled(d);
      onOrderChange?.(o, d);
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { void load(); }, []);

  const save = async (nextOrder: string[], nextDisabled: string[]) => {
    try {
      await api.put("/settings", { api_converter_order: nextOrder, api_converter_disabled: nextDisabled });
      setOrder(nextOrder);
      setDisabled(nextDisabled);
      onOrderChange?.(nextOrder, nextDisabled);
      toast.success("API converter order saved");
    } catch (e) {
      toast.error(errMsg(e));
    }
  };

  const move = (i: number, dir: -1 | 1) => {
    const next = [...order];
    const tmp = next[i] as string;
    next[i] = next[i + dir] as string;
    next[i + dir] = tmp;
    void save(next, disabled);
  };

  const toggle = (k: string, on: boolean) => {
    const next = on ? disabled.filter((x) => x !== k) : [...disabled, k];
    // Need at least one enabled
    const enabled = order.filter((x) => !next.includes(x));
    if (enabled.length === 0) { toast.error("Keep at least one converter switched on"); return; }
    void save(order, next);
  };

  const addConverter = (k: string) => {
    if (order.includes(k)) return;
    void save([...order, k], disabled);
  };

  const removeConverter = (k: string) => {
    if (order.length <= 1) { toast.error("Keep at least one converter"); return; }
    void save(order.filter((x) => x !== k), disabled.filter((x) => x !== k));
  };

  if (loading) return <div className="rounded-2xl border border-slate-300 bg-white p-5 text-sm text-slate-500">Loading API converter order…</div>;

  const hidden = ALL_CONVERTERS.filter((k) => !order.includes(k));

  return (
    <Panel
      testid="api-converter-order-panel"
      title="API Converter Order"
      desc="Priority order used when your other websites call POST /api/public/v1/convert. The next converter is tried only if the one above fails. Sankmo goes via Telegram and can take up to 8 seconds — put it after ExtraPe unless you need it first."
    >
      <ol className="space-y-2">
        {order.map((k, i) => (
          <li
            key={k}
            data-testid={`api-order-item-${k}`}
            className="flex flex-wrap items-center gap-3 rounded-xl border border-slate-200 bg-[#F5F2EA] px-3 py-2.5"
          >
            <span className="w-6 text-sm font-bold text-slate-500">{i + 1}.</span>
            <div className="flex flex-1 flex-col min-w-0">
              <span className={`text-sm font-semibold ${disabled.includes(k) ? "text-slate-400 line-through" : ""}`}>
                {SHORT[k] || k}
              </span>
              {k === "sankmo" && !disabled.includes(k) && (
                <span className="text-[11px] text-amber-700">⚠ Telegram-based — allow up to 8 s per link</span>
              )}
            </div>
            <Switch
              aria-label={`Use ${SHORT[k]} in API`}
              data-testid={`api-order-switch-${k}`}
              checked={!disabled.includes(k)}
              onCheckedChange={(v) => toggle(k, v)}
            />
            <Button
              size="icon"
              aria-label={`Move ${SHORT[k]} up`}
              data-testid={`api-order-up-${k}`}
              className={ghostBtn}
              disabled={i === 0}
              onClick={() => move(i, -1)}
            >
              <ArrowUp className="h-4 w-4" />
            </Button>
            <Button
              size="icon"
              aria-label={`Move ${SHORT[k]} down`}
              data-testid={`api-order-down-${k}`}
              className={ghostBtn}
              disabled={i === order.length - 1}
              onClick={() => move(i, 1)}
            >
              <ArrowDown className="h-4 w-4" />
            </Button>
            <Button
              size="icon"
              aria-label={`Remove ${SHORT[k]}`}
              data-testid={`api-order-remove-${k}`}
              className={`${ghostBtn} text-rose-500 hover:text-rose-700`}
              disabled={order.length <= 1}
              onClick={() => removeConverter(k)}
              title="Remove from API order"
            >
              ✕
            </Button>
          </li>
        ))}
      </ol>

      {hidden.length > 0 && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <span className="text-xs text-slate-500">Add:</span>
          {hidden.map((k) => (
            <button
              key={k}
              type="button"
              data-testid={`api-order-add-${k}`}
              onClick={() => addConverter(k)}
              className="rounded-full border border-slate-300 bg-white px-3 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-100"
            >
              + {SHORT[k] || k}
            </button>
          ))}
        </div>
      )}

      <p className="mt-3 text-xs text-slate-500">
        Default: ExtraPe first (fastest), Sankmo as fallback (8 s timeout via Telegram), EarnKaro last.
        Drag the arrows to change priority. Sankmo goes via Telegram and can be slow — put it after ExtraPe unless you need it first.
      </p>
    </Panel>
  );
};
