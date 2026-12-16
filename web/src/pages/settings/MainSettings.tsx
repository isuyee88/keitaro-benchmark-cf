// MainSettings.tsx —— Settings → Main（对齐参考 2026-11-04 实测）。
// #1549：全部可见文案走 i18n（en-US 值与既有英文契约一致，e2e settings.spec 仍为英文锚点）。
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../../components/icons";
import { ALIAS_KEYS, type MainSettings as MainValue } from "../../lib/settings";
import { utcOffsetLabel } from "../../lib/display-timezone";
import TimezoneSelect from "../../components/TimezoneSelect";
import MiddlewareRoutingPanel from "../../components/MiddlewareRoutingPanel";
import type { MiddlewareRoutingRule } from "../../../../shared/middleware-routing";
import { CURRENCY_CODES as CURRENCIES } from "../../../../shared/option-registry";
import { CheckCard, CheckLine, SettingsRow, SettingsShell, UnitInput } from "./SettingsShell";

const FALLBACK_ZONES = [
  "Asia/Shanghai",
  "Asia/Seoul",
  "Asia/Tokyo",
  "Australia/Sydney",
  "Europe/Berlin",
  "Europe/London",
  "Europe/Moscow",
  "America/New_York",
  "America/Chicago",
  "America/Los_Angeles",
  "UTC",
];
/** Q1.1/#947/#942：全球 IANA 时区下拉（Intl.supportedValuesOf 运行时取全表；不支持时回退常用表）。 */
const IANA_LIST = (() => {
  try {
    const list = (Intl as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.("timeZone") ?? [];
    return list.length ? list : FALLBACK_ZONES;
  } catch {
    return FALLBACK_ZONES;
  }
})();

export default function MainSettings({
  initial,
  onSave,
  saving,
  saved,
  error,
}: {
  initial: MainValue;
  onSave: (v: MainValue) => void;
  saving: boolean;
  saved: boolean;
  error?: string | null;
}) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState<MainValue>(initial);
  const [aliasesOpen, setAliasesOpen] = useState(false);

  // #84：props 变化重置草稿用渲染期重置模式（React 官方推荐，替代 effect 内 setState）。
  const [prevInitial, setPrevInitial] = useState<MainValue>(initial);
  if (prevInitial !== initial) {
    setPrevInitial(initial);
    setDraft(initial);
  }

  const dirty = useMemo(() => JSON.stringify(draft) !== JSON.stringify(initial), [draft, initial]);
  const set = <K extends keyof MainValue>(key: K, value: MainValue[K]) => setDraft((d) => ({ ...d, [key]: value }));

  return (
    <SettingsShell
      title={t("settings.main.title", { defaultValue: "Main settings" })}
      help={t("settings.main.help", { defaultValue: "How to work with settings?" })}
      helpTopic="settings"
      dirty={dirty}
      saving={saving}
      saved={saved}
      error={error}
      onSave={() => onSave(draft)}
    >
      <SettingsRow
        label={t("settings.main.urlPath", { defaultValue: "URL path for landings" })}
        htmlFor="settings-landing-path"
      >
        <div className="flex h-[36.8px] rounded-md border border-[var(--tc-border)] bg-[var(--tc-surface)] focus-within:ring-2 focus-within:ring-[var(--tc-focus-ring)]">
          <span className="grid w-[43px] place-items-center rounded-l-md border-r border-[var(--tc-border)] bg-[var(--tc-surface)] text-sm text-[var(--tc-muted)]">
            /
          </span>
          <input
            id="settings-landing-path"
            className="w-full border-0 px-3 text-sm"
            value={draft.landingPath}
            onChange={(e) => set("landingPath", e.target.value)}
          />
        </div>
      </SettingsRow>

      <SettingsRow label={t("settings.main.currency", { defaultValue: "Currency" })} htmlFor="settings-currency">
        <div className="flex flex-wrap items-start gap-3">
          <div className="flex w-[156px] flex-col gap-2">
            {/* #43：白名单外合法币种（服务端 ^[A-Z]{3}$ 无白名单）不能回落到 USD——
                下拉显示与存储必须一致，白名单外走手动输入。 */}
            <select
              id="settings-currency"
              className="tc-select w-[156px]"
              value={CURRENCIES.includes(draft.currency) ? draft.currency : "OTHER"}
              onChange={(e) => {
                const v = e.target.value;
                if (v !== "OTHER") set("currency", v);
                else if (!CURRENCIES.includes(draft.currency)) set("currency", draft.currency);
                else set("currency", "");
              }}
            >
              {CURRENCIES.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
              <option value="OTHER">{t("settings.main.other", { defaultValue: "Other…" })}</option>
            </select>
            {!CURRENCIES.includes(draft.currency) && (
              <input
                id="settings-currency-custom"
                aria-label={t("settings.main.customCurrencyAria", { defaultValue: "Custom currency (ISO-4217)" })}
                className="tc-input w-[156px]"
                placeholder={t("settings.main.customCurrencyPlaceholder", { defaultValue: "ISO-4217, e.g. CHF" })}
                maxLength={3}
                value={draft.currency}
                onChange={(e) => set("currency", e.target.value.toUpperCase())}
              />
            )}
          </div>
          <label className="flex items-center gap-2 text-sm text-[var(--tc-text)]" htmlFor="settings-money-decimals">
            <span className="text-xs text-[var(--tc-muted)]">
              {t("settings.main.decimals", { defaultValue: "Decimals" })}
            </span>
            <select
              id="settings-money-decimals"
              data-testid="settings-money-decimals"
              className="tc-select w-[112px]"
              value={draft.moneyDecimals ?? 2}
              onChange={(e) => set("moneyDecimals", Number(e.target.value))}
            >
              {[0, 1, 2, 3, 4, 5, 6].map((n) => (
                <option key={n} value={n}>
                  {n} ({(0.0004).toFixed(n)})
                </option>
              ))}
            </select>
          </label>
        </div>
      </SettingsRow>

      {/* Q1.1/#947/#942：报表时区（服务端 IANA 校验 #1002 已就绪；可搜索 Combobox）。 */}
      <SettingsRow
        label={t("settings.main.reportTimezone", { defaultValue: "Report timezone" })}
        htmlFor="settings-report-timezone"
      >
        <div className="flex flex-col gap-2">
          <TimezoneSelect
            id="settings-report-timezone"
            value={draft.reportTimezone}
            onChange={(v) => set("reportTimezone", v)}
            zones={IANA_LIST}
            testId="settings-report-timezone"
          />
          <p className="text-xs text-[var(--tc-muted)]" data-testid="settings-report-timezone-note">
            {t("settings.main.offset", {
              offset: utcOffsetLabel(draft.reportTimezone) ?? t("settings.main.unknown", { defaultValue: "unknown" }),
              defaultValue: `Current UTC offset: ${utcOffsetLabel(draft.reportTimezone) ?? "unknown"}`,
            })}
          </p>
          {!IANA_LIST.includes(draft.reportTimezone) && (
            <p className="text-xs text-[var(--tc-danger)]" data-testid="settings-report-timezone-invalid">
              {t("settings.main.invalidZone", {
                defaultValue: "The current value is not a valid IANA timezone (legacy value); please select again.",
              })}
            </p>
          )}
          <p className="text-xs text-[var(--tc-muted)]" data-testid="settings-report-timezone-caveat">
            {t("settings.main.zoneCaveat", {
              defaultValue:
                "Custom date ranges (start/end times picked on report pages) are still computed in UTC+8 and will be fixed in a follow-up; this timezone currently applies only to relative day boundaries such as Today/Yesterday.",
            })}
          </p>
        </div>
      </SettingsRow>

      <SettingsRow
        label={t("settings.main.s2sTimeout", { defaultValue: "S2S postback timeout" })}
        htmlFor="settings-s2s-timeout"
      >
        <UnitInput
          id="settings-s2s-timeout"
          value={draft.s2sTimeoutSeconds}
          onChange={(v) => set("s2sTimeoutSeconds", v)}
          unit={t("settings.main.unitSeconds", { defaultValue: "seconds" })}
          min={1}
          max={600}
        />
      </SettingsRow>

      {/* #444 归因窗口：超窗回传不予归因（422）。默认 10080 分钟 = 7 天。 */}
      <SettingsRow
        label={t("settings.main.attributionWindow", { defaultValue: "Attribution window" })}
        htmlFor="settings-attribution-window"
      >
        <UnitInput
          id="settings-attribution-window"
          value={draft.attributionWindowMinutes}
          onChange={(v) => set("attributionWindowMinutes", v)}
          unit={t("settings.main.unitMinutes", { defaultValue: "minutes" })}
          min={1}
          max={43200}
        />
      </SettingsRow>

      <SettingsRow
        label={t("settings.main.middleware", { defaultValue: "Redirection middleware" })}
        htmlFor="settings-redirection-middleware"
      >
        <div className="flex flex-col gap-2">
          <input
            id="settings-redirection-middleware"
            data-testid="settings-redirection-middleware"
            className="tc-input w-full"
            placeholder={t("settings.main.middlewarePlaceholder", {
              defaultValue: "https://domain.com/go.html?url={target} or leave empty to disable",
            })}
            value={draft.redirectionMiddlewareUrl ?? ""}
            onChange={(e) => set("redirectionMiddlewareUrl", e.target.value)}
          />
          <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--tc-muted)]">
            <span>
              {t("settings.main.middlewareHint", {
                defaultValue: "Contains the {target} placeholder; when empty it falls back to Without referrer.",
              })}
            </span>
            <button
              type="button"
              className="tc-link text-xs"
              data-testid="settings-redirection-middleware-hosted"
              onClick={() => set("redirectionMiddlewareUrl", `${window.location.origin}/lp-go?url={target}`)}
            >
              {t("settings.main.middlewareHosted", { defaultValue: "Fill hosted intermediate page (/lp-go)" })}
            </button>
          </div>
        </div>
      </SettingsRow>

      <SettingsRow
        label={t("settings.main.allowedHosts", { defaultValue: "Middleware allowed hosts" })}
        htmlFor="settings-middleware-allowed-hosts"
      >
        <div className="flex flex-col gap-1.5">
          <input
            id="settings-middleware-allowed-hosts"
            data-testid="settings-middleware-allowed-hosts"
            className="tc-input w-full"
            placeholder={t("settings.main.allowedHostsPlaceholder", {
              defaultValue:
                "Optional, comma-separated, e.g. offer.example.com, *.partner.com (leave empty to validate HTTPS only)",
            })}
            value={draft.middlewareAllowedHosts ?? ""}
            onChange={(e) => set("middlewareAllowedHosts", e.target.value)}
          />
        </div>
      </SettingsRow>

      <div className="pt-2">
        <MiddlewareRoutingPanel
          value={draft.middlewareRoutingRules ?? []}
          onChange={(next: MiddlewareRoutingRule[]) => set("middlewareRoutingRules", next)}
        />
      </div>

      <CheckCard>
        <CheckLine checked={draft.autosave} onChange={(v) => set("autosave", v)}>
          {t("settings.main.autosave", { defaultValue: "Enable campaign autosave" })}
        </CheckLine>
        <CheckLine checked={draft.adminByIp} onChange={(v) => set("adminByIp", v)}>
          {t("settings.main.adminByIp", { defaultValue: "Admin Dashboard accessible by IP" })}
        </CheckLine>
        <CheckLine checked={draft.trackingCookies} onChange={(v) => set("trackingCookies", v)}>
          {t("settings.main.trackingCookies", { defaultValue: "Enable tracking cookies" })}
        </CheckLine>
        <CheckLine checked={draft.phpLandings} onChange={(v) => set("phpLandings", v)}>
          {t("settings.main.phpLandings", { defaultValue: "Allow PHP in local landing pages" })}
        </CheckLine>
        <CheckLine
          checked={draft.ignorePrefetch}
          onChange={(v) => set("ignorePrefetch", v)}
          hint={t("settings.main.prefetchHint", {
            defaultValue: "Prefetch is a special request type when no real visit is performed.",
          })}
        >
          {t("settings.main.ignorePrefetch", { defaultValue: "Ignore prefetch requests" })}
        </CheckLine>
      </CheckCard>

      <div className="rounded-md bg-[var(--tc-active)]">
        <button
          type="button"
          aria-expanded={aliasesOpen}
          onClick={() => setAliasesOpen((v) => !v)}
          className="flex h-[49px] w-full items-center px-4 text-left text-sm text-[var(--tc-text)]"
        >
          <span className="flex-1">
            {t("settings.main.aliases", { defaultValue: "Global aliases for parameters" })}
          </span>
          <Icon
            name="chevron"
            width={16}
            height={16}
            className={`text-[var(--tc-muted)] transition-transform ${aliasesOpen ? "rotate-90" : ""}`}
          />
        </button>
        {aliasesOpen && (
          <div className="px-4 pb-4 pt-1">
            <p className="mb-3 text-xs text-[var(--tc-text-muted)]">
              {t("settings.main.aliasesHint", {
                defaultValue:
                  "Comma-separated inbound parameter names mapped onto the tracker's slots. 17 slots: 7 shared fields + sub_id_1…sub_id_10.",
              })}
            </p>
            <div className="space-y-2">
              {ALIAS_KEYS.map((key) => (
                <div key={key} className="grid grid-cols-[128px_1fr] items-center gap-2">
                  <label htmlFor={`alias-${key}`} className="text-sm text-[var(--tc-text)]">
                    {key}
                  </label>
                  <input
                    id={`alias-${key}`}
                    className="tc-input w-full bg-[var(--tc-surface)]"
                    value={draft.aliases[key] ?? ""}
                    onChange={(e) => set("aliases", { ...draft.aliases, [key]: e.target.value })}
                  />
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* #499：生产 UI 不出现里程碑/Issue 注记。此处只保留用户能据以判断的生效范围说明。
          实际生效：currency / aliases / s2sTimeoutSeconds / trackingCookies / attributionWindow / reportTimezone。
          仅保存未接线：landingPath、autosave、adminByIp、phpLandings、ignorePrefetch（src 全仓无消费者）。 */}
      <p className="mt-2 text-xs text-[var(--tc-text-muted)]" data-testid="settings-runtime-note">
        {t("settings.main.runtimeNote", {
          defaultValue:
            "Landing path, campaign autosave, dashboard IP access, PHP in local landings and prefetch filtering are saved but not applied yet.",
        })}
      </p>
    </SettingsShell>
  );
}
