// BotSettings.tsx —— Settings → Bot lists。
import { useMemo, useState } from "react";

import type { BotSettings as BotValue } from "../../lib/settings";
import { CheckCard, CheckLine, SettingsShell } from "./SettingsShell";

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
        <CheckLine checked={draft.enableSpambotList} onChange={(v) => set("enableSpambotList", v)}>
          Enable Spambot list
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
      <p className="mt-2 text-xs text-[var(--tc-text-muted)]" data-testid="settings-runtime-note">
        Consumed by the click hot path: empty-UA rule, UA signatures and the IP/CIDR list (add/remove supported above).
        Spambot list has no data source yet (F7, issue #14).
      </p>
    </SettingsShell>
  );
}
