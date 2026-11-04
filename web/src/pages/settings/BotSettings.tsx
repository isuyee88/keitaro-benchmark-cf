// BotSettings.tsx —— Settings → Bot lists。
import { useEffect, useMemo, useState } from "react";

import type { BotSettings as BotValue } from "../../lib/settings";
import { CheckCard, CheckLine, SettingsShell } from "./SettingsShell";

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
  const [draft, setDraft] = useState<BotValue>(initial);
  useEffect(() => setDraft(initial), [initial]);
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
      <textarea
        aria-label="Connect additional Bot IP list"
        className="mb-2 min-h-[77px] w-full rounded-md border border-[#E0E0E0] p-3 text-sm"
        placeholder="Connect additional Bot IP list"
        value={draft.extraIpList}
        onChange={(e) => set("extraIpList", e.target.value)}
      />
      <div className="mb-2 flex gap-2">
        <button type="button" className="tc-btn" disabled>
          + Add
        </button>
        <button type="button" className="tc-btn" disabled>
          − Remove
        </button>
      </div>
      <p className="mb-6 text-xs text-[#9E9E9E]">
        One IP or CIDR per line. Bulk add/remove UI is not captured yet (F7); the textarea is persisted as-is.
      </p>

      <div className="mb-2 text-sm">Connect additional Bot signatures</div>
      <textarea
        aria-label="Connect additional Bot signatures"
        className="mb-2 min-h-[77px] w-full rounded-md border border-[#E0E0E0] p-3 text-sm"
        placeholder="Connect additional Bot signatures"
        value={draft.extraSignatures}
        onChange={(e) => set("extraSignatures", e.target.value)}
      />
      <p className="text-xs text-[#9E9E9E]">Bot signature is a part of the User-Agent string. One per line.</p>
      <p className="mt-2 text-xs text-[#9E9E9E]" data-testid="settings-runtime-note">
        Consumed by the click hot path: empty-UA rule, UA signatures and the IP/CIDR list. Spambot list has no data
        source yet; bulk Add/Remove is still manual (F7, issue #14).
      </p>
    </SettingsShell>
  );
}
