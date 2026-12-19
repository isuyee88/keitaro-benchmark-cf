// SettingsPage.tsx —— M6.4 Settings 8 个二级页（侧栏子导航驱动，页面内不再重复左标签）。
// 模板库没有独立页：Source/Network 编辑器里就地搜索选择（见 components/TemplateCombobox.tsx）。
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Link, Navigate, useParams } from "react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@mantine/core";

import { fetchSettings, saveSettings, type SettingsKey } from "../../lib/settings";
import { setDisplayCurrency, setDisplayMoneyDecimals } from "../../lib/display-currency";
import { setDisplayTimezone } from "../../lib/display-timezone";
import { formatSettingsError, settingsRetryOptions } from "../../lib/settings-retry";
import { safeErrorMessage } from "../../lib/safe-error";
import { initialSettingsFeedback, settingsSaveSettled, settingsSaveStarted } from "../../lib/settings-feedback";
import AppearanceSettings from "./AppearanceSettings";
import BotSettings from "./BotSettings";
import BrandingSettings from "./BrandingSettings";
import ConversionTypes from "./ConversionTypes";
import CustomMetrics from "./CustomMetrics";
import GeoDbs from "./GeoDbs";
import MainSettings from "./MainSettings";
import PostbackSettings from "./PostbackSettings";
import PrivacySettings from "./PrivacySettings";
import SettingsAudit from "./SettingsAudit";
import SystemSettings from "./SystemSettings";
import AlarmRulesSection from "./AlarmRulesSection";
import OptimizationProposalsSection from "./OptimizationProposalsSection";

const VALID = [
  "main",
  "bots",
  "system",
  "privacy",
  "branding",
  "appearance",
  "postback",
  "custom-metrics",
  "conversion-types",
  "geo-dbs",
  "audit",
] as const;
type Section = (typeof VALID)[number];

const SETTINGS_GROUPS: Array<{ sections: Array<{ key: Section; labelKey: string; defaultLabel: string }> }> = [
  {
    sections: [
      { key: "main", labelKey: "nav.settingsMain", defaultLabel: "General" },
      { key: "branding", labelKey: "nav.settingsBranding", defaultLabel: "Branding" },
      { key: "appearance", labelKey: "nav.settingsAppearance", defaultLabel: "Appearance" },
    ],
  },
  {
    sections: [
      { key: "postback", labelKey: "nav.settingsPostback", defaultLabel: "Postback" },
      { key: "custom-metrics", labelKey: "nav.settingsCustomMetrics", defaultLabel: "Custom metrics" },
      { key: "conversion-types", labelKey: "nav.settingsConversionTypes", defaultLabel: "Conversion types" },
    ],
  },
  {
    sections: [
      { key: "bots", labelKey: "nav.settingsBots", defaultLabel: "Bots" },
      { key: "privacy", labelKey: "nav.settingsPrivacy", defaultLabel: "Privacy" },
    ],
  },
];

function SettingsGroupTabs({ current }: { current: Section }) {
  const { t } = useTranslation();
  const group = SETTINGS_GROUPS.find((g) => g.sections.some((item) => item.key === current));
  if (!group) return null;
  return (
    <nav
      aria-label={t("settings.groupTabsAria", { defaultValue: "Related settings" })}
      data-testid="settings-group-tabs"
      className="mb-4 flex flex-wrap items-center gap-1 border-b border-[var(--tc-border)] pb-2"
    >
      {group.sections.map((item) => {
        const active = item.key === current;
        return (
          <Link
            key={item.key}
            to={"/settings/" + item.key}
            aria-current={active ? "page" : undefined}
            className={
              active
                ? "rounded-md bg-[var(--tc-active)] px-3 py-1.5 text-xs font-medium text-[var(--tc-text)]"
                : "rounded-md px-3 py-1.5 text-xs text-[var(--tc-muted)] hover:bg-[var(--tc-surface)] hover:text-[var(--tc-text)]"
            }
          >
            {t(item.labelKey, { defaultValue: item.defaultLabel })}
          </Link>
        );
      })}
    </nav>
  );
}

export default function SettingsPage() {
  const { t } = useTranslation();
  const { section = "main" } = useParams();
  const qc = useQueryClient();
  const isAudit = section === "audit";
  // #613：audit 深链独立渲染，禁用父 settings query——不加载含 postback.key 的完整设置，
  // 也不被完整 settings 的 403/失败遮蔽审计视图自身的错误。
  // #437：瞬时失败自动重试（指数退避，最多 MAX_RETRIES 次）；4xx 等稳定契约错误不重试。
  const q = useQuery({
    queryKey: ["settings"],
    queryFn: fetchSettings,
    ...settingsRetryOptions,
    enabled: !isAudit,
  });
  // #1547：error / savedKey 属于当前 section；切页即重置，旧页晚回执不写入新页。
  const [feedback, setFeedback] = useState(() => initialSettingsFeedback(section));
  if (feedback.section !== section) setFeedback(initialSettingsFeedback(section));

  if (!VALID.includes(section as Section)) return <Navigate to="/settings/main" replace />;
  if (isAudit) return <SettingsAudit />;

  const save = async (
    key: SettingsKey,
    value: unknown,
    options: { invalidate?: boolean } = {},
  ): Promise<{ ok: boolean; error: string | null }> => {
    setFeedback((current) => settingsSaveStarted(current, section, key));
    try {
      await saveSettings(key, value);
      if (key === "main") {
        const main = value as { currency?: string; reportTimezone?: string; moneyDecimals?: number };
        setDisplayCurrency(main.currency);
        setDisplayMoneyDecimals(main.moneyDecimals);
        setDisplayTimezone(main.reportTimezone);
      }
      // #1547 两键保存（ip_dbs + ip_reputation）时先不重取 settings：否则第一键成功后立即回填的
      // 新 props 会触发 GeoDbs 的草稿同步，把第二键失败时仍应保留的草稿覆盖掉。两键都成功由
      // 第二次 save 统一失效重取。
      if (options.invalidate !== false) {
        await qc.invalidateQueries({ queryKey: ["settings"] });
        if (key === "custom_metrics") await qc.invalidateQueries({ queryKey: ["custom-metrics"] });
      }
      setFeedback((current) => settingsSaveSettled(current, section, key, null));
      return { ok: true, error: null };
    } catch (e) {
      const message = safeErrorMessage(e);
      setFeedback((current) => settingsSaveSettled(current, section, key, message));
      return { ok: false, error: message };
    }
  };

  if (q.isLoading)
    return <p className="text-sm text-[var(--tc-muted)]">{t("settings.page.loading", { defaultValue: "Loading…" })}</p>;
  if (q.error) {
    return (
      <section>
        <h1 className="page-title">{t("pageTitle.settings", "Settings")}</h1>
        <p role="alert" className="text-sm text-[var(--tc-neg)]">
          {formatSettingsError(q.error)}
        </p>
        <div className="mt-3 flex items-center gap-3">
          <Button type="button" variant="default" onClick={() => void q.refetch()} disabled={q.isFetching}>
            {t("settings.page.retry", { defaultValue: "Retry" })}
          </Button>
          {q.isFetching && (
            <span className="text-sm text-[var(--tc-muted)]">
              {t("settings.page.retrying", { defaultValue: "Retrying…" })}
            </span>
          )}
        </div>
      </section>
    );
  }
  if (!q.data) return null;

  const s = q.data.settings;
  const common = { saving: feedback.savingKey !== null, error: feedback.error };

  const renderSection = () => {
    switch (section as Section) {
      case "main":
        return (
          <MainSettings
            initial={s.main}
            onSave={(v) => void save("main", v)}
            saved={feedback.savedKey === "main"}
            {...common}
          />
        );
      case "bots":
        return (
          <BotSettings
            initial={s.bots}
            onSave={(v) => void save("bots", v)}
            saved={feedback.savedKey === "bots"}
            {...common}
          />
        );
      case "system":
        return (
          <>
            <SystemSettings
              initial={s.system}
              onSave={(v) => void save("system", v)}
              saved={feedback.savedKey === "system"}
              effectiveArchiveRetention={q.data.settingsEffective?.system?.archiveRetentionDays}
              {...common}
            />
            <AlarmRulesSection />
            <OptimizationProposalsSection />
            <div className="mb-6 text-sm">
              <Link className="tc-link" to="/settings/audit" data-testid="settings-audit-entry">
                {t("settings.system.viewAudit", { defaultValue: "View recent settings changes" })}
              </Link>
            </div>
          </>
        );
      case "privacy":
        return (
          <PrivacySettings
            initial={s.privacy}
            onSave={(v) => void save("privacy", v)}
            saved={feedback.savedKey === "privacy"}
            {...common}
          />
        );
      case "branding":
        return <BrandingSettings />;
      case "appearance":
        return <AppearanceSettings />;
      case "postback":
        return (
          <PostbackSettings
            initial={s.postback}
            postbackPath={q.data.postback.path}
            postbackKey={q.data.postback.key}
            onSave={(v) => void save("postback", v)}
            saved={feedback.savedKey === "postback"}
            {...common}
          />
        );
      case "custom-metrics":
        return (
          <CustomMetrics
            initial={s.custom_metrics.items}
            persist={async (items) => (await save("custom_metrics", { items })).ok}
            {...common}
          />
        );
      case "conversion-types":
        return (
          <ConversionTypes
            initial={s.conversion_types.items}
            persist={async (items) => (await save("conversion_types", { items })).ok}
            {...common}
          />
        );
      case "geo-dbs":
        return (
          <GeoDbs
            initial={s.ip_dbs}
            reputation={s.ip_reputation}
            onSave={async (v, reputation) => {
              const db = await save("ip_dbs", v, { invalidate: false });
              if (!db.ok) return;
              const rep = await save("ip_reputation", reputation);
              if (!rep.ok) {
                // #1547：两次 PUT 不做跨端点原子化；第一键已落库时明确告知“部分成功”，
                // 并保留 rep 草稿（dirty）供管理员重试，而不是把失败伪装成整体失败/成功。
                setFeedback((current) =>
                  current.section === section
                    ? {
                        ...current,
                        error: t("settings.page.ipReputationPartial", {
                          error: rep.error ?? t("settings.main.unknown", { defaultValue: "unknown" }),
                          defaultValue: `IP database settings were saved, but IP reputation settings failed (${rep.error ?? "unknown error"}). Your reputation changes are kept as a draft — retry Save.`,
                        }),
                      }
                    : current,
                );
              }
            }}
            saving={feedback.savingKey !== null}
            saved={feedback.savedKey === "ip_dbs" || feedback.savedKey === "ip_reputation"}
            error={feedback.error}
          />
        );
      default:
        return <Navigate to="/settings/main" replace />;
    }
  };
  return (
    <>
      <SettingsGroupTabs current={section as Section} />
      {renderSection()}
    </>
  );
}
