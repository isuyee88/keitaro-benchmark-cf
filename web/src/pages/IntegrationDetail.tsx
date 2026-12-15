// IntegrationDetail.tsx —— /integrations/:slug 说明页。
// F-INT-01：所有集成卡片都可进入详情；未实现的能力如实说明，不再展示禁用假控件（Add account/Search/空账户表）。
// CAPI 集成在本页给出跳回 Integrations 配置卡片的入口；静态集成说明当前边界与可用替代路径。
// #1549：全量 i18n（名称/品牌名保留）。
import { Link, useParams } from "react-router";
import { useTranslation } from "react-i18next";

const NAMES: Record<string, string> = {
  "google-ads": "Google Ads",
  tiktok: "TikTok",
  "facebook-cost": "Facebook",
  "facebook-conversion": "Facebook",
  cloudflare: "Cloudflare",
  namecheap: "Namecheap",
};

const CAPI_SLUGS = new Set(["google-ads", "tiktok", "facebook-conversion"]);

const STATIC_NOTES: Record<string, { key: string; defaultValue: string }> = {
  "facebook-cost": {
    key: "integrations.detail.note.facebook-cost",
    defaultValue:
      "Automatic Facebook ad-cost pulls are not implemented yet. Campaign costs can be configured separately; conversions can be sent via POST /api/postback.",
  },
  cloudflare: {
    key: "integrations.detail.note.cloudflare",
    defaultValue:
      "Domain proxying and edge delivery can be managed from the Domains page. Automatic account linking and setup are not implemented yet.",
  },
  namecheap: {
    key: "integrations.detail.note.namecheap",
    defaultValue:
      "Namecheap is an external domain registrar. Register domains outside this console; account linking is not implemented yet.",
  },
};

export default function IntegrationDetail() {
  const { t } = useTranslation();
  const { slug = "" } = useParams();
  const name = NAMES[slug] ?? t("integrations.detail.thisIntegration", { defaultValue: "this integration" });
  const isCapi = CAPI_SLUGS.has(slug);
  const note = STATIC_NOTES[slug] ?? STATIC_NOTES["facebook-cost"];

  return (
    <section data-testid="integration-detail">
      <h1 className="page-title">
        {t("integrations.detail.how", { name, defaultValue: `How to integrate with ${name}?` })}
      </h1>

      {isCapi ? (
        <div
          className="mt-4 max-w-2xl rounded-md border border-[var(--tc-border)] bg-[var(--tc-surface-muted)] p-4 text-sm text-[var(--tc-text)]"
          data-testid="integration-detail-capi"
        >
          <p>
            {t("integrations.detail.capiDesc", {
              name,
              defaultValue: `${name} conversion events are configured inline on the Integrations page. Open the ${name} card to enable conversion events, send a test event, or sync recent conversions.`,
            })}
          </p>
          <p className="mt-2 text-[var(--tc-text-muted)]">
            {t("integrations.detail.capiNote", {
              defaultValue: "Only saved configuration drives status badges, tests and syncs.",
            })}
          </p>
          <Link className="tc-link mt-3 inline-block font-medium" to="/integrations">
            {t("integrations.detail.openSettings", { defaultValue: "Open integration settings" })}
          </Link>
        </div>
      ) : (
        <div
          className="mt-4 max-w-2xl rounded-md border border-[var(--tc-border)] bg-[var(--tc-surface-muted)] p-4 text-sm text-[var(--tc-text)]"
          data-testid="integration-detail-not-implemented"
        >
          <p className="font-medium">
            {t("integrations.detail.notImplemented", { defaultValue: "Not implemented yet" })}
          </p>
          <p className="mt-1 text-[var(--tc-text-muted)]">{t(note.key, { defaultValue: note.defaultValue })}</p>
        </div>
      )}

      <Link className="tc-link mt-4 inline-block" to="/integrations">
        {t("integrations.detail.all", { defaultValue: "← All integrations" })}
      </Link>
    </section>
  );
}
