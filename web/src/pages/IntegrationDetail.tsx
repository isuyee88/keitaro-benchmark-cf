// IntegrationDetail.tsx —— /integrations/:slug 专题页（参考：文档入口 + Add account + Search + 账户表）。
import { Link, useParams } from "react-router";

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
          title="OAuth/API account linking is not implemented (F7)"
        >
          Add account
        </button>
        <input aria-label="Search account" className="tc-input w-[240px]" placeholder="Search account" disabled />
      </div>

      <div className="mt-4 border-y border-[var(--tc-border)]">
        <table className="tc-table">
          <thead>
            <tr>
              <th>Name</th>
              <th>Status</th>
              <th>Next update</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td colSpan={3} className="py-10 text-center text-[var(--tc-text-muted)]">
                No accounts connected.
              </td>
            </tr>
          </tbody>
        </table>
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
