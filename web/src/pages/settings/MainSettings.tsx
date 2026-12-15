// MainSettings.tsx —— Settings → Main（对齐参考 2026-11-04 实测）。
import { useMemo, useState } from "react";

import { Icon } from "../../components/icons";
import { ALIAS_KEYS, type MainSettings as MainValue } from "../../lib/settings";
import { utcOffsetLabel } from "../../lib/display-timezone";
import TimezoneSelect from "../../components/TimezoneSelect";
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
      title="Main settings"
      help="How to work with settings?"
      helpTopic="settings"
      dirty={dirty}
      saving={saving}
      saved={saved}
      error={error}
      onSave={() => onSave(draft)}
    >
      <SettingsRow label="URL path for landings" htmlFor="settings-landing-path">
        <div className="flex h-[36.8px] overflow-hidden rounded-md border border-[var(--tc-border)] bg-[var(--tc-surface)] focus-within:border-[var(--tc-focus-ring)] focus-within:ring-2 focus-within:ring-[var(--tc-focus-ring)]">
          <span className="grid w-[43px] place-items-center border-r border-[var(--tc-border)] bg-[var(--tc-surface)] text-sm text-[var(--tc-muted)]">
            /
          </span>
          <input
            id="settings-landing-path"
            className="w-full border-0 bg-transparent px-3 text-sm text-[var(--tc-text)] outline-none"
            value={draft.landingPath}
            onChange={(e) => set("landingPath", e.target.value)}
          />
        </div>
      </SettingsRow>

      <SettingsRow label="Currency" htmlFor="settings-currency">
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
              <option value="OTHER">Other…</option>
            </select>
            {!CURRENCIES.includes(draft.currency) && (
              <input
                id="settings-currency-custom"
                aria-label="Custom currency (ISO-4217)"
                className="tc-input w-[156px]"
                placeholder="ISO-4217, e.g. CHF"
                maxLength={3}
                value={draft.currency}
                onChange={(e) => set("currency", e.target.value.toUpperCase())}
              />
            )}
          </div>
          <label className="flex items-center gap-2 text-sm text-[var(--tc-text)]" htmlFor="settings-money-decimals">
            <span className="text-xs text-[var(--tc-muted)]">Decimals</span>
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
      <SettingsRow label="Report timezone" htmlFor="settings-report-timezone">
        <div className="flex flex-col gap-2">
          <TimezoneSelect
            value={draft.reportTimezone}
            onChange={(v) => set("reportTimezone", v)}
            zones={IANA_LIST}
            testId="settings-report-timezone"
          />
          <p className="text-xs text-[var(--tc-muted)]" data-testid="settings-report-timezone-note">
            {`当前时区偏移：${utcOffsetLabel(draft.reportTimezone) ?? "未知"}`}
          </p>
          {!IANA_LIST.includes(draft.reportTimezone) && (
            <p className="text-xs text-[var(--tc-danger)]" data-testid="settings-report-timezone-invalid">
              当前值为非 IANA 时区（历史旧值），请重新选择。
            </p>
          )}
          <p className="text-xs text-[var(--tc-muted)]" data-testid="settings-report-timezone-caveat">
            自定义时间区间（报表页自选起止）目前仍按 UTC+8
            计算，待下一子项修复；本项时区仅作用于「今天/昨天」等相对日界。
          </p>
        </div>
      </SettingsRow>

      <SettingsRow label="S2S postback timeout" htmlFor="settings-s2s-timeout">
        <UnitInput
          id="settings-s2s-timeout"
          value={draft.s2sTimeoutSeconds}
          onChange={(v) => set("s2sTimeoutSeconds", v)}
          unit="seconds"
          min={1}
          max={600}
        />
      </SettingsRow>

      {/* #444 归因窗口：超窗回传不予归因（422）。默认 10080 分钟 = 7 天。 */}
      <SettingsRow label="Attribution window" htmlFor="settings-attribution-window">
        <UnitInput
          id="settings-attribution-window"
          value={draft.attributionWindowMinutes}
          onChange={(v) => set("attributionWindowMinutes", v)}
          unit="minutes"
          min={1}
          max={43200}
        />
      </SettingsRow>

      <SettingsRow label="Redirection middleware" htmlFor="settings-redirection-middleware">
        <div className="flex flex-col gap-2">
          <input
            id="settings-redirection-middleware"
            data-testid="settings-redirection-middleware"
            className="tc-input w-full"
            placeholder="https://domain.com/go.html?url={target} 或留空关闭"
            value={draft.redirectionMiddlewareUrl ?? ""}
            onChange={(e) => set("redirectionMiddlewareUrl", e.target.value)}
          />
          <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--tc-muted)]">
            <span>包含 {`{target}`} 占位符；留空关闭时自动回退 Without referrer。</span>
            <button
              type="button"
              className="tc-link text-xs"
              data-testid="settings-redirection-middleware-hosted"
              onClick={() => set("redirectionMiddlewareUrl", `${window.location.origin}/lp-go?url={target}`)}
            >
              填入托管中间页 (/lp-go)
            </button>
          </div>
        </div>
      </SettingsRow>

      <SettingsRow label="Middleware allowed hosts" htmlFor="settings-middleware-allowed-hosts">
        <div className="flex flex-col gap-1.5">
          <input
            id="settings-middleware-allowed-hosts"
            data-testid="settings-middleware-allowed-hosts"
            className="tc-input w-full"
            placeholder="可选，逗号分隔，如 offer.example.com, *.partner.com（留空则仅校验 HTTPS）"
            value={draft.middlewareAllowedHosts ?? ""}
            onChange={(e) => set("middlewareAllowedHosts", e.target.value)}
          />
        </div>
      </SettingsRow>

      <CheckCard>
        <CheckLine checked={draft.autosave} onChange={(v) => set("autosave", v)}>
          Enable campaign autosave
        </CheckLine>
        <CheckLine checked={draft.adminByIp} onChange={(v) => set("adminByIp", v)}>
          Admin Dashboard accessible by IP
        </CheckLine>
        <CheckLine checked={draft.trackingCookies} onChange={(v) => set("trackingCookies", v)}>
          Enable tracking cookies
        </CheckLine>
        <CheckLine checked={draft.phpLandings} onChange={(v) => set("phpLandings", v)}>
          Allow PHP in local landing pages
        </CheckLine>
        <CheckLine
          checked={draft.ignorePrefetch}
          onChange={(v) => set("ignorePrefetch", v)}
          hint="Prefetch is a special request type when no real visit is performed."
        >
          Ignore prefetch requests
        </CheckLine>
      </CheckCard>

      <div className="rounded-md bg-[var(--tc-active)]">
        <button
          type="button"
          aria-expanded={aliasesOpen}
          onClick={() => setAliasesOpen((v) => !v)}
          className="flex h-[49px] w-full items-center px-4 text-left text-sm text-[var(--tc-text)]"
        >
          <span className="flex-1">Global aliases for parameters</span>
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
              Comma-separated inbound parameter names mapped onto the tracker&apos;s slots. 17 slots: 7 shared fields +
              sub_id_1…sub_id_10.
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
        Landing path, campaign autosave, dashboard IP access, PHP in local landings and prefetch filtering are saved but
        not applied yet.
      </p>
    </SettingsShell>
  );
}
