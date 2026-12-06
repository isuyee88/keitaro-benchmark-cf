// PostbackModal.tsx —— Settings → Postback URL 弹层（参考 800px，URL/Key/参数别名）。
// 本仓端点只接受 POST JSON + x-postback-key，因此展示真实地址与 body 模板，而不是参考的 GET query。
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { Icon } from "./icons";
import Modal from "./Modal";
import { fetchSettings, saveSettings, type PostbackAliases, type PostbackSettings } from "../lib/settings";
import { settingsRetryOptions } from "../lib/settings-retry";

function AliasTags({ label, values, onChange }: { label: string; values: string[]; onChange: (v: string[]) => void }) {
  const [text, setText] = useState("");
  const add = () => {
    const v = text.trim();
    if (!v) return;
    if (!values.includes(v)) onChange([...values, v]);
    setText("");
  };
  return (
    <div className="mb-3 grid grid-cols-[90px_1fr] items-start gap-3">
      <span className="pt-2 text-sm">{label}</span>
      <div className="min-h-[38px] rounded-md border border-[var(--tc-border)] p-1.5">
        <div className="flex flex-wrap items-center gap-1.5">
          {values.map((v) => (
            <span key={v} className="inline-flex items-center gap-1 rounded bg-[var(--tc-active)] px-2 py-1 text-xs">
              {v}
              <button
                type="button"
                aria-label={`移除 ${label} ${v}`}
                className="text-[var(--tc-text-muted)] hover:text-[var(--tc-text)]"
                onClick={() => onChange(values.filter((x) => x !== v))}
              >
                ×
              </button>
            </span>
          ))}
          <input
            aria-label={`添加 ${label} 别名`}
            className="h-7 min-w-[140px] flex-1 border-0 px-1 text-sm outline-none"
            value={text}
            placeholder="Add alias…"
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === ",") {
                e.preventDefault();
                add();
              }
            }}
            onBlur={add}
          />
        </div>
      </div>
    </div>
  );
}

export default function PostbackModal({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["settings"], queryFn: fetchSettings, ...settingsRetryOptions });
  const [aliases, setAliases] = useState<PostbackAliases | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [copiedKey, setCopiedKey] = useState(false);

  // #84：查询返回载入别名——渲染期重置模式（React 官方推荐，替代 effect 内 setState）。
  // seenQData 初值 null=未捕获：PostbackModal 从已加载 settings 缓存的页面打开时，
  // 首渲染 q.data 即 truthy（queryKey ["settings"] 与 SettingsPage 共享缓存），
  // 初值若捕获 q.data 则差异恒不成立——条件须以「未捕获」为前提。
  const [seenQData, setSeenQData] = useState<unknown>(null);
  if (q.data && seenQData === null) {
    setSeenQData(q.data);
    setAliases(q.data.settings.postback.aliases);
  }

  const url = q.data ? `${window.location.origin}${q.data.postback.path}` : "";
  const key = q.data?.postback.key ?? "";
  const getTemplate =
    q.data && aliases
      ? `${url}?key=<POSTBACK_KEY>&${encodeURIComponent(aliases.subid[0] ?? "subid")}={click_id}&${encodeURIComponent(aliases.tid[0] ?? "transaction_id")}={transaction_id}&${encodeURIComponent(aliases.status[0] ?? "status")}={status}&${encodeURIComponent(aliases.payout[0] ?? "payout")}={payout}&${encodeURIComponent(aliases.date[0] ?? "date")}={date}`
      : "";
  const template = `POST ${url}\nContent-Type: application/json\nx-postback-key: ${key || "<POSTBACK_KEY>"}\n\n{\n  "clickId": "{{click_id}}",\n  "conversionId": "{{transaction_id}}",\n  "status": "{{status}}",\n  "payout": {{payout}},\n  "revenue": {{revenue}}\n}`;

  const save = async () => {
    if (!aliases) return;
    setSaving(true);
    setError(null);
    try {
      await saveSettings("postback", { aliases } satisfies PostbackSettings);
      await qc.invalidateQueries({ queryKey: ["settings"] });
      onClose();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      setError("Clipboard unavailable; select and copy manually.");
    }
  };

  const copyKey = async () => {
    if (!key) return;
    try {
      await navigator.clipboard.writeText(key);
      setCopiedKey(true);
      window.setTimeout(() => setCopiedKey(false), 1500);
    } catch {
      setError("Clipboard unavailable; select and copy manually.");
    }
  };

  return (
    <Modal title="Postback URL" onClose={onClose}>
      {q.isLoading && <p className="text-sm text-[var(--tc-muted)]">Loading…</p>}
      {q.error != null && (
        <p role="alert" className="text-sm text-[var(--tc-neg)]">
          Load failed: {(q.error as Error).message}
        </p>
      )}
      {q.data && aliases && (
        <div data-testid="postback-panel">
          <label className="mb-2 block text-sm" htmlFor="postback-url">
            URL
          </label>
          <div className="mb-4 flex items-center gap-2">
            <input id="postback-url" className="tc-input w-full bg-[var(--tc-surface-muted)]" readOnly value={url} />
            <button type="button" aria-label="复制 URL" className="tc-btn tc-icon-btn" onClick={() => copy(url)}>
              <Icon name="columns" width={16} height={16} />
            </button>
          </div>

          <div className="mb-4 flex flex-wrap items-center gap-2 text-sm">
            <span>Postback key</span>
            <code
              className="break-all rounded border border-[var(--tc-border)] bg-[var(--tc-surface-muted)] px-2 py-0.5 font-mono text-xs"
              data-testid="postback-key-plain"
            >
              {key || "not configured"}
            </code>
            <button
              type="button"
              className="tc-btn tc-btn-primary px-2 py-1 text-xs"
              aria-label="复制 postback key"
              title="复制 key 到剪贴板"
              onClick={copyKey}
              disabled={!key}
              data-testid="postback-key-copy"
            >
              {copiedKey ? "已复制" : "复制"}
            </button>
          </div>

          <h3 className="mb-3 text-lg font-medium">Parameters</h3>
          <p className="mb-3 text-xs text-[var(--tc-text-muted)]">
            GET query and form postbacks use the configured aliases. ISO-8601 date values are stored as the conversion
            time.
          </p>
          <div className="mb-4">
            <AliasTags label="subid" values={aliases.subid} onChange={(v) => setAliases({ ...aliases, subid: v })} />
            <AliasTags label="status" values={aliases.status} onChange={(v) => setAliases({ ...aliases, status: v })} />
            <AliasTags label="payout" values={aliases.payout} onChange={(v) => setAliases({ ...aliases, payout: v })} />
            <AliasTags label="tid" values={aliases.tid} onChange={(v) => setAliases({ ...aliases, tid: v })} />
            <AliasTags label="date" values={aliases.date} onChange={(v) => setAliases({ ...aliases, date: v })} />
          </div>

          <details className="mb-4 rounded-md bg-[var(--tc-active)] p-3">
            <summary className="cursor-pointer text-sm">GET request template</summary>
            <pre className="mt-2 overflow-x-auto whitespace-pre-wrap text-xs text-[var(--tc-muted)]">{getTemplate}</pre>
          </details>
          <details className="mb-4 rounded-md bg-[var(--tc-active)] p-3">
            <summary className="cursor-pointer text-sm">JSON POST request template</summary>
            <pre className="mt-2 overflow-x-auto whitespace-pre-wrap text-xs text-[var(--tc-muted)]">{template}</pre>
          </details>

          {error && (
            <p role="alert" className="mb-3 text-sm text-[var(--tc-neg)]">
              {error}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <button type="button" className="tc-btn" onClick={onClose}>
              Cancel
            </button>
            <button
              type="button"
              className="tc-btn tc-btn-primary"
              onClick={save}
              disabled={saving}
              data-testid="postback-save"
            >
              {saving ? "Saving…" : "Save"}
            </button>
          </div>
        </div>
      )}
    </Modal>
  );
}
