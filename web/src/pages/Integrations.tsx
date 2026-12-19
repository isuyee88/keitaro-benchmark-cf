/**
 * @module web/src/pages/Integrations
 * 一级导航 Integrations：展示第三方广告/域名集成卡片与 Google/Meta/TikTok CAPI 内联配置同步面板。
 * 密钥只能走 env secret，页面只显示“已配置/未配置”，不显示、不提交任何令牌值。
 */
import { useState } from "react";
import { Link } from "react-router";
import { useTranslation } from "react-i18next";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, Checkbox, TextInput, UnstyledButton } from "@mantine/core";

import PageHeader from "../components/PageHeader";
import IntegrationsFilterBar, { type IntegrationCardFilter } from "./integrations/IntegrationsFilterBar";
import { queryKeys } from "../lib/query-keys";
import {
  dispatchCapiPlatform,
  emptyCapiDraft,
  fetchCapiStatus,
  normalizeCapiStatus,
  sameCapiPlatformView,
  saveCapiPlatform,
  testCapiPlatform,
  type CapiPlatform,
  type CapiPlatformView,
  type CapiStatusResponse,
} from "../lib/integrations-capi";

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
    tone: "text-[#1D4ED8] dark:text-[#60A5FA]",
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
    tone: "text-[#1D4ED8] dark:text-[#60A5FA]",
    description: "Setting up integration to receive ad campaign costs from Facebook via API",
  },
  {
    kind: "capi",
    platform: "facebook",
    slug: "facebook-conversion",
    name: "Facebook",
    tiles: ["F"],
    tone: "text-[#1D4ED8] dark:text-[#60A5FA]",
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
    tone: "text-[#B91C1C] dark:text-[#F87171]",
    description: "Affordable domain registrar",
  },
];

/**
 * Integrations 一级页面：管理 CAPI 转化回传配置并展示第三方集成入口卡片。
 */
export default function Integrations() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const statusQuery = useQuery({
    queryKey: queryKeys.integrations.capiStatus(),
    queryFn: ({ signal }) => fetchCapiStatus(signal),
    retry: false,
    staleTime: 0,
  });
  const status = statusQuery.data;
  const serverConfig = status?.config ?? emptyCapiDraft();
  const [draft, setDraft] = useState<Partial<Record<CapiPlatform, CapiPlatformView>>>({});
  const config: Record<CapiPlatform, CapiPlatformView> = {
    facebook: draft.facebook ?? serverConfig.facebook,
    tiktok: draft.tiktok ?? serverConfig.tiktok,
    google: draft.google ?? serverConfig.google,
  };
  // F-INT-03：失败时 status 保持 undefined，但此时已不再「加载中」，否则整个配置区永久禁用。
  // 首次加载 / 手动重试（无缓存数据）仍显示 loading；已有缓存时只做后台刷新。
  const loading = status === undefined && (!statusQuery.isError || statusQuery.isFetching);
  const unavailable = status === undefined && statusQuery.isError;
  const formDisabled = loading || unavailable;
  const loadError = statusQuery.isError ? t("integrations.capi.loadError") : null;
  const [busy, setBusy] = useState<Partial<Record<CapiPlatform, "saving" | "testing" | "syncing">>>({});
  const [notice, setNotice] = useState<Record<CapiPlatform, { text: string; error?: boolean } | null>>({
    facebook: null,
    tiktok: null,
    google: null,
  });

  const saveMutation = useMutation({
    mutationFn: ({ platform, view }: { platform: CapiPlatform; view: CapiPlatformView }) =>
      saveCapiPlatform(platform, view),
    onSuccess: (response, { platform }) => {
      qc.setQueryData<CapiStatusResponse>(queryKeys.integrations.capiStatus(), (previous) =>
        normalizeCapiStatus(response, previous, platform),
      );
      setDraft((prev) => {
        const next = { ...prev };
        delete next[platform];
        return next;
      });
    },
  });
  const testMutation = useMutation({
    mutationFn: (platform: CapiPlatform) => testCapiPlatform(platform),
  });
  const syncMutation = useMutation({
    mutationFn: (platform: CapiPlatform) => dispatchCapiPlatform(platform),
  });

  const patchConfig = (platform: CapiPlatform, patch: Partial<CapiPlatformView>) =>
    setDraft((prev) => ({
      ...prev,
      [platform]: { ...(prev[platform] ?? serverConfig[platform]), ...patch },
    }));

  // F-INT-02：徽标/Test/Dispatch 只读已保存状态；草稿只在表单内生效，dirty 时明确提示未保存。
  const isDirty = (platform: CapiPlatform) => {
    const pending = draft[platform];
    return pending ? !sameCapiPlatformView(pending, serverConfig[platform]) : false;
  };
  const isSavedReady = (platform: CapiPlatform) =>
    serverConfig[platform].enabled && (status?.tokens[platform] ?? false);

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
      await saveMutation.mutateAsync({ platform, view: config[platform] });
      return { text: t("integrations.capi.saveOk") };
    });

  const testPlatform = (platform: CapiPlatform) =>
    runWithBusy(platform, "testing", async () => {
      const response = await testMutation.mutateAsync(platform);
      return { text: `${t("integrations.capi.testOk")} (${response.eventId})` };
    });

  const syncPlatform = (platform: CapiPlatform) =>
    runWithBusy(platform, "syncing", async () => {
      const response = await syncMutation.mutateAsync(platform);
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

  const [cardFilter, setCardFilter] = useState<IntegrationCardFilter>("all");
  const enabledCount = [serverConfig.google, serverConfig.facebook, serverConfig.tiktok].filter(
    (c) => c.enabled,
  ).length;
  const capiCount = CARDS.filter((c) => c.kind === "capi").length;
  const visibleCards = cardFilter === "all" ? CARDS : CARDS.filter((c) => c.kind === cardFilter);

  return (
    <section data-testid="integrations-page">
      <PageHeader
        title={t("shell.nav.Integrations")}
        actions={
          <a
            className="tc-link inline-flex items-center gap-1"
            href="mailto:support@example.com?subject=Suggest%20integration"
          >
            {t("shell.integrations.suggest")}
          </a>
        }
      />

      {loadError && (
        <div role="alert" className="mb-4 flex flex-wrap items-center gap-3 text-sm text-[var(--tc-neg)]">
          <span>{loadError}</span>
          <UnstyledButton
            className="tc-link font-medium disabled:opacity-50"
            onClick={() => void statusQuery.refetch()}
            disabled={statusQuery.isFetching}
            data-testid="integrations-retry"
          >
            {t("integrations.capi.retry")}
          </UnstyledButton>
        </div>
      )}

      <IntegrationsFilterBar
        filter={cardFilter}
        totalCount={CARDS.length}
        capiCount={capiCount}
        staticCount={CARDS.length - capiCount}
        enabledCount={enabledCount}
        onFilterChange={setCardFilter}
      />

      <div className="grid gap-5 sm:grid-cols-2 xl:grid-cols-4">
        {visibleCards.map((card) =>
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
              serverConfig={serverConfig[card.platform]}
              disabled={formDisabled}
              dirty={isDirty(card.platform)}
              savedReady={isSavedReady(card.platform)}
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
          ? t("shell.integrations.summary.enabled", { count: enabledCount })
          : t("shell.integrations.summary.none")}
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
  serverConfig,
  disabled,
  dirty,
  savedReady,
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
  serverConfig: CapiPlatformView;
  disabled: boolean;
  dirty: boolean;
  savedReady: boolean;
  tokenConfigured: boolean;
  busy: "saving" | "testing" | "syncing" | undefined;
  notice: { text: string; error?: boolean } | null;
  onPatch: (patch: Partial<CapiPlatformView>) => void;
  onSave: () => void;
  onTest: () => void;
  onSync: () => void;
}) {
  const { t } = useTranslation();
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
        <span className="ml-auto flex items-center gap-1.5">
          {dirty && (
            <span
              className="rounded bg-[var(--tc-warning-bg)] px-2 py-0.5 text-xs font-medium text-[var(--tc-warning-text)]"
              data-testid={`capi-dirty-${card.platform}`}
            >
              {t("integrations.capi.dirtyBadge")}
            </span>
          )}
          <span
            className={`rounded px-2 py-0.5 text-xs font-medium ${
              serverConfig.enabled
                ? "bg-[var(--tc-prof-bg)] text-[var(--tc-success-strong)]"
                : "bg-[var(--tc-active)] text-[var(--tc-text-muted)]"
            }`}
            data-testid={`capi-status-${card.platform}`}
          >
            {serverConfig.enabled ? t("integrations.capi.enabledBadge") : t("integrations.capi.disabledBadge")}
          </span>
        </span>
      </div>
      <p className="text-sm leading-5 text-[var(--tc-text)]">
        {t(`shell.integrations.card.${card.slug}`, { defaultValue: card.description })}
      </p>
      <Link
        to={`/integrations/${card.slug}`}
        className="tc-link self-start text-xs"
        data-testid={`integration-${card.slug}-details`}
      >
        {t("integrations.capi.details")}
      </Link>

      <Checkbox
        label={t("integrations.capi.enabled")}
        checked={config.enabled}
        disabled={disabled || busy !== undefined}
        onChange={(e) => onPatch({ enabled: e.currentTarget.checked })}
      />

      <TextInput
        label={t("integrations.capi.sourceId")}
        size="sm"
        value={config.sourceId}
        disabled={disabled || busy !== undefined}
        onChange={(e) => onPatch({ sourceId: e.currentTarget.value })}
        data-testid={`capi-${card.platform}-source`}
      />

      <TextInput
        label={t("integrations.capi.eventName")}
        size="sm"
        value={config.eventName}
        disabled={disabled || busy !== undefined}
        onChange={(e) => onPatch({ eventName: e.currentTarget.value })}
        data-testid={`capi-${card.platform}-event`}
      />

      {card.platform === "facebook" && (
        <TextInput
          label={t("integrations.capi.testEventCode")}
          size="sm"
          value={config.testEventCode}
          disabled={disabled || busy !== undefined}
          onChange={(e) => onPatch({ testEventCode: e.currentTarget.value })}
          data-testid={`capi-${card.platform}-testcode`}
        />
      )}

      <p
        className={`text-xs ${tokenConfigured ? "text-[var(--tc-pos)]" : "text-[var(--tc-neg)]"}`}
        data-testid={`capi-token-${card.platform}`}
      >
        {tokenConfigured ? t("integrations.capi.tokenConfigured") : t("integrations.capi.tokenMissing")}
      </p>
      {dirty && (
        <p className="text-xs text-[var(--tc-warning-text)]" data-testid={`capi-unsaved-${card.platform}`}>
          {t("integrations.capi.unsaved")}
        </p>
      )}

      <div className="mt-auto flex flex-wrap items-center gap-2">
        <Button
          type="button"
          onClick={onSave}
          disabled={disabled || busy !== undefined || !dirty || (config.enabled && !config.sourceId.trim())}
          data-testid={`capi-${card.platform}-save`}
        >
          {t("integrations.capi.save")}
        </Button>
        <Button
          type="button"
          variant="default"
          onClick={onTest}
          disabled={disabled || !savedReady || dirty || busy !== undefined}
          data-testid={`capi-${card.platform}-test`}
        >
          {t("integrations.capi.test")}
        </Button>
        <Button
          type="button"
          variant="default"
          onClick={onSync}
          disabled={disabled || !savedReady || dirty || busy !== undefined}
          data-testid={`capi-${card.platform}-dispatch`}
        >
          {t("integrations.capi.dispatch")}
        </Button>
      </div>

      {notice && (
        <p
          role={notice.error ? "alert" : "status"}
          className={`text-xs ${notice.error ? "text-[var(--tc-neg)]" : "text-[var(--tc-pos)]"}`}
        >
          {notice.text}
        </p>
      )}
    </div>
  );
}
