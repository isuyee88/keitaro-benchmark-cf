// IntegrationDetail.tsx —— /integrations/:slug 专题页（参考：文档入口 + Add account + Search + 账户表）。
import { Link, useParams } from "react-router";

import TcDataTable from "../components/TcDataTable";

const NAMES: Record<string, string> = {
  "google-ads": "Google Ads",
  tiktok: "TikTok",
  "facebook-cost": "Facebook",
  "facebook-conversion": "Facebook",
  cloudflare: "Cloudflare",
  namecheap: "Namecheap",
};

export default function IntegrationDetail() {
  const { slug = "" } = useParams();
  const name = NAMES[slug] ?? "Integration";

  return (
    <section data-testid="integration-detail">
      <h1 className="page-title">How to integrate with {name}?</h1>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button
          type="button"
          className="tc-btn tc-btn-primary"
          disabled
          title="OAuth/API account linking is not implemented yet"
        >
          Add account
        </button>
        <input aria-label="Search account" className="tc-input w-[240px]" placeholder="Search account" disabled />
      </div>

      <div className="mt-4 border-y border-[var(--tc-border)]">
        <TcDataTable
          rows={[] as Array<{ id: string; name: string; status: string; nextUpdate: string }>}
          getKey={(row) => row.id}
          emptyText="No accounts connected."
          resizableColumns
          storeColumnsKey="integration-detail.columns.v1"
          columnToggleKey="integration-detail.columns-visible.v1"
          columns={[
            { accessor: "name", title: "Name" },
            { accessor: "status", title: "Status" },
            { accessor: "nextUpdate", title: "Next update" },
          ]}
        />
      </div>

      <p className="mt-4 text-sm text-[var(--tc-muted)]">
        Automatic account linking, cost pulls and conversion push for this integration are not implemented yet. Campaign
        costs can be configured separately; conversions can be sent via <code>POST /api/postback</code>.
      </p>
      <Link className="tc-link mt-4 inline-block" to="/integrations">
        ← All integrations
      </Link>
    </section>
  );
}
