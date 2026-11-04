// Logs.tsx —— Maintenance → Logs（System / Received postbacks / S2S / Traffic / SSL）。
// 数据全部来自现有只读端点；没有出站 S2S 日志与日志清理能力，显式标注而不是伪造空表。
import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";

import { fetchClicks } from "../../lib/clicks";
import { fetchConversions } from "../../lib/conversions";
import { apiFetch } from "../../lib/api";

interface RollupRun {
  hour: string;
  rows: number;
  ok: boolean;
  error: string | null;
  updatedAt: string;
}

interface LogRow {
  ts: string;
  level: string;
  context: string;
  message: string;
}

const TABS = ["System", "Received postbacks", "S2S postbacks", "Traffic log", "SSL"] as const;
type Tab = (typeof TABS)[number];

const SINCE_7D = new Date(Date.now() - 7 * 24 * 3600_000).toISOString();

export default function Logs() {
  const [tab, setTab] = useState<Tab>("System");
  const [search, setSearch] = useState("");

  const rollup = useQuery({
    queryKey: ["rollup-status"],
    queryFn: () => apiFetch<{ ok: true; runs: RollupRun[] }>("/api/admin/rollup/status"),
    retry: false,
    enabled: tab === "System",
  });
  const conversions = useQuery({
    queryKey: ["maintenance-received"],
    queryFn: () => fetchConversions({ sinceIso: SINCE_7D, limit: 100 }),
    retry: false,
    enabled: tab === "Received postbacks",
  });
  const clicks = useQuery({
    queryKey: ["maintenance-traffic"],
    queryFn: () => fetchClicks({ sinceIso: SINCE_7D, limit: 100 }),
    retry: false,
    enabled: tab === "Traffic log",
  });

  const rows = useMemo<LogRow[]>(() => {
    if (tab === "System") {
      return (rollup.data?.runs ?? []).map((r) => ({
        ts: r.updatedAt,
        level: r.ok ? "OK" : "ERROR",
        context: "rollup",
        message: `${r.hour} · ${r.rows} rows${r.error ? ` · ${r.error}` : ""}`,
      }));
    }
    if (tab === "Received postbacks") {
      return (conversions.data?.rows ?? []).map((r) => ({
        ts: r.createdAt,
        level: r.status === "rejected" ? "REJECTED" : "APPROVED",
        context: "postback",
        message: `${r.conversionId} · click ${r.clickId} · ${r.revenue} revenue`,
      }));
    }
    if (tab === "Traffic log") {
      return (clicks.data?.rows ?? []).map((r) => ({
        ts: r.ts,
        level: r.isBot ? "BOT" : "CLICK",
        context: r.campaignId || "—",
        message: `${r.clickId} · ${r.country ?? "—"} · ${r.device ?? "—"} · offer ${r.offerId ?? "—"}`,
      }));
    }
    if (tab === "SSL") {
      return [
        {
          ts: new Date().toISOString(),
          level: "OK",
          context: "cloudflare",
          message: "TLS certificate and renewal are managed by Cloudflare for the custom domain.",
        },
      ];
    }
    return [];
  }, [tab, rollup.data, conversions.data, clicks.data]);

  const filtered = useMemo(() => {
    const t = search.trim().toLowerCase();
    return t ? rows.filter((r) => `${r.ts} ${r.level} ${r.context} ${r.message}`.toLowerCase().includes(t)) : rows;
  }, [rows, search]);

  const active = tab === "System" ? rollup : tab === "Received postbacks" ? conversions : tab === "Traffic log" ? clicks : null;
  const error = tab === "System" ? rollup.error : tab === "Received postbacks" ? conversions.error : tab === "Traffic log" ? clicks.error : null;
  const loading = tab === "System" ? rollup.isLoading : tab === "Received postbacks" ? conversions.isLoading : tab === "Traffic log" ? clicks.isLoading : false;

  return (
    <section data-testid="maintenance-logs">
      <header className="mb-4 flex items-center gap-4">
        <h1 className="page-title mb-0">Logs</h1>
        <a className="tc-link inline-flex items-center gap-1" href="#" onClick={(e) => e.preventDefault()}>
          How to work with logs?
        </a>
      </header>

      <div className="mb-4 flex flex-wrap gap-6 border-b border-[#E0E0E0] text-sm">
        {TABS.map((t) => (
          <button
            key={t}
            type="button"
            onClick={() => setTab(t)}
            className={`-mb-px border-b-2 px-1 pb-2 ${
              tab === t ? "border-[#212121] font-medium text-[#212121]" : "border-transparent text-[#6D7174]"
            }`}
          >
            {t}
          </button>
        ))}
      </div>

      <div className="mb-3 flex flex-wrap items-center gap-2">
        <input
          aria-label="日志搜索"
          className="tc-input w-[464px]"
          placeholder="Search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <button type="button" className="tc-btn ml-auto" onClick={() => void active?.refetch()} disabled={!active}>
          Reload
        </button>
        <button
          type="button"
          className="tc-btn border-[#E24B71] bg-[#E24B71] text-white hover:brightness-95"
          disabled
          title="Log cleanup is not implemented (F7)"
        >
          Clean log
        </button>
      </div>

      {error && (
        <p role="alert" className="mb-2 text-sm text-red-700">
          Load failed: {(error as Error).message}
        </p>
      )}

      <div className="overflow-x-auto border-y border-[#E0E0E0]">
        <table className="tc-table" data-testid="logs-table">
          <thead>
            <tr>
              <th className="w-[180px]">Date and time</th>
              <th className="w-[90px]">Level</th>
              <th className="w-[120px]">Context</th>
              <th>Message</th>
            </tr>
          </thead>
          <tbody>
            {loading && (
              <tr>
                <td colSpan={4}>Loading…</td>
              </tr>
            )}
            {!loading && filtered.length === 0 && (
              <tr>
                <td colSpan={4} className="py-6 text-center text-[#9E9E9E]">
                  {tab === "S2S postbacks"
                    ? "No S2S postback log: outbound postbacks are not implemented yet (F7)."
                    : tab === "SSL"
                      ? ""
                      : "No data"}
                </td>
              </tr>
            )}
            {!loading &&
              filtered.map((r, i) => (
                <tr key={`${r.ts}-${i}`}>
                  <td className="align-top">{r.ts}</td>
                  <td
                    className={`align-top ${
                      r.level === "ERROR" || r.level === "REJECTED" ? "text-[#E24B71]" : "text-[#6D7174]"
                    }`}
                  >
                    {r.level}
                  </td>
                  <td className="align-top">{r.context}</td>
                  <td className="whitespace-normal py-2 align-top text-[#6D7174]">{r.message}</td>
                </tr>
              ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
