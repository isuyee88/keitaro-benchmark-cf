// SettingsPage.tsx —— M6.4 Settings 8 个二级页（侧栏子导航驱动，页面内不再重复左标签）。
// 模板库没有独立页：Source/Network 编辑器里就地搜索选择（见 components/TemplateCombobox.tsx）。
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Link, Navigate, useParams } from "react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { fetchSettings, saveSettings, type SettingsKey } from "../../lib/settings";
import { setDisplayCurrency, setDisplayMoneyDecimals } from "../../lib/display-currency";
import { setDisplayTimezone } from "../../lib/display-timezone";
import { formatSettingsError, settingsRetryOptions } from "../../lib/settings-retry";
import AppearanceSettings from "./AppearanceSettings";
import BotSettings from "./BotSettings";
import BrandingSettings from "./BrandingSettings";
import ConversionTypes from "./ConversionTypes";
import CustomMetrics from "./CustomMetrics";
import GeoDbs from "./GeoDbs";
import MainSettings from "./MainSettings";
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
  "custom-metrics",
  "conversion-types",
  "geo-dbs",
  "audit",
] as const;
type Section = (typeof VALID)[number];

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
  const [savingKey, setSavingKey] = useState<string | null>(null);
  const [savedKey, setSavedKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (!VALID.includes(section as Section)) return <Navigate to="/settings/main" replace />;
  if (isAudit) return <SettingsAudit />;

  const save = async (key: SettingsKey, value: unknown): Promise<boolean> => {
    setSavingKey(key);
    setError(null);
    try {
      await saveSettings(key, value);
      if (key === "main") {
        const main = value as { currency?: string; reportTimezone?: string; moneyDecimals?: number };
        setDisplayCurrency(main.currency);
        setDisplayMoneyDecimals(main.moneyDecimals);
        setDisplayTimezone(main.reportTimezone);
      }
      await qc.invalidateQueries({ queryKey: ["settings"] });
      if (key === "custom_metrics") await qc.invalidateQueries({ queryKey: ["custom-metrics"] });
      setSavedKey(key);
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    } finally {
      setSavingKey(null);
    }
  };

  if (q.isLoading) return <p className="text-sm text-[var(--tc-muted)]">Loading…</p>;
  if (q.error) {
    return (
      <section>
        <h1 className="page-title">{t("pageTitle.settings", "Settings")}</h1>
        <p role="alert" className="text-sm text-[var(--tc-neg)]">
          {formatSettingsError(q.error)}
        </p>
        <div className="mt-3 flex items-center gap-3">
          <button type="button" className="tc-btn" onClick={() => void q.refetch()} disabled={q.isFetching}>
            Retry
          </button>
          {q.isFetching && <span className="text-sm text-[var(--tc-muted)]">自动重试中…</span>}
        </div>
      </section>
    );
  }
  if (!q.data) return null;

  const s = q.data.settings;
  const common = { saving: savingKey !== null, error };

  switch (section as Section) {
    case "main":
      return <MainSettings initial={s.main} onSave={(v) => save("main", v)} saved={savedKey === "main"} {...common} />;
    case "bots":
      return <BotSettings initial={s.bots} onSave={(v) => save("bots", v)} saved={savedKey === "bots"} {...common} />;
    case "system":
      return (
        <>
          <SystemSettings
            initial={s.system}
            onSave={(v) => save("system", v)}
            saved={savedKey === "system"}
            effectiveArchiveRetention={q.data.settingsEffective?.system?.archiveRetentionDays}
            {...common}
          />
          <AlarmRulesSection />
          <OptimizationProposalsSection />
          <div className="mb-6 text-sm">
            <Link className="tc-link" to="/settings/audit" data-testid="settings-audit-entry">
              View recent settings changes
            </Link>
          </div>
        </>
      );
    case "privacy":
      return (
        <PrivacySettings
          initial={s.privacy}
          onSave={(v) => save("privacy", v)}
          saved={savedKey === "privacy"}
          {...common}
        />
      );
    case "branding":
      return <BrandingSettings />;
    case "appearance":
      return <AppearanceSettings />;
    case "custom-metrics":
      return (
        <CustomMetrics
          initial={s.custom_metrics.items}
          persist={(items) => save("custom_metrics", { items })}
          {...common}
        />
      );
    case "conversion-types":
      return (
        <ConversionTypes
          initial={s.conversion_types.items}
          persist={(items) => save("conversion_types", { items })}
          {...common}
        />
      );
    case "geo-dbs":
      return (
        <GeoDbs
          initial={s.ip_dbs}
          reputation={s.ip_reputation}
          onSave={async (v, reputation) => {
            const ok = await save("ip_dbs", v);
            if (ok) await save("ip_reputation", reputation);
          }}
          saving={savingKey !== null}
          saved={savedKey === "ip_dbs" || savedKey === "ip_reputation"}
          error={error}
        />
      );
    default:
      return <Navigate to="/settings/main" replace />;
  }
}
