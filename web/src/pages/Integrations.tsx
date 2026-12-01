// Integrations.tsx —— 一级导航 Integrations（参考为 6 张卡片 + Suggest integration）。
// 第三方品牌只以文字出现，不使用其 logo/商标素材。
// #474：标题/说明/建议链接/页脚跟随语言（品牌名保持原文）；A10 品牌名前景色同时满足 4 主题对比度。
import { useTranslation } from "react-i18next";
import { Link } from "react-router";

const CARDS = [
  {
    slug: "google-ads",
    name: "Google Ads",
    tiles: ["G"],
    tone: "text-[#4285F4]",
    description: "Receiving costs and sending conversions to Google Ads",
    descriptionKey: "shell.integrations.card.google-ads",
  },
  {
    slug: "tiktok",
    name: "TikTok",
    tiles: ["T"],
    // #549 A10：浅色保留品牌黑 #111111；深色/高对比深色改用主题反白文字
    //（#111111 在 #2a2a2e/#141416 上仅 ≈1.3:1 / 1.0:1，远低于大字 3:1）。
    tone: "text-[#111111] dark:text-[var(--tc-text-invert)]",
    description: "Receiving costs and sending conversions to TikTok",
    descriptionKey: "shell.integrations.card.tiktok",
  },
  {
    slug: "facebook-cost",
    name: "Facebook",
    tiles: ["F"],
    tone: "text-[#1877F2]",
    description: "Setting up integration to receive ad campaign costs from Facebook via API",
    descriptionKey: "shell.integrations.card.facebook-cost",
  },
  {
    slug: "facebook-conversion",
    name: "Facebook",
    tiles: ["F"],
    tone: "text-[#1877F2]",
    description: "Setting up integration to send conversions to Facebook via the API",
    descriptionKey: "shell.integrations.card.facebook-conversion",
  },
  {
    slug: "cloudflare",
    name: "Cloudflare",
    tiles: ["C"],
    // #549 A10：浅色用加深品牌橙（#C2410C 在 #fff/#fafafa 上 ≈5.0:1）；
    // 深色/高对比深色保留品牌橙 #F38020（在 #232326/#141416 上 ≈6.1:1 起）。
    tone: "text-[#C2410C] dark:text-[#F38020]",
    description: "Domain proxying and edge delivery",
    descriptionKey: "shell.integrations.card.cloudflare",
  },
  {
    slug: "namecheap",
    name: "Namecheap",
    tiles: ["N"],
    tone: "text-[#DE3723]",
    description: "Affordable domain registrar",
    descriptionKey: "shell.integrations.card.namecheap",
  },
];

export default function Integrations() {
  const { t } = useTranslation();
  return (
    <section data-testid="integrations-page">
      <header className="mb-5 flex items-center gap-4">
        <h1 className="page-title mb-0">{t("shell.nav.Integrations")}</h1>
        <a
          className="tc-link ml-auto inline-flex items-center gap-1"
          href="mailto:support@example.com?subject=Suggest%20integration"
        >
          {t("shell.integrations.suggest")}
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
            <p className="mt-4 text-sm leading-5 text-[var(--tc-text)]">
              {t(c.descriptionKey, { defaultValue: c.description })}
            </p>
          </Link>
        ))}
      </div>

      <p className="mt-6 text-xs text-[var(--tc-text-muted)]">{t("shell.integrations.note")}</p>
    </section>
  );
}
