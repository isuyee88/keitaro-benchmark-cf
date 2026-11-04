// Archive.tsx —— Maintenance → Archive。
// 本仓删除是硬删除，没有 archived_at 软删除列，因此归档列表不可能有数据；
// 保留参考 IA（7 个对象 tab + Delete all archive）并如实说明，不伪造空表为“功能已对齐”。
import { useState } from "react";

const TABS = ["Campaigns", "Flows", "Offers", "Landing Pages", "Traffic Sources", "Affiliate Networks", "Domains", "Users"];

export default function Archive() {
  const [tab, setTab] = useState(TABS[0]);

  return (
    <section data-testid="maintenance-archive">
      <header className="mb-4 flex items-center gap-4">
        <h1 className="page-title mb-0">Archive</h1>
        <a className="tc-link inline-flex items-center gap-1" href="#" onClick={(e) => e.preventDefault()}>
          How to work with archive?
        </a>
        <button type="button" className="tc-link ml-auto text-[#E24B71]" disabled title="Archive is not implemented (F7)">
          Delete all archive
        </button>
      </header>

      <p className="mb-4 rounded-md bg-[#FFF7E6] px-4 py-3 text-sm text-[#8A6D3B]">
        Archive is not implemented yet: deletes are permanent and no soft-delete column exists. This page mirrors the
        reference information architecture; a real archive requires schema + restore flow (F7, issue #7).
      </p>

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

      <p className="py-16 text-center text-sm text-[#9E9E9E]">The {tab} archive is empty.</p>
    </section>
  );
}
