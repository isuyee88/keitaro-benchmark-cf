/**
 * @module web/src/components/NetworkPostbackKey
 * 联盟 S2S 回传密钥管理与带宏回传 URL 构建面板。
 */
import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Badge, Button } from "@mantine/core";
import { useTranslation } from "react-i18next";
import { generateNetworkPostbackKey, revokeNetworkPostbackKey } from "../lib/entities";
import {
  buildNetworkPostbackUrl,
  getNetworkTemplateExtraMacros,
  type NetworkMacroChip,
} from "../lib/network-postback-url";
import { fetchSettings } from "../lib/settings";
import { settingsRetryOptions } from "../lib/settings-retry";
import ConfirmDialog from "./ConfirmDialog";
import { TcCopyButton } from "./ui-blocks/barrel";

interface Props {
  networkId?: string;
  prefix: string | null;
  templateId?: string;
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

function UrlInfo({
  url,
  templateName,
  setupHint,
}: {
  url: string;
  templateName: string | null;
  setupHint: string | null;
}) {
  const { t } = useTranslation();
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm text-[var(--tc-text)]">{t("networkPostback.shareTitle")}</span>
        {templateName && (
          <Badge size="xs" variant="light" color="teal" data-testid="network-s2s-template-badge">
            {templateName} 宏已自动套用
          </Badge>
        )}
      </div>
      <code
        className="block break-all rounded border border-[var(--tc-border)] bg-[var(--tc-surface-muted)] p-2 font-mono text-xs"
        data-testid="network-s2s-url"
      >
        {url}
      </code>
      <TcCopyButton
        value={url}
        size="sm"
        disabled={!url}
        label={t("networkPostback.copyUrl")}
        copiedLabel={t("networkPostback.copied")}
        testId="network-s2s-url-copy"
      />
      <p className="text-xs text-[var(--tc-muted)]">{setupHint ?? t("networkPostback.pasteHint")}</p>
    </>
  );
}

function MacroPicker({
  extra,
  templateMacros,
  onToggle,
  onReset,
}: {
  extra: string[];
  templateMacros: readonly NetworkMacroChip[];
  onToggle: (a: string, b: string) => void;
  onReset: () => void;
}) {
  const { t } = useTranslation();
  const chips = templateMacros.length > 0 ? [...templateMacros, ...MACROS] : MACROS;
  return (
    <div className="rounded-md border border-[var(--tc-border)] p-2">
      <div className="mb-1 flex items-center justify-between">
        <span className="text-xs text-[var(--tc-text-muted)]">{t("networkPostback.macrosHint")}</span>
        {extra.length > 0 && (
          <Button variant="subtle" size="compact-xs" onClick={onReset}>
            {t("networkPostback.resetMacros")}
          </Button>
        )}
      </div>
      <div className="flex flex-wrap gap-1.5">
        {chips.map((m) => {
          const active = extra.some((x) => x.startsWith(`${m.param}=`));
          return (
            <Button
              key={`${m.param}:${m.token}`}
              variant={active ? "light" : "default"}
              size="compact-xs"
              aria-pressed={active}
              onClick={() => onToggle(m.param, m.token)}
              data-testid={`s2s-macro-${m.label.toLowerCase().replace(/\s+/g, "-")}`}
              title={`${m.label}: ${m.token}`}
            >
              {m.token}
            </Button>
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
      <Button variant="default" size="sm" disabled={busy} onClick={onGenerate}>
        {hasKey ? t("networkPostback.regenerate") : t("networkPostback.generate")}
      </Button>
      {hasKey && (
        <Button variant="default" size="sm" disabled={busy} onClick={onRevoke}>
          {t("networkPostback.revoke")}
        </Button>
      )}
    </div>
  );
}

function Extras({
  prefix,
  plain,
  error,
  pending,
  busy,
  onCancel,
  onConfirm,
}: {
  prefix: string | null;
  plain: string | null;
  error: string | null;
  pending: "generate" | "revoke" | null;
  busy: boolean;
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
          <TcCopyButton
            value={plain}
            size="sm"
            label={t("networkPostback.copyKey")}
            copiedLabel={t("networkPostback.copied")}
            testId="network-postback-key-copy"
          />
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

function KeySection(props: {
  networkId?: string;
  busy: boolean;
  prefix: string | null;
  plain: string | null;
  error: string | null;
  pending: "generate" | "revoke" | null;
  onRequest: (action: "generate" | "revoke") => void;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  if (!props.networkId) {
    return (
      <p className="text-xs text-[var(--tc-muted)]">
        保存联盟后可在此一键生成该联盟专属独立 Postback Key（保存前默认预览全局 Postback Key）。
      </p>
    );
  }
  return (
    <>
      <KeyActions
        busy={props.busy}
        hasKey={!!props.prefix}
        onGenerate={() => props.onRequest("generate")}
        onRevoke={() => props.onRequest("revoke")}
      />
      <Extras
        prefix={props.prefix}
        plain={props.plain}
        error={props.error}
        pending={props.pending}
        busy={props.busy}
        onCancel={props.onCancel}
        onConfirm={props.onConfirm}
      />
    </>
  );
}

/**
 * 联盟 S2S 回传密钥面板：生成/吊销密钥、复制完整回传 URL 与按需追加宏参数。
 */
export default function NetworkPostbackKey({ networkId, prefix, templateId, onChanged }: Props) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [plain, setPlain] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [extra, setExtra] = useState<string[]>([]);
  const [pending, setPending] = useState<"generate" | "revoke" | null>(null);

  const settingsQ = useQuery({ queryKey: ["settings"], queryFn: fetchSettings, ...settingsRetryOptions });
  const aliases = settingsQ.data?.settings.postback.aliases;
  const networkTemplate = useMemo(
    () => settingsQ.data?.settings.templates?.networks?.find((item) => item.id === templateId),
    [settingsQ.data?.settings.templates?.networks, templateId],
  );
  const templateMacros = useMemo(() => getNetworkTemplateExtraMacros(templateId), [templateId]);
  const origin = typeof window !== "undefined" ? window.location.origin : "";
  const effectiveKey =
    plain ?? (prefix ? t("networkPostback.keyPlaceholder") : settingsQ.data?.postback.key || "<POSTBACK_KEY>");
  const built = useMemo(
    () => buildNetworkPostbackUrl({ origin, key: effectiveKey, aliases, template: networkTemplate, extra }),
    [origin, effectiveKey, aliases, networkTemplate, extra],
  );

  const toggle = (param: string, token: string) =>
    setExtra((cur) =>
      cur.some((x) => x.startsWith(`${param}=`))
        ? cur.filter((x) => !x.startsWith(`${param}=`))
        : [...cur, `${param}=${token}`],
    );

  const execute = async (action: "generate" | "revoke") => {
    if (!networkId) return;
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

  const confirmNow = () => {
    const a = pending;
    setPending(null);
    if (a) void execute(a);
  };

  return (
    <div className="space-y-2" data-testid="network-postback-key">
      <UrlInfo url={built.url} templateName={built.templateName} setupHint={built.setupHint} />
      <MacroPicker extra={extra} templateMacros={templateMacros} onToggle={toggle} onReset={() => setExtra([])} />
      <KeySection
        networkId={networkId}
        busy={busy}
        prefix={prefix}
        plain={plain}
        error={error}
        pending={pending}
        onRequest={request}
        onCancel={() => setPending(null)}
        onConfirm={confirmNow}
      />
    </div>
  );
}
