// Templates.tsx —— Settings → Templates：流量源/联盟参数模板库（只读，由 MaxConv 同步脚本推导）。
// 服务端：app_settings('templates')，GET /api/admin/settings 下发；本页不保存，改走仓库内同步脚本。
import { useState } from "react";

import Modal from "../../components/Modal";
import type { NetworkTemplate, SourceTemplate } from "../../lib/settings";
import { SettingsShell } from "./SettingsShell";

type Selected = SourceTemplate | NetworkTemplate;

function tabClass(active: boolean): string {
  return `-mb-px border-b-2 px-1 pb-2 ${
    active ? "border-[#212121] font-medium text-[#212121]" : "border-transparent text-[#6D7174]"
  }`;
}

export default function Templates({
  sources,
  networks,
}: {
  sources: SourceTemplate[];
  networks: NetworkTemplate[];
}) {
  const [tab, setTab] = useState<"networks" | "sources">("networks");
  const [selected, setSelected] = useState<Selected | null>(null);

  return (
    <SettingsShell title="Templates" help="How to work with templates?" wide>
      <div className="mb-4 flex gap-6 border-b border-[#E0E0E0] text-sm">
        <button type="button" onClick={() => setTab("networks")} data-testid="templates-tab-networks" className={tabClass(tab === "networks")}>
          Affiliate networks ({networks.length})
        </button>
        <button type="button" onClick={() => setTab("sources")} data-testid="templates-tab-sources" className={tabClass(tab === "sources")}>
          Traffic sources ({sources.length})
        </button>
      </div>

      <p className="mb-3 rounded bg-[#F5F5F5] px-3 py-2 text-xs text-[#6D7174]">
        Derived from the MaxConv traffic-tracking platform (no upstream template API). Refresh with{" "}
        <code>node ops/scripts/dev/sync-maxconv.mjs templates</code>.
      </p>

      {tab === "networks" ? (
        <div className="overflow-x-auto border-y border-[#E0E0E0]">
          <table className="tc-table" data-testid="templates-networks-table">
            <thead>
              <tr>
                <th>Name</th>
                <th className="w-[110px]">Method</th>
                <th className="w-[240px]">Click-ID parameter</th>
                <th className="w-[220px]">Postback holders</th>
                <th className="w-[90px]">Records</th>
              </tr>
            </thead>
            <tbody>
              {networks.map((t) => {
                const holders = [t.postbackHolder.clid, t.postbackHolder.payout, t.postbackHolder.txid, t.postbackHolder.event]
                  .filter(Boolean)
                  .join(" · ");
                return (
                  <tr key={t.id}>
                    <td>
                      <button type="button" className="tc-link text-left" onClick={() => setSelected(t)}>
                        {t.name}
                      </button>
                    </td>
                    <td>{t.preferMethod ?? "—"}</td>
                    <td className="font-mono text-xs">
                      {t.autoClickId.enable
                        ? `${t.autoClickId.clidParam || "(param)"} = ${t.autoClickId.suffix || "(suffix)"}`
                        : "—"}
                    </td>
                    <td className="font-mono text-xs">{holders || "—"}</td>
                    <td>{t.basedOn.length}</td>
                  </tr>
                );
              })}
              {networks.length === 0 && (
                <tr>
                  <td colSpan={5} className="text-center text-[#9E9E9E]">
                    No data
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="overflow-x-auto border-y border-[#E0E0E0]">
          <table className="tc-table" data-testid="templates-sources-table">
            <thead>
              <tr>
                <th>Name</th>
                <th className="w-[80px]">Slots</th>
                <th className="w-[130px]">Transfer mode</th>
                <th className="w-[280px]">Parameters</th>
                <th className="w-[90px]">Records</th>
              </tr>
            </thead>
            <tbody>
              {sources.map((t) => (
                <tr key={t.id}>
                  <td>
                    <button type="button" className="tc-link text-left" onClick={() => setSelected(t)}>
                      {t.name}
                    </button>
                  </td>
                  <td>{t.slots.length}</td>
                  <td>{t.transMode ?? "—"}</td>
                  <td className="font-mono text-xs">
                    {t.slots
                      .slice(0, 4)
                      .map((s) => s.parameter)
                      .join(" · ")}
                    {t.slots.length > 4 ? " …" : ""}
                  </td>
                  <td>{t.basedOn.length}</td>
                </tr>
              ))}
              {sources.length === 0 && (
                <tr>
                  <td colSpan={5} className="text-center text-[#9E9E9E]">
                    No data
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {selected && (
        <Modal title={selected.name} width={800} onClose={() => setSelected(null)}>
          <TemplateDetail template={selected} />
        </Modal>
      )}
    </SettingsShell>
  );
}

function TemplateDetail({ template }: { template: Selected }) {
  return (
    <div className="space-y-5 text-sm text-[#212121]">
      <div>
        <div className="mb-1 font-medium text-[#6D7174]">Applied in {template.basedOn.length} record(s)</div>
        <div className="flex flex-wrap gap-1">
          {template.basedOn.map((name) => (
            <span key={name} className="rounded bg-[#F5F5F5] px-2 py-0.5 text-xs text-[#6D7174]">
              {name}
            </span>
          ))}
        </div>
      </div>

      {"slots" in template ? (
        <>
          {template.tokenString && (
            <div>
              <div className="mb-1 font-medium text-[#6D7174]">Token string</div>
              <code className="block overflow-x-auto rounded bg-[#F5F5F5] px-2 py-1.5 font-mono text-xs">
                {template.tokenString}
              </code>
            </div>
          )}
          <div>
            <div className="mb-1 font-medium text-[#6D7174]">Parameters</div>
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-[#E0E0E0] text-left text-[#6D7174]">
                  <th className="py-1 pr-2">Slot</th>
                  <th className="py-1 pr-2">Parameter</th>
                  <th className="py-1 pr-2">Placeholder</th>
                  <th className="py-1 pr-2">Label</th>
                  <th className="py-1">Role</th>
                </tr>
              </thead>
              <tbody>
                {template.slots.map((s) => (
                  <tr key={s.key} className="border-b border-[#EEEEEE]">
                    <td className="py-1 pr-2 font-mono">{s.key}</td>
                    <td className="py-1 pr-2 font-mono">{s.parameter}</td>
                    <td className="py-1 pr-2 font-mono text-[#6D7174]">{s.placeholder || "—"}</td>
                    <td className="py-1 pr-2 text-[#6D7174]">{s.label || "—"}</td>
                    <td className="py-1 text-[#6D7174]">{s.role ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      ) : (
        <div>
          <div className="mb-1 font-medium text-[#6D7174]">Postback</div>
          <div className="space-y-1 font-mono text-xs">
            <div>Method: {template.preferMethod ?? "—"}</div>
            {template.autoClickId.enable && (
              <div>
                Click-ID: {template.autoClickId.clidParam || "—"} = {template.autoClickId.suffix || "—"}
              </div>
            )}
            {Object.entries(template.postbackHolder)
              .filter(([, v]) => v)
              .map(([k, v]) => (
                <div key={k}>
                  {k}: <span className="text-[#6D7174]">{v}</span>
                </div>
              ))}
          </div>
        </div>
      )}
    </div>
  );
}
