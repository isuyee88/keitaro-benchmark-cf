// Integrations.tsx —— 一级导航 Integrations（参考为 6 张卡片 + Suggest integration）。
// #542：Facebook 转化（Meta CAPI）与 TikTok（TikTok Events API）卡片由静态说明转为
// 真实配置/出站回传：读取 /api/admin/integrations/capi 状态，内联保存/测试事件/同步。
// 第三方品牌只以文字出现，不使用其 logo/商标素材。密钥只能走 env secret，页面只显示
// “已配置/未配置”，不显示、不提交任何令牌值。
import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router";
import { useTranslation } from "react-i18next";

import { apiFetch } from "../lib/api";

type CapiPlatform = "facebook" | "tiktok" | "google";

interface CapiPlatformView {
  enabled: boolean;
  sourceId: string;
  eventName: string;
  testEventCode: string;
  cursor?: string;
}

interface CapiLogView {
  id: number;
  created_at: string;
  status: number | null;
  error: string | null;
  latency_ms: number | null;
  metadata: string | null;
}

interface CapiStatusResponse {
  ok: true;
  config: Record<CapiPlatform, CapiPlatformView>;
  tokens: Record<CapiPlatform, boolean>;
  logs: CapiLogView[];
}

interface StaticCard {
  kind: "static";
  slug: string;
  name: string;
  tiles: string[];
  tone: string;
  description: string;
}

interface CapiCard {
  kind: "capi";
  platform: CapiPlatform;
  slug: string;
  name: string;
  tiles: string[];
  tone: string;
  description: string;
}

type Card = StaticCard | CapiCard;

const CARDS: Card[] = [
  {
    kind: "capi",
    platform: "google",
    slug: "google-ads",
    name: "Google Ads / GA4",
    tiles: ["G"],
    tone: "text-[#4285F4]",
    description: "Sending conversions to Google Enhanced Conversions / GA4 Measurement Protocol",
  },
  {
    kind: "capi",
    platform: "tiktok",
    slug: "tiktok",
    name: "TikTok",
    tiles: ["T"],
    // #549 A10：浅色/深色/高对比深色统一用语义令牌（替代硬编码 #111111，在
    // #2a2a2e/#141416 上仅 ≈1.3:1 / 1.0:1，远低于大字 3:1 要求）。
    tone: "text-[var(--tc-text-strong)]",
    description: "Sending conversions to TikTok via TikTok Events API",
  },
  {
    kind: "static",
    slug: "facebook-cost",
    name: "Facebook",
    tiles: ["F"],
    tone: "text-[#1877F2]",
    description: "Setting up integration to receive ad campaign costs from Facebook via API",
  },
  {
    kind: "capi",
    platform: "facebook",
    slug: "facebook-conversion",
    name: "Facebook",
    tiles: ["F"],
    tone: "text-[#1877F2]",
    description: "Sending conversions to Facebook via the Conversions API",
  },
  {
    kind: "static",
    slug: "cloudflare",
    name: "Cloudflare",
    tiles: ["C"],
    // #549 A10：浅色用加深品牌橙（#C2410C 在 #fff/#fafafa 上 ≈5.0:1）；
    // 深色/高对比深色保留品牌橙 #F38020（在 #232326/#141416 上 ≈6.1:1 起）。
    tone: "text-[#C2410C] dark:text-[#F38020]",
    description: "Domain proxying and edge delivery",
  },
  {
    kind: "static",
    slug: "namecheap",
    name: "Namecheap",
    tiles: ["N"],
    tone: "text-[#DE3723]",
    description: "Affordable domain registrar",
  },
];

function emptyDraft(): Record<CapiPlatform, CapiPlatformView> {
  return {
    facebook: { enabled: false, sourceId: "", eventName: "Purchase", testEventCode: "" },
    tiktok: { enabled: false, sourceId: "", eventName: "Purchase", testEventCode: "" },
    google: { enabled: false, sourceId: "", eventName: "purchase", testEventCode: "" },
  };
}

export default function Integrations() {
  const { t } = useTranslation();
  const [status, setStatus] = useState<Pick<CapiStatusResponse, "tokens" | "logs"> | null>(null);
  const [config, setConfig] = useState<Record<CapiPlatform, CapiPlatformView>>(emptyDraft);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState<Partial<Record<CapiPlatform, "saving" | "testing" | "syncing">>>({});
  const [notice, setNotice] = useState<Record<CapiPlatform, { text: string; error?: boolean } | null>>({
    facebook: null,
    tiktok: null,
    google: null,
  });

  const loadStatus = useCallback(async () => {
    try {
      const data = await apiFetch<CapiStatusResponse>("/api/admin/integrations/capi");
      setStatus({ tokens: data.tokens, logs: data.logs });
      setConfig({
        facebook: { ...data.config.facebook },
        tiktok: { ...data.config.tiktok },
        google: data.config.google
          ? { ...data.config.google }
          : { enabled: false, sourceId: "", eventName: "purchase", testEventCode: "" },
      });
      setLoadError(null);
    } catch {
      setLoadError(t("integrations.capi.loadError"));
    }
  }, [t]);

  useEffect(() => {
    // 延时到 effect 同步体之外（set-state-in-effect 规则），避免级联渲染。
    const timer = setTimeout(() => {
      void loadStatus();
    }, 0);
    return () => clearTimeout(timer);
  }, [loadStatus]);

  const patchConfig = (platform: CapiPlatform, patch: Partial<CapiPlatformView>) =>
    setConfig((prev) => ({ ...prev, [platform]: { ...prev[platform], ...patch } }));

  const runWithBusy = async (
    platform: CapiPlatform,
    kind: "saving" | "testing" | "syncing",
    action: () => Promise<{ text: string; error?: boolean }>,
  ) => {
    setBusy((prev) => ({ ...prev, [platform]: kind }));
    setNotice((prev) => ({ ...prev, [platform]: null }));
    try {
      const result = await action();
      setNotice((prev) => ({ ...prev, [platform]: result }));
    } catch {
      setNotice((prev) => ({ ...prev, [platform]: { text: t("integrations.capi.error"), error: true } }));
    } finally {
      setBusy((prev) => ({ ...prev, [platform]: undefined }));
    }
  };

  const savePlatform = (platform: CapiPlatform) =>
    runWithBusy(platform, "saving", async () => {
      const draft = config[platform];
      const response = await apiFetch<CapiStatusResponse>("/api/admin/integrations/capi", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          platform,
          enabled: draft.enabled,
          sourceId: draft.sourceId,
          eventName: draft.eventName,
          testEventCode: draft.testEventCode,
        }),
      });
      setStatus({ tokens: response.tokens, logs: response.logs ?? [] });
      setConfig({
        facebook: { ...response.config.facebook },
        tiktok: { ...response.config.tiktok },
        google: response.config.google
          ? { ...response.config.google }
          : { enabled: false, sourceId: "", eventName: "purchase", testEventCode: "" },
      });
      return { text: t("integrations.capi.saveOk") };
    });

  const testPlatform = (platform: CapiPlatform) =>
    runWithBusy(platform, "testing", async () => {
      const response = await apiFetch<{ ok: true; status: number; eventId: string }>(
        "/api/admin/integrations/capi/test",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ platform }),
        },
      );
      return { text: `${t("integrations.capi.testOk")} (${response.eventId})` };
    });

  const syncPlatform = (platform: CapiPlatform) =>
    runWithBusy(platform, "syncing", async () => {
      const response = await apiFetch<{
        ok: true;
        summaries: Array<{ platform: CapiPlatform; conversions: number; delivered: boolean }>;
      }>("/api/admin/integrations/capi/dispatch", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ platform }),
      });
      const summary = response.summaries.find((s) => s.platform === platform);
      return {
        text: summary
          ? t("integrations.capi.dispatchResult", {
              processed: summary.conversions,
              delivered: summary.delivered ? summary.conversions : 0,
              failed: summary.delivered ? 0 : summary.conversions,
            })
          : t("integrations.capi.error"),
      };
    });

  const enabledCount = [config.facebook, config.tiktok].filter((c) => c.enabled).length;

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

      {loadError && (
        <p role="alert" className="mb-4 text-sm text-[var(--tc-neg)]">
          {loadError}
        </p>
      )}

      <div className="grid gap-5 sm:grid-cols-2 xl:grid-cols-4">
        {CARDS.map((card) =>
          card.kind === "static" ? (
            <Link
              key={card.slug}
              to={`/integrations/${card.slug}`}
              className="min-h-[224px] rounded-md border border-[var(--tc-border)] bg-[var(--tc-surface-muted)] p-5 transition hover:border-[var(--tc-border-strong)]"
              data-testid={`integration-${card.slug}`}
            >
              <CardIdentity card={card} />
              <p className="mt-4 text-sm leading-5 text-[var(--tc-text)]">
                {t(`shell.integrations.card.${card.slug}`, { defaultValue: card.description })}
              </p>
            </Link>
          ) : (
            <CapiCardShell
              key={card.slug}
              card={card}
              config={config[card.platform]}
              loading={status === null}
              tokenConfigured={status?.tokens[card.platform] ?? false}
              busy={busy[card.platform]}
              notice={notice[card.platform]}
              onPatch={(patch) => patchConfig(card.platform, patch)}
              onSave={() => void savePlatform(card.platform)}
              onTest={() => void testPlatform(card.platform)}
              onSync={() => void syncPlatform(card.platform)}
            />
          ),
        )}
      </div>

      <p className="mt-6 text-xs text-[var(--tc-text-muted)]">
        {t("shell.integrations.note")}{" "}
        {enabledCount > 0
          ? `Facebook Conversions API / TikTok Events API 已启用 ${enabledCount} 项；Google Ads 成本拉取与 Facebook 成本拉取仍未实现。`
          : "Facebook Conversions API 与 TikTok Events API 现可配置真实转化回传；Google Ads / Facebook 成本拉取仍未实现。"}
      </p>
    </section>
  );
}

function CardIdentity({ card }: { card: StaticCard }) {
  return (
    <div className="flex min-h-[92px] items-center justify-center gap-2">
      <span
        className={`grid h-10 w-10 place-items-center rounded-full bg-[var(--tc-surface)] text-xl font-semibold shadow-sm ${card.tone}`}
      >
        {card.tiles[0]}
      </span>
      <span className={`text-2xl font-semibold ${card.tone}`}>{card.name}</span>
    </div>
  );
}

function CapiCardShell({
  card,
  config,
  loading,
  tokenConfigured,
  busy,
  notice,
  onPatch,
  onSave,
  onTest,
  onSync,
}: {
  card: CapiCard;
  config: CapiPlatformView;
  loading: boolean;
  tokenConfigured: boolean;
  busy: "saving" | "testing" | "syncing" | undefined;
  notice: { text: string; error?: boolean } | null;
  onPatch: (patch: Partial<CapiPlatformView>) => void;
  onSave: () => void;
  onTest: () => void;
  onSync: () => void;
}) {
  const { t } = useTranslation();
  const ready = config.enabled && tokenConfigured;
  return (
    <div
      className="flex min-h-[224px] flex-col gap-3 rounded-md border border-[var(--tc-border)] bg-[var(--tc-surface-muted)] p-5 transition hover:border-[var(--tc-border-strong)]"
      data-testid={`integration-${card.slug}`}
    >
      <div className="flex items-center gap-2">
        <span
          className={`grid h-10 w-10 place-items-center rounded-full bg-[var(--tc-surface)] text-xl font-semibold shadow-sm ${card.tone}`}
        >
          {card.tiles[0]}
        </span>
        <span className={`text-2xl font-semibold ${card.tone}`}>{card.name}</span>
        <span
          className={`ml-auto rounded px-2 py-0.5 text-xs font-medium ${
            config.enabled
              ? "bg-[var(--tc-success-surface)] text-[var(--tc-success)]"
              : "bg-[var(--tc-active)] text-[var(--tc-text-muted)]"
          }`}
          data-testid={`capi-status-${card.platform}`}
        >
          {config.enabled ? t("integrations.capi.enabledBadge") : t("integrations.capi.disabledBadge")}
        </span>
      </div>
      <p className="text-sm leading-5 text-[var(--tc-text)]">
        {t(`shell.integrations.card.${card.slug}`, { defaultValue: card.description })}
      </p>

      <label className="flex items-center gap-2 text-sm text-[var(--tc-text)]">
        <input
          type="checkbox"
          checked={config.enabled}
          disabled={loading}
          onChange={(e) => onPatch({ enabled: e.target.checked })}
        />
        {t("integrations.capi.enabled")}
      </label>

      <label className="block text-sm">
        <span className="text-[var(--tc-text)]">{t("integrations.capi.sourceId")}</span>
        <input
          className="tc-input mt-1 w-full"
          value={config.sourceId}
          disabled={loading}
          onChange={(e) => onPatch({ sourceId: e.target.value })}
          data-testid={`capi-${card.platform}-source`}
        />
      </label>

      <label className="block text-sm">
        <span className="text-[var(--tc-text)]">{t("integrations.capi.eventName")}</span>
        <input
          className="tc-input mt-1 w-full"
          value={config.eventName}
          disabled={loading}
          onChange={(e) => onPatch({ eventName: e.target.value })}
          data-testid={`capi-${card.platform}-event`}
        />
      </label>

      {card.platform === "facebook" && (
        <label className="block text-sm">
          <span className="text-[var(--tc-text)]">{t("integrations.capi.testEventCode")}</span>
          <input
            className="tc-input mt-1 w-full"
            value={config.testEventCode}
            disabled={loading}
            onChange={(e) => onPatch({ testEventCode: e.target.value })}
            data-testid={`capi-${card.platform}-testcode`}
          />
        </label>
      )}

      <p
        className={`text-xs ${tokenConfigured ? "text-[var(--tc-success)]" : "text-[var(--tc-neg)]"}`}
        data-testid={`capi-token-${card.platform}`}
      >
        {tokenConfigured ? t("integrations.capi.tokenConfigured") : t("integrations.capi.tokenMissing")}
      </p>

      <div className="mt-auto flex flex-wrap items-center gap-2">
        <button
          type="button"
          className="tc-btn tc-btn-primary"
          onClick={onSave}
          disabled={loading || busy !== undefined || (config.enabled && !config.sourceId.trim())}
          data-testid={`capi-${card.platform}-save`}
        >
          {t("integrations.capi.save")}
        </button>
        <button
          type="button"
          className="tc-btn"
          onClick={onTest}
          disabled={loading || !ready || busy !== undefined}
          data-testid={`capi-${card.platform}-test`}
        >
          {t("integrations.capi.test")}
        </button>
        <button
          type="button"
          className="tc-btn"
          onClick={onSync}
          disabled={loading || !ready || busy !== undefined}
          data-testid={`capi-${card.platform}-dispatch`}
        >
          {t("integrations.capi.dispatch")}
        </button>
      </div>

      {notice && (
        <p
          role={notice.error ? "alert" : "status"}
          className={`text-xs ${notice.error ? "text-[var(--tc-neg)]" : "text-[var(--tc-success)]"}`}
        >
          {notice.text}
        </p>
      )}
    </div>
  );
}
