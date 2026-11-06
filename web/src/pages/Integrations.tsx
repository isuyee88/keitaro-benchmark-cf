// Integrations.tsx —— 一级导航 Integrations（参考为 6 张卡片 + Suggest integration）。
// 第三方品牌只以文字出现，不使用其 logo/商标素材。
import { Link } from "react-router";

const CARDS = [
  {
    slug: "google-ads",
    name: "Google Ads",
    tiles: ["G"],
    tone: "text-[#4285F4]",
    description: "Receiving costs and sending conversions to Google Ads",
  },
  {
    slug: "tiktok",
    name: "TikTok",
    tiles: ["T"],
    tone: "text-[#111111]",
    description: "Receiving costs and sending conversions to TikTok",
  },
  {
    slug: "facebook-cost",
    name: "Facebook",
    tiles: ["F"],
    tone: "text-[#1877F2]",
    description: "Setting up integration to receive ad campaign costs from Facebook via API",
  },
  {
    slug: "facebook-conversion",
    name: "Facebook",
    tiles: ["F"],
    tone: "text-[#1877F2]",
    description: "Setting up integration to send conversions to Facebook via the API",
  },
  {
    slug: "cloudflare",
    name: "Cloudflare",
    tiles: ["C"],
    tone: "text-[#F38020]",
    description: "Domain proxying and edge delivery",
  },
  {
    slug: "namecheap",
    name: "Namecheap",
    tiles: ["N"],
    tone: "text-[#DE3723]",
    description: "Affordable domain registrar",
  },
];

export default function Integrations() {
  return (
    <section data-testid="integrations-page">
      <header className="mb-5 flex items-center gap-4">
        <h1 className="page-title mb-0">Integrations</h1>
        <a
          className="tc-link ml-auto inline-flex items-center gap-1"
          href="mailto:support@example.com?subject=Suggest%20integration"
        >
          Suggest integration
        </a>
      </header>

      <div className="grid gap-5 sm:grid-cols-2 xl:grid-cols-4">
        {CARDS.map((c) => (
          <Link
            key={c.slug}
            to={`/integrations/${c.slug}`}
            className="min-h-[224px] rounded-md border border-[var(--tc-border)] bg-[var(--tc-surface-muted)] p-5 transition hover:border-[var(--tc-border-strong)]"
            data-testid={`integration-${c.slug}`}
          >
            <div className="flex min-h-[92px] items-center justify-center gap-2">
              <span
                className={`grid h-10 w-10 place-items-center rounded-full bg-[var(--tc-surface)] text-xl font-semibold shadow-sm ${c.tone}`}
              >
                {c.tiles[0]}
              </span>
              <span className={`text-2xl font-semibold ${c.tone}`}>{c.name}</span>
            </div>
            <p className="mt-4 text-sm leading-5 text-[var(--tc-text)]">{c.description}</p>
          </Link>
        ))}
      </div>

      <p className="mt-6 text-xs text-[var(--tc-text-muted)]">
        Cards mirror the reference integration catalog. Account connection and cost/conversion sync are not implemented
        yet (F7, issue #8); each card opens a read-only detail page.
      </p>
    </section>
  );
}
