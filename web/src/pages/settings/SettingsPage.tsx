// SettingsPage.tsx —— M6.4 Settings 9 个二级页（侧栏子导航驱动，页面内不再重复左标签）。
import { useState } from "react";
import { Navigate, useParams } from "react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { fetchSettings, saveSettings, type SettingsKey } from "../../lib/settings";
import { setDisplayCurrency } from "../../lib/display-currency";
import BotSettings from "./BotSettings";
import BrandingSettings from "./BrandingSettings";
import ConversionTypes from "./ConversionTypes";
import CustomMetrics from "./CustomMetrics";
import GeoDbs from "./GeoDbs";
import MainSettings from "./MainSettings";
import PrivacySettings from "./PrivacySettings";
import SystemSettings from "./SystemSettings";
import Templates from "./Templates";

const VALID = [
  "main",
  "bots",
  "system",
  "privacy",
  "branding",
  "custom-metrics",
  "conversion-types",
  "geo-dbs",
  "templates",
] as const;
type Section = (typeof VALID)[number];

export default function SettingsPage() {
  const { section = "main" } = useParams();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["settings"], queryFn: fetchSettings, retry: false });
  const [savingKey, setSavingKey] = useState<string | null>(null);
  const [savedKey, setSavedKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (!VALID.includes(section as Section)) return <Navigate to="/settings/main" replace />;

  const save = async (key: SettingsKey, value: unknown) => {
    setSavingKey(key);
    setError(null);
    try {
      await saveSettings(key, value);
      if (key === "main") setDisplayCurrency((value as { currency?: string }).currency);
      await qc.invalidateQueries({ queryKey: ["settings"] });
      setSavedKey(key);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSavingKey(null);
    }
  };

  if (q.isLoading) return <p className="text-sm text-[#6D7174]">Loading…</p>;
  if (q.error) {
    return (
      <section>
        <h1 className="page-title">Settings</h1>
        <p role="alert" className="text-sm text-red-700">
          Load failed: {(q.error as Error).message}
        </p>
        <button type="button" className="tc-btn mt-3" onClick={() => q.refetch()}>
          Retry
        </button>
      </section>
    );
  }
  if (!q.data) return null;

  const s = q.data.settings;
  const common = { saving: savingKey !== null, error };

  switch (section as Section) {
    case "main":
      return (
        <MainSettings
          initial={s.main}
          onSave={(v) => save("main", v)}
          saved={savedKey === "main"}
          {...common}
        />
      );
    case "bots":
      return (
        <BotSettings initial={s.bots} onSave={(v) => save("bots", v)} saved={savedKey === "bots"} {...common} />
      );
    case "system":
      return (
        <SystemSettings
          initial={s.system}
          onSave={(v) => save("system", v)}
          saved={savedKey === "system"}
          {...common}
        />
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
    case "custom-metrics":
      return (
        <CustomMetrics
          initial={s.custom_metrics.items}
          persist={(items) => void save("custom_metrics", { items })}
          {...common}
        />
      );
    case "conversion-types":
      return (
        <ConversionTypes
          initial={s.conversion_types.items}
          persist={(items) => void save("conversion_types", { items })}
          {...common}
        />
      );
    case "geo-dbs":
      return <GeoDbs />;
    case "templates":
      return <Templates sources={s.templates.sources} networks={s.templates.networks} />;
    default:
      return <Navigate to="/settings/main" replace />;
  }
}
