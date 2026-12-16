import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { generateNetworkPostbackKey, revokeNetworkPostbackKey } from "../lib/entities";
import { fetchSettings, type PostbackAliases } from "../lib/settings";
import { settingsRetryOptions } from "../lib/settings-retry";
import ConfirmDialog from "./ConfirmDialog";

interface Props {
  networkId: string;
  prefix: string | null;
  onChanged: () => void;
}

const MACROS: Array<{ param: string; token: string; label: string }> = [
  { param: "click_id", token: "{click_id}", label: "Click ID" },
  { param: "transaction_id", token: "{transaction_id}", label: "Transaction ID" },
  { param: "status", token: "{status}", label: "Conversion status" },
  { param: "payout", token: "{payout}", label: "Payout" },
  { param: "revenue", token: "{revenue}", label: "Revenue" },
  { param: "conversion_id", token: "{conversion_id}", label: "Conversion ID" },
  { param: "offer", token: "{offer}", label: "Offer" },
  { param: "campaign", token: "{campaign}", label: "Campaign" },
  { param: "srcid", token: "{srcid}", label: "Source ID" },
  { param: "country", token: "{country}", label: "Country" },
  { param: "device", token: "{device}", label: "Device" },
  { param: "os", token: "{os}", label: "OS" },
  { param: "keyword", token: "{keyword}", label: "Keyword" },
  { param: "sub1", token: "{sub1}", label: "Sub 1" },
  { param: "sub2", token: "{sub2}", label: "Sub 2" },
  { param: "sub3", token: "{sub3}", label: "Sub 3" },
  { param: "sub4", token: "{sub4}", label: "Sub 4" },
  { param: "sub5", token: "{sub5}", label: "Sub 5" },
  { param: "datetime", token: "{datetime}", label: "Datetime" },
];

function q(n: string[] | undefined, fb: string): string {
  return encodeURIComponent(n?.[0] ?? fb);
}

function buildUrl(origin: string, key: string, aliases: PostbackAliases | undefined, extra: string[]): string {
  const core = [
    key ? `key=${encodeURIComponent(key)}` : "",
    `${q(aliases?.subid, "subid")}={click_id}`,
    `${q(aliases?.tid, "transaction_id")}={transaction_id}`,
    `${q(aliases?.status, "status")}={status}`,
    `${q(aliases?.payout, "payout")}={payout}`,
    `${q(aliases?.date, "date")}={date}`,
  ].filter(Boolean);
  return `${origin}/api/postback?${core.join("&")}` + (extra.length ? "&" + extra.join("&") : "");
}

function UrlInfo({ url, copied, onCopy }: { url: string; copied: boolean; onCopy: () => void }) {
  const { t } = useTranslation();
  return (
    <>
      <span className="block text-sm text-[var(--tc-text)]">{t("networkPostback.shareTitle")}</span>
      <code
        className="block break-all rounded border border-[var(--tc-border)] bg-[var(--tc-surface-muted)] p-2 font-mono text-xs"
        data-testid="network-s2s-url"
      >
        {url}
      </code>
      <button
        type="button"
        className="tc-btn tc-btn-primary"
        disabled={!url.includes("{click_id}")}
        onClick={onCopy}
        data-testid="network-s2s-url-copy"
      >
        {copied ? t("networkPostback.copied") : t("networkPostback.copyUrl")}
      </button>
      <p className="text-xs text-[var(--tc-muted)]">{t("networkPostback.pasteHint")}</p>
    </>
  );
}

function MacroPicker({
  extra,
  onToggle,
  onReset,
}: {
  extra: string[];
  onToggle: (a: string, b: string) => void;
  onReset: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="rounded-md border border-[var(--tc-border)] p-2">
      <div className="mb-1 flex items-center justify-between">
        <span className="text-xs text-[var(--tc-text-muted)]">{t("networkPostback.macrosHint")}</span>
        {extra.length > 0 && (
          <button type="button" className="text-xs underline" onClick={onReset}>
            {t("networkPostback.resetMacros")}
          </button>
        )}
      </div>
      <div className="flex flex-wrap gap-1.5">
        {MACROS.map((m) => {
          const active = extra.some((x) => x.startsWith(`${m.param}=`));
          return (
            <button
              key={m.param}
              type="button"
              aria-pressed={active}
              className={`rounded px-2 py-0.5 text-xs ${active ? "bg-[var(--tc-active)]" : "bg-[var(--tc-surface-muted)] text-[var(--tc-text)]"}`}
              onClick={() => onToggle(m.param, m.token)}
              data-testid={`s2s-macro-${m.label.toLowerCase().replace(/\s+/g, "-")}`}
              title={m.token}
            >
              {m.token}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function KeyActions({
  busy,
  hasKey,
  onGenerate,
  onRevoke,
}: {
  busy: boolean;
  hasKey: boolean;
  onGenerate: () => void;
  onRevoke: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-wrap gap-2">
      <button type="button" className="tc-btn" disabled={busy} onClick={onGenerate}>
        {hasKey ? t("networkPostback.regenerate") : t("networkPostback.generate")}
      </button>
      {hasKey && (
        <button type="button" className="tc-btn" disabled={busy} onClick={onRevoke}>
          {t("networkPostback.revoke")}
        </button>
      )}
    </div>
  );
}

function Extras({
  prefix,
  plain,
  copiedKey,
  error,
  pending,
  busy,
  onCopyKey,
  onCancel,
  onConfirm,
}: {
  prefix: string | null;
  plain: string | null;
  copiedKey: boolean;
  error: string | null;
  pending: "generate" | "revoke" | null;
  busy: boolean;
  onCopyKey: () => void;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const { t } = useTranslation();
  const confirm =
    pending === "revoke"
      ? {
          title: t("networkPostback.confirmRevokeTitle"),
          message: t("networkPostback.confirmRevokeMessage"),
          confirmLabel: t("networkPostback.confirmRevokeLabel"),
          tone: "danger" as const,
        }
      : {
          title: t("networkPostback.confirmGenerateTitle"),
          message: t("networkPostback.confirmGenerateMessage"),
          confirmLabel: t("networkPostback.confirmGenerateLabel"),
          tone: "default" as const,
        };
  return (
    <>
      <p className="text-xs text-[var(--tc-muted)]">
        {prefix ? t("networkPostback.activeKeyNote") : t("networkPostback.globalKeyNote")}
      </p>
      {plain && (
        <div className="space-y-1" role="status">
          <code className="block break-all rounded border p-2 text-xs" data-testid="network-postback-key-plain">
            {plain}
          </code>
          <button type="button" className="tc-btn" onClick={onCopyKey} data-testid="network-postback-key-copy">
            {copiedKey ? t("networkPostback.copied") : t("networkPostback.copyKey")}
          </button>
        </div>
      )}
      {error && (
        <p role="alert" className="text-sm text-[var(--tc-danger)]">
          {error}
        </p>
      )}
      <ConfirmDialog open={pending !== null} {...confirm} busy={busy} onCancel={onCancel} onConfirm={onConfirm} />
    </>
  );
}

// #666 A2 + 用户 2026-12-06：给联盟一条自动拼好的 GET S2S 链接；「生成/重新生成」回填密钥；宏面板点选追加。
export default function NetworkPostbackKey({ networkId, prefix, onChanged }: Props) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [plain, setPlain] = useState<string | null>(null);
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [copiedKey, setCopiedKey] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [extra, setExtra] = useState<string[]>([]);
  const [pending, setPending] = useState<"generate" | "revoke" | null>(null);

  const settingsQ = useQuery({ queryKey: ["settings"], queryFn: fetchSettings, ...settingsRetryOptions });
  const aliases = settingsQ.data?.settings.postback.aliases;
  const origin = typeof window !== "undefined" ? window.location.origin : "";
  const effectiveKey =
    plain ?? (prefix ? t("networkPostback.keyPlaceholder") : settingsQ.data?.postback.key || "<POSTBACK_KEY>");
  const url = useMemo(() => buildUrl(origin, effectiveKey, aliases, extra), [origin, effectiveKey, aliases, extra]);

  const toggle = (param: string, token: string) =>
    setExtra((cur) =>
      cur.some((x) => x.startsWith(`${param}=`))
        ? cur.filter((x) => !x.startsWith(`${param}=`))
        : [...cur, `${param}=${token}`],
    );

  const flash = (setter: (v: boolean) => void) => {
    setter(true);
    window.setTimeout(() => setter(false), 1500);
  };

  const execute = async (action: "generate" | "revoke") => {
    setBusy(true);
    setError(null);
    try {
      if (action === "generate") setPlain((await generateNetworkPostbackKey(networkId)).key);
      else {
        await revokeNetworkPostbackKey(networkId);
        setPlain(null);
      }
      onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : t("networkPostback.failed"));
    } finally {
      setBusy(false);
    }
  };

  const request = (action: "generate" | "revoke") =>
    action === "generate" && !prefix ? void execute("generate") : setPending(action);

  const copy = async (text: string, isKey: boolean) => {
    try {
      await navigator.clipboard.writeText(text);
      flash(isKey ? setCopiedKey : setCopiedUrl);
    } catch {
      setError(t("networkPostback.clipboardUnavailable"));
    }
  };

  const confirmNow = () => {
    const a = pending;
    setPending(null);
    if (a) void execute(a);
  };

  return (
    <div className="space-y-2" data-testid="network-postback-key">
      <UrlInfo url={url} copied={copiedUrl} onCopy={() => void copy(url, false)} />
      <MacroPicker extra={extra} onToggle={toggle} onReset={() => setExtra([])} />
      <KeyActions
        busy={busy}
        hasKey={!!prefix}
        onGenerate={() => request("generate")}
        onRevoke={() => request("revoke")}
      />
      <Extras
        prefix={prefix}
        plain={plain}
        copiedKey={copiedKey}
        error={error}
        pending={pending}
        busy={busy}
        onCopyKey={() => void copy(plain ?? "", true)}
        onCancel={() => setPending(null)}
        onConfirm={confirmNow}
      />
    </div>
  );
}
