// BotSettings.tsx —— Settings → Bot lists。
import { useMemo, useState } from "react";

import type { BotSettings as BotValue } from "../../lib/settings";
import { CheckCard, CheckLine, SettingsShell } from "./SettingsShell";
import BotUaCatalog from "../../components/BotUaCatalog";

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
        className="mb-2 min-h-[77px] w-full rounded-md border border-[var(--tc-border)] p-3 text-sm"
        placeholder={placeholder}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
      <div className="mb-2 flex gap-2">
        <input
          aria-label={inputLabel}
          className="tc-input flex-1 bg-[var(--tc-surface)]"
          placeholder={inputLabel}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              add();
            }
          }}
        />
        <button type="button" className="tc-btn" aria-label={addLabel} onClick={add} disabled={!draft.trim()}>
          + Add
        </button>
      </div>
      {entries.length > 0 && (
        <ul
          className="mb-2 divide-y divide-[var(--tc-divider-soft)] rounded-md border border-[var(--tc-border)]"
          aria-label={`${label} entries`}
        >
          {entries.map((entry) => (
            <li key={entry} className="flex items-center justify-between gap-2 px-3 py-1.5 text-sm">
              <span className="truncate">{entry}</span>
              <button
                type="button"
                className="tc-btn shrink-0"
                aria-label={`${removeLabel} ${entry}`}
                onClick={() => remove(entry)}
              >
                − Remove
              </button>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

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
  // #84：props 变化重置草稿用渲染期重置模式（React 官方推荐，替代 effect 内 setState）。
  const [draft, setDraft] = useState<BotValue>(initial);
  const [prevInitial, setPrevInitial] = useState<BotValue>(initial);
  if (prevInitial !== initial) {
    setPrevInitial(initial);
    setDraft(initial);
  }
  const dirty = useMemo(() => JSON.stringify(draft) !== JSON.stringify(initial), [draft, initial]);
  const set = <K extends keyof BotValue>(key: K, value: BotValue[K]) => setDraft((d) => ({ ...d, [key]: value }));

  return (
    <SettingsShell
      title="Bot lists"
      help="How to work with bot lists?"
      helpTopic="botlists"
      dirty={dirty}
      saving={saving}
      saved={saved}
      error={error}
      onSave={() => onSave(draft)}
    >
      <CheckCard>
        <CheckLine checked={draft.enableUserAgentList} onChange={(v) => set("enableUserAgentList", v)}>
          Enable additional User-Agent bot list
        </CheckLine>
        <CheckLine checked={draft.enableIpList} onChange={(v) => set("enableIpList", v)}>
          Enable Bot IP list
        </CheckLine>
        <CheckLine checked={draft.emptyUaAsBot} onChange={(v) => set("emptyUaAsBot", v)}>
          Consider empty user-agent as a bot
        </CheckLine>
        <CheckLine
          checked={draft.skipBotCost}
          onChange={(v) => set("skipBotCost", v)}
          hint="When updating costs, bot-marked clicks will be skipped by default unless specified otherwise"
        >
          Skip bot traffic in cost updates
        </CheckLine>
      </CheckCard>

      <div className="mb-2 text-sm">Connect additional Bot IP list</div>
      <EntryEditor
        label="Connect additional Bot IP list"
        placeholder="Connect additional Bot IP list"
        inputLabel="New Bot IP"
        addLabel="Add Bot IP"
        removeLabel="Remove Bot IP"
        value={draft.extraIpList}
        onChange={(v) => set("extraIpList", v)}
      />
      <p className="mb-6 text-xs text-[var(--tc-text-muted)]">
        One IP or CIDR per line. Use “+ Add” for a single entry or edit the textarea in bulk.
      </p>

      <div className="mb-2 text-sm">Connect additional Bot signatures</div>
      <EntryEditor
        label="Connect additional Bot signatures"
        placeholder="Connect additional Bot signatures"
        inputLabel="New Bot signature"
        addLabel="Add Bot signature"
        removeLabel="Remove Bot signature"
        value={draft.extraSignatures}
        onChange={(v) => set("extraSignatures", v)}
      />
      <p className="text-xs text-[var(--tc-text-muted)]">
        Bot signature is a part of the User-Agent string. One per line.
      </p>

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

      {/* #446：多信号证据档位。默认 shadow（只观察）；enforce 需先用历史样本回放确认误杀率。 */}
      <div className="mt-6 rounded-md border border-[var(--tc-border)] p-3">
        <div className="mb-1 text-sm font-medium">Multi-signal enforcement</div>
        <p className="mb-2 text-xs text-[var(--tc-text-muted)]">
          shadow records bot_reason/bot_score without changing the decision. enforce marks a click as Bot once the
          evidence score reaches the threshold. BOT_ENFORCEMENT=off is an immediate kill switch.
        </p>
        <label className="mb-1 block text-sm" htmlFor="bot-evidence-mode">
          Evidence mode
        </label>
        <select
          id="bot-evidence-mode"
          className="tc-select w-[220px]"
          value={draft.evidenceMode}
          onChange={(e) => set("evidenceMode", e.target.value as "shadow" | "enforce")}
        >
          <option value="shadow">shadow (observe only)</option>
          <option value="enforce">enforce</option>
        </select>
        <div className="mb-1 mt-2 text-sm">Evidence threshold</div>
        <input
          type="number"
          className="tc-input w-[120px]"
          min={1}
          max={100}
          aria-label="Evidence threshold"
          value={draft.evidenceThreshold}
          onChange={(e) => set("evidenceThreshold", Number(e.target.value))}
        />
      </div>

      <div className="mt-6 rounded-md border border-[var(--tc-border)] p-3">
        <div className="mb-1 text-sm font-medium">Datacenter ASN list</div>
        <p className="mb-2 text-xs text-[var(--tc-text-muted)]">
          Built-in cloud/hosting ASN list plus your own. Shadow-only observation (#304): recorded as
          bot_reason/bot_score, never changes the isBot decision in this phase.
        </p>
        <CheckLine checked={draft.enableDatacenterAsnList} onChange={(v) => set("enableDatacenterAsnList", v)}>
          Enable datacenter ASN list
        </CheckLine>
        <div className="mb-1 mt-2 text-sm">Additional datacenter ASNs (numbers only)</div>
        <EntryEditor
          label="Additional datacenter ASNs"
          placeholder="One ASN number per line"
          inputLabel="New ASN"
          addLabel="Add ASN"
          removeLabel="Remove ASN"
          value={draft.customAsnList}
          onChange={(v) => set("customAsnList", v)}
        />
        <p className="text-xs text-[var(--tc-text-muted)]">ASN is a registration number (e.g. 16509); no CIDR.</p>
      </div>

      <div className="mt-6 rounded-md border border-[var(--tc-border)] p-3">
        <div className="mb-1 text-sm font-medium">Trusted ASN / IP exclusion</div>
        <p className="mb-2 text-xs text-[var(--tc-text-muted)]">
          Takes precedence over list-based rejection. Also shadow-only in this phase.
        </p>
        <CheckLine checked={draft.enableTrustedBotList} onChange={(v) => set("enableTrustedBotList", v)}>
          Enable trusted ASN / IP exclusion list
        </CheckLine>
        <div className="mb-1 mt-2 text-sm">Trusted ASNs (numbers only)</div>
        <EntryEditor
          label="Trusted ASNs"
          placeholder="One ASN number per line"
          inputLabel="New trusted ASN"
          addLabel="Add ASN"
          removeLabel="Remove ASN"
          value={draft.trustedAsnList}
          onChange={(v) => set("trustedAsnList", v)}
        />
        <div className="mb-1 mt-2 text-sm">Trusted IPs / CIDRs</div>
        <EntryEditor
          label="Trusted IPs / CIDRs"
          placeholder="One IP or CIDR per line"
          inputLabel="New trusted IP"
          addLabel="Add IP"
          removeLabel="Remove IP"
          value={draft.trustedIpList}
          onChange={(v) => set("trustedIpList", v)}
        />
      </div>

      <p className="mt-2 text-xs text-[var(--tc-text-muted)]" data-testid="settings-runtime-note">
        Consumed by the click hot path: empty-UA rule, UA signatures, IP/CIDR list and ASN/trust lists (add/remove
        supported above). Bot evidence is recorded for shadow observation; interception is a later phase (#304).
      </p>
    </SettingsShell>
  );
}
