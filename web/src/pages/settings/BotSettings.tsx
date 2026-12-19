/**
 * @module web/src/pages/settings/BotSettings
 * Settings page for bot detection lists, multi-signal evidence mode, datacenter ASNs, and trusted lists.
 */
// BotSettings.tsx —— Settings → Bot lists。
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { Button, Grid, NativeSelect, TextInput } from "@mantine/core";

import type { BotSettings as BotValue } from "../../lib/settings";
import { CheckCard, CheckLine, SettingsShell } from "./SettingsShell";
import BotUaCatalog from "../../components/BotUaCatalog";
import { normalizeBotIpList } from "../../../../src/routes/bot-ua-settings";

function splitEntries(raw: string): string[] {
  return raw
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** 文本域 + 单条新增 + 逐条移除；文本域保留原样批量编辑能力。 */
function EntryEditor({
  label,
  placeholder,
  inputLabel,
  addLabel,
  removeLabel,
  value,
  onChange,
}: {
  label: string;
  placeholder: string;
  inputLabel: string;
  addLabel: string;
  removeLabel: string;
  value: string;
  onChange: (next: string) => void;
}) {
  const [draft, setDraft] = useState("");
  const entries = splitEntries(value);
  const add = () => {
    const entry = draft.trim();
    if (!entry) return;
    if (!entries.includes(entry)) onChange([...entries, entry].join("\n"));
    setDraft("");
  };
  const remove = (entry: string) => onChange(entries.filter((e) => e !== entry).join("\n"));

  return (
    <>
      <textarea
        aria-label={label}
        className="mb-2 min-h-[77px] w-full rounded-md border border-[var(--tc-border)] bg-[var(--tc-surface)] p-3 text-sm text-[var(--tc-text)]"
        placeholder={placeholder}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
      <div className="mb-2 flex gap-2">
        <TextInput
          aria-label={inputLabel}
          className="flex-1"
          size="xs"
          placeholder={inputLabel}
          value={draft}
          onChange={(e) => setDraft(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              add();
            }
          }}
        />
        <Button type="button" variant="default" aria-label={addLabel} onClick={add} disabled={!draft.trim()}>
          + {addLabel}
        </Button>
      </div>
      {entries.length > 0 && (
        <ul
          className="mb-2 divide-y divide-[var(--tc-divider-soft)] rounded-md border border-[var(--tc-border)]"
          aria-label={`${label} entries`}
        >
          {entries.map((entry) => (
            <li key={entry} className="flex items-center justify-between gap-2 px-3 py-1.5 text-sm">
              <span className="truncate">{entry}</span>
              <Button
                type="button"
                variant="default"
                className="shrink-0"
                aria-label={`${removeLabel} ${entry}`}
                onClick={() => remove(entry)}
              >
                − {removeLabel}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

/** Bot detection and trusted-list settings page. */
export default function BotSettings({
  initial,
  onSave,
  saving,
  saved,
  error,
}: {
  initial: BotValue;
  onSave: (v: BotValue) => void;
  saving: boolean;
  saved: boolean;
  error?: string | null;
}) {
  const { t } = useTranslation();
  // #84：props 变化重置草稿用渲染期重置模式（React 官方推荐，替代 effect 内 setState）。
  const [draft, setDraft] = useState<BotValue>(initial);
  const [prevInitial, setPrevInitial] = useState<BotValue>(initial);
  if (prevInitial !== initial) {
    setPrevInitial(initial);
    setDraft(initial);
  }
  const dirty = useMemo(() => JSON.stringify(draft) !== JSON.stringify(initial), [draft, initial]);
  const set = <K extends keyof BotValue>(key: K, value: BotValue[K]) => setDraft((d) => ({ ...d, [key]: value }));

  // #500：保存时归一 IP 名单（去重、显式 IPv4 CIDR 重叠/相邻合并）；runtime 读取不做归并。
  const saveWithNormalizedIps = () =>
    onSave({
      ...draft,
      extraIpList: normalizeBotIpList(draft.extraIpList),
      trustedIpList: normalizeBotIpList(draft.trustedIpList),
    });

  return (
    <SettingsShell
      title={t("settings.bots.title")}
      help={t("settings.bots.help")}
      helpTopic="botlists"
      wide
      dirty={dirty}
      saving={saving}
      saved={saved}
      error={error}
      onSave={saveWithNormalizedIps}
    >
      <Grid gap="md">
        <Grid.Col span={{ base: 12, lg: 7 }}>
          <CheckCard>
            <CheckLine checked={draft.enableUserAgentList} onChange={(v) => set("enableUserAgentList", v)}>
              {t("settings.bots.enableUaList")}
            </CheckLine>
            <CheckLine checked={draft.enableIpList} onChange={(v) => set("enableIpList", v)}>
              {t("settings.bots.enableIpList")}
            </CheckLine>
            <CheckLine checked={draft.emptyUaAsBot} onChange={(v) => set("emptyUaAsBot", v)}>
              {t("settings.bots.emptyUaAsBot")}
            </CheckLine>
            <CheckLine
              checked={draft.skipBotCost}
              onChange={(v) => set("skipBotCost", v)}
              hint={t("settings.bots.skipBotCostHint")}
            >
              {t("settings.bots.skipBotCost")}
            </CheckLine>
          </CheckCard>

          <div className="mb-2 text-sm">{t("settings.bots.connectIpList")}</div>
          <EntryEditor
            label={t("settings.bots.connectIpList")}
            placeholder={t("settings.bots.ipListPlaceholder")}
            inputLabel={t("settings.bots.newIp")}
            addLabel={t("settings.bots.addIp")}
            removeLabel={t("settings.bots.removeIp")}
            value={draft.extraIpList}
            onChange={(v) => set("extraIpList", v)}
          />
          <p className="mb-6 text-xs text-[var(--tc-text-muted)]" data-testid="settings-bots-ip-note">
            {t("settings.bots.ipListHint")}
          </p>

          <div className="mb-2 text-sm">{t("settings.bots.connectSignatures")}</div>
          <EntryEditor
            label={t("settings.bots.connectSignatures")}
            placeholder={t("settings.bots.signaturesPlaceholder")}
            inputLabel={t("settings.bots.newSignature")}
            addLabel={t("settings.bots.addSignature")}
            removeLabel={t("settings.bots.removeSignature")}
            value={draft.extraSignatures}
            onChange={(v) => set("extraSignatures", v)}
          />
          <p className="text-xs text-[var(--tc-text-muted)]">{t("settings.bots.signaturesHint")}</p>
        </Grid.Col>

        <Grid.Col span={{ base: 12, lg: 5 }}>
          {/* #446/#500：多信号证据档位 + enforce 前的回放报告入口（只读 CLI，样本量限制见文案）。 */}
          <div className="rounded-md border border-[var(--tc-border)] p-3">
            <div className="mb-1 text-sm font-medium">{t("settings.bots.multiSignalTitle")}</div>
            <p className="mb-2 text-xs text-[var(--tc-text-muted)]">{t("settings.bots.multiSignalDesc")}</p>
            <NativeSelect
              id="bot-evidence-mode"
              label={t("settings.bots.evidenceModeLabel")}
              className="w-[220px]"
              size="xs"
              value={draft.evidenceMode}
              onChange={(e) => set("evidenceMode", e.currentTarget.value as "shadow" | "enforce")}
            >
              <option value="shadow">{t("settings.bots.evidenceModeShadow")}</option>
              <option value="enforce">{t("settings.bots.evidenceModeEnforce")}</option>
            </NativeSelect>
            <div className="mb-1 mt-2 text-sm">{t("settings.bots.thresholdLabel")}</div>
            <TextInput
              type="number"
              className="w-[120px]"
              size="xs"
              min={1}
              max={100}
              aria-label={t("settings.bots.thresholdLabel")}
              value={draft.evidenceThreshold}
              onChange={(e) => set("evidenceThreshold", Number(e.currentTarget.value))}
            />
            <div className="mt-3 rounded-md bg-[var(--tc-active)] px-3 py-2" data-testid="bot-replay-entry">
              <div className="text-sm font-medium">{t("settings.bots.replayTitle")}</div>
              <p className="mt-1 text-xs text-[var(--tc-text-muted)]">
                {t("settings.bots.replayDesc")}{" "}
                <code className="rounded bg-[var(--tc-surface)] px-1.5 py-0.5">
                  node ops/scripts/dev/bot-replay.mjs
                </code>
              </p>
            </div>
          </div>

          <div className="mt-6 rounded-md border border-[var(--tc-border)] p-3">
            <div className="mb-1 text-sm font-medium">{t("settings.bots.datacenterTitle")}</div>
            <p className="mb-2 text-xs text-[var(--tc-text-muted)]">{t("settings.bots.datacenterDesc")}</p>
            <CheckLine checked={draft.enableDatacenterAsnList} onChange={(v) => set("enableDatacenterAsnList", v)}>
              {t("settings.bots.enableDatacenterAsn")}
            </CheckLine>
            <div className="mb-1 mt-2 text-sm">{t("settings.bots.additionalAsnsTitle")}</div>
            <EntryEditor
              label={t("settings.bots.additionalAsns")}
              placeholder={t("settings.bots.asnPlaceholder")}
              inputLabel={t("settings.bots.newAsn")}
              addLabel={t("settings.bots.addAsn")}
              removeLabel={t("settings.bots.removeAsn")}
              value={draft.customAsnList}
              onChange={(v) => set("customAsnList", v)}
            />
            <p className="text-xs text-[var(--tc-text-muted)]">{t("settings.bots.asnHint")}</p>
          </div>

          <div className="mt-6 rounded-md border border-[var(--tc-border)] p-3">
            <div className="mb-1 text-sm font-medium">{t("settings.bots.trustedTitle")}</div>
            <p className="mb-2 text-xs text-[var(--tc-text-muted)]">{t("settings.bots.trustedDesc")}</p>
            <CheckLine checked={draft.enableTrustedBotList} onChange={(v) => set("enableTrustedBotList", v)}>
              {t("settings.bots.enableTrustedList")}
            </CheckLine>
            <div className="mb-1 mt-2 text-sm">{t("settings.bots.trustedAsnsTitle")}</div>
            <EntryEditor
              label={t("settings.bots.trustedAsns")}
              placeholder={t("settings.bots.trustedAsnPlaceholder")}
              inputLabel={t("settings.bots.newTrustedAsn")}
              addLabel={t("settings.bots.addAsn")}
              removeLabel={t("settings.bots.removeAsn")}
              value={draft.trustedAsnList}
              onChange={(v) => set("trustedAsnList", v)}
            />
            <div className="mb-1 mt-2 text-sm">{t("settings.bots.trustedIpsTitle")}</div>
            <EntryEditor
              label={t("settings.bots.trustedIpsTitle")}
              placeholder={t("settings.bots.trustedIpPlaceholder")}
              inputLabel={t("settings.bots.newTrustedIp")}
              addLabel={t("settings.bots.addTrustedIp")}
              removeLabel={t("settings.bots.removeTrustedIp")}
              value={draft.trustedIpList}
              onChange={(v) => set("trustedIpList", v)}
            />
          </div>

          <p className="mt-2 text-xs text-[var(--tc-text-muted)]" data-testid="settings-runtime-note">
            {t("settings.bots.runtimeNote")}
          </p>
        </Grid.Col>

        <Grid.Col span={12}>
          <BotUaCatalog
            value={draft.uaRules ?? []}
            extraSignatures={draft.extraSignatures}
            onChange={(rules, extraSignatures) =>
              setDraft((current) => ({
                ...current,
                uaRules: rules,
                ...(extraSignatures === undefined ? {} : { extraSignatures }),
              }))
            }
          />
        </Grid.Col>
      </Grid>
    </SettingsShell>
  );
}
