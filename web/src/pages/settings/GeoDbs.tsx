// GeoDbs.tsx —— Settings → Geo DBs（只读：Cloudflare 请求地理信息，无需下载数据库）。
import { useState } from "react";

import { SettingsShell } from "./SettingsShell";

const ROWS = [
  { name: "Cloudflare request.cf", path: "request.cf.country / region / city / asn", status: "OK", type: "Country · Region · City · ASN", updated: "realtime" },
  { name: "Cloudflare Bot Management", path: "request.cf.botManagement", status: "OK", type: "Bot detection", updated: "realtime" },
  { name: "MaxMind-style third-party DBs", path: "not installed", status: "—", type: "External DB", updated: "—" },
];

export default function GeoDbs() {
  const [tab, setTab] = useState<"databases" | "settings">("databases");

  return (
    <SettingsShell title="Geo DBs" help="How to work with GEO databases?" wide>
      <div className="mb-4 flex gap-6 border-b border-[#E0E0E0] text-sm">
        {(["databases", "settings"] as const).map((t) => (
          <button
            key={t}
            type="button"
            onClick={() => setTab(t)}
            className={`-mb-px border-b-2 px-1 pb-2 capitalize ${
              tab === t ? "border-[#212121] font-medium text-[#212121]" : "border-transparent text-[#6D7174]"
            }`}
          >
            {t}
          </button>
        ))}
      </div>

      {tab === "databases" ? (
        <>
          <button type="button" className="tc-btn" disabled title="Geo data is provided by Cloudflare at the edge">
            Update all
          </button>
          <div className="mt-3 overflow-x-auto border-y border-[#E0E0E0]">
            <table className="tc-table" data-testid="geo-dbs-table">
              <thead>
                <tr>
                  <th>Name</th>
                  <th className="w-[110px]">Status</th>
                  <th className="w-[260px]">Type</th>
                  <th className="w-[140px]">Updated</th>
                </tr>
              </thead>
              <tbody>
                {ROWS.map((r) => (
                  <tr key={r.name}>
                    <td>
                      <div>{r.name}</div>
                      <div className="text-xs text-[#9E9E9E]">{r.path}</div>
                    </td>
                    <td className={r.status === "OK" ? "text-[#65C367]" : "text-[#E24B71]"}>{r.status}</td>
                    <td>{r.type}</td>
                    <td>{r.updated}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-3 text-xs text-[#9E9E9E]">
            Geo lookup happens in the Worker via <code>request.cf</code>; there is no downloadable database to update.
          </p>
        </>
      ) : (
        <div className="space-y-3 text-sm text-[#6D7174]">
          <p>Country, region, city and ASN come from Cloudflare&apos;s request metadata at the edge.</p>
          <p>Bot detection and IP reputation are handled by Cloudflare Bot Management when enabled on the zone.</p>
          <p>No API keys are required. Provider-specific DB files from the reference system are not applicable.</p>
        </div>
      )}
    </SettingsShell>
  );
}
