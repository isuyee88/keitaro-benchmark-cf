// GeoDbs.tsx —— Settings → Geo DBs（只读：Cloudflare 请求地理信息，无需下载数据库）。
import { useState } from "react";

import { SettingsShell } from "./SettingsShell";

const ROWS = [
  {
    name: "Cloudflare request.cf",
    path: "request.cf.country / region / city / asn",
    status: "OK",
    type: "Country · Region · City · ASN",
    updated: "realtime",
  },
  {
    name: "Cloudflare Bot Management",
    path: "request.cf.botManagement",
    status: "Not subscribed (Enterprise)",
    type: "Bot detection",
    updated: "—",
  },
  { name: "MaxMind-style third-party DBs", path: "not installed", status: "—", type: "External DB", updated: "—" },
];

export default function GeoDbs() {
  const [tab, setTab] = useState<"databases" | "settings">("databases");

  return (
    <SettingsShell title="Geo DBs" help="How to work with GEO databases?" helpTopic="geo-dbs" wide>
      <div className="mb-4 flex gap-6 border-b border-[var(--tc-border)] text-sm">
        {(["databases", "settings"] as const).map((t) => (
          <button
            key={t}
            type="button"
            onClick={() => setTab(t)}
            className={`-mb-px border-b-2 px-1 pb-2 capitalize ${
              tab === t
                ? "border-[var(--tc-text)] font-medium text-[var(--tc-text)]"
                : "border-transparent text-[var(--tc-muted)]"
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
          <div className="mt-3 overflow-x-auto border-y border-[var(--tc-border)]">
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
                      <div className="text-xs text-[var(--tc-text-muted)]">{r.path}</div>
                    </td>
                    <td className={r.status === "OK" ? "text-[var(--tc-success)]" : "text-[var(--tc-danger-accent)]"}>
                      {r.status}
                    </td>
                    <td>{r.type}</td>
                    <td>{r.updated}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-3 text-xs text-[var(--tc-text-muted)]">
            Geo lookup happens in the Worker via <code>request.cf</code>; there is no downloadable database to update.
          </p>
        </>
      ) : (
        <div className="space-y-3 text-sm text-[var(--tc-muted)]">
          <p>Country, region, city and ASN come from Cloudflare&apos;s request metadata at the edge.</p>
          <p>Bot detection and IP reputation are handled by Cloudflare Bot Management when enabled on the zone.</p>
          <p>No API keys are required. Provider-specific DB files from the reference system are not applicable.</p>
        </div>
      )}
    </SettingsShell>
  );
}
