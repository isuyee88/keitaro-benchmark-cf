import { useState } from "react";
import { generateNetworkPostbackKey, revokeNetworkPostbackKey } from "../lib/entities";
import ConfirmDialog from "./ConfirmDialog";

const CONFIRM_COPY = {
  generate: {
    title: "Rotate postback key",
    message: "Rotate this key? The current key stops working as soon as the new one is issued.",
    confirmLabel: "Rotate key",
    tone: "default" as const,
  },
  revoke: {
    title: "Revoke postback key",
    message: "Revoke this key? Postbacks using it will be rejected immediately.",
    confirmLabel: "Revoke key",
    tone: "danger" as const,
  },
};

function PlainKeyBanner({ plain, copied, onCopy }: { plain: string; copied: boolean; onCopy: () => void }) {
  return (
    <div className="space-y-1" role="status">
      <code className="block break-all rounded border p-2 text-xs" data-testid="network-postback-key-plain">
        {plain}
      </code>
      <p className="text-xs text-[var(--tc-muted)]">
        Copy it now and send it in the x-postback-key header. It cannot be shown again.
      </p>
      <button type="button" className="tc-btn" onClick={onCopy}>
        {copied ? "Copied" : "Copy key"}
      </button>
    </div>
  );
}

interface NetworkPostbackKeyProps {
  networkId: string;
  prefix: string | null;
  onChanged: () => void;
}

// #666 A2：Network 回传密钥面板。库内只存摘要，明文仅在生成/轮换后显示一次。
export default function NetworkPostbackKey({ networkId, prefix, onChanged }: NetworkPostbackKeyProps) {
  const [busy, setBusy] = useState(false);
  const [plain, setPlain] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pendingAction, setPendingAction] = useState<"generate" | "revoke" | null>(null);

  const execute = async (action: "generate" | "revoke") => {
    setBusy(true);
    setError(null);
    setCopied(false);
    try {
      if (action === "generate") {
        const issued = await generateNetworkPostbackKey(networkId);
        setPlain(issued.key);
      } else {
        await revokeNetworkPostbackKey(networkId);
        setPlain(null);
      }
      onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Request failed");
    } finally {
      setBusy(false);
    }
  };

  const requestAction = (action: "generate" | "revoke") => {
    if (action === "generate" && !prefix) {
      void execute("generate");
      return;
    }
    setPendingAction(action);
  };

  const confirmCopy = pendingAction ? CONFIRM_COPY[pendingAction] : CONFIRM_COPY.generate;

  return (
    <div className="space-y-2" data-testid="network-postback-key">
      <span className="block text-sm text-[var(--tc-text)]">Postback key</span>
      <p className="text-xs text-[var(--tc-muted)]">
        {prefix
          ? `Active key ${prefix}… (the full key is shown only once when issued).`
          : "No Network key issued. Postbacks from this Network currently rely on the shared global key."}
      </p>
      {plain && (
        <PlainKeyBanner
          plain={plain}
          copied={copied}
          onCopy={() => void navigator.clipboard.writeText(plain).then(() => setCopied(true))}
        />
      )}
      {error && (
        <p role="alert" className="text-sm text-[var(--tc-danger)]">
          {error}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <button type="button" className="tc-btn" disabled={busy} onClick={() => requestAction("generate")}>
          {prefix ? "Rotate key" : "Generate key"}
        </button>
        {prefix && (
          <button type="button" className="tc-btn" disabled={busy} onClick={() => requestAction("revoke")}>
            Revoke key
          </button>
        )}
      </div>
      <ConfirmDialog
        open={pendingAction !== null}
        {...confirmCopy}
        busy={busy}
        onCancel={() => setPendingAction(null)}
        onConfirm={() => {
          const act = pendingAction;
          setPendingAction(null);
          if (act) void execute(act);
        }}
      />
    </div>
  );
}
