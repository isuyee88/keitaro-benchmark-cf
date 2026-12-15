// IntegrationDetail.tsx —— /integrations/:slug 说明页。
// F-INT-01：所有集成卡片都可进入详情；未实现的能力如实说明，不再展示禁用假控件（Add account/Search/空账户表）。
// CAPI 集成在本页给出跳回 Integrations 配置卡片的入口；静态集成说明当前边界与可用替代路径。
import { Link, useParams } from "react-router";

const NAMES: Record<string, string> = {
  "google-ads": "Google Ads",
  tiktok: "TikTok",
  "facebook-cost": "Facebook",
  "facebook-conversion": "Facebook",
  cloudflare: "Cloudflare",
  namecheap: "Namecheap",
};

const CAPI_SLUGS = new Set(["google-ads", "tiktok", "facebook-conversion"]);

const STATIC_NOTES: Record<string, string> = {
  "facebook-cost":
    "Automatic Facebook ad-cost pulls are not implemented yet. Campaign costs can be configured separately; conversions can be sent via POST /api/postback.",
  cloudflare:
    "Domain proxying and edge delivery can be managed from the Domains page. Automatic account linking and setup are not implemented yet.",
  namecheap:
    "Namecheap is an external domain registrar. Register domains outside this console; account linking is not implemented yet.",
};

export default function IntegrationDetail() {
  const { slug = "" } = useParams();
  const name = NAMES[slug] ?? "this integration";
  const isCapi = CAPI_SLUGS.has(slug);

  return (
    <section data-testid="integration-detail">
      <h1 className="page-title">How to integrate with {name}?</h1>

      {isCapi ? (
        <div
          className="mt-4 max-w-2xl rounded-md border border-[var(--tc-border)] bg-[var(--tc-surface-muted)] p-4 text-sm text-[var(--tc-text)]"
          data-testid="integration-detail-capi"
        >
          <p>
            {name} conversion events are configured inline on the Integrations page. Open the {name} card to enable
            conversion events, send a test event, or sync recent conversions.
          </p>
          <p className="mt-2 text-[var(--tc-text-muted)]">
            Only saved configuration drives status badges, tests and syncs.
          </p>
          <Link className="tc-link mt-3 inline-block font-medium" to="/integrations">
            Open integration settings
          </Link>
        </div>
      ) : (
        <div
          className="mt-4 max-w-2xl rounded-md border border-[var(--tc-border)] bg-[var(--tc-surface-muted)] p-4 text-sm text-[var(--tc-text)]"
          data-testid="integration-detail-not-implemented"
        >
          <p className="font-medium">Not implemented yet</p>
          <p className="mt-1 text-[var(--tc-text-muted)]">{STATIC_NOTES[slug] ?? STATIC_NOTES["facebook-cost"]}</p>
        </div>
      )}

      <Link className="tc-link mt-4 inline-block" to="/integrations">
        ← All integrations
      </Link>
    </section>
  );
}
