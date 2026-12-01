import { useState } from "react";
import { generateNetworkPostbackKey, revokeNetworkPostbackKey } from "../lib/entities";

// #666 A2：Network 回传密钥面板。库内只存摘要，明文仅在生成/轮换后显示一次。
export default function NetworkPostbackKey({
  networkId,
  prefix,
  onChanged,
}: {
  networkId: string;
  prefix: string | null;
  onChanged: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [plain, setPlain] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async (action: "generate" | "revoke") => {
    if (action === "revoke" && !window.confirm("Revoke this key? Postbacks using it will be rejected immediately."))
      return;
    if (
      action === "generate" &&
      prefix &&
      !window.confirm("Rotate this key? The current key stops working as soon as the new one is issued.")
    )
      return;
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

  return (
    <div className="space-y-2" data-testid="network-postback-key">
      <span className="block text-sm text-[var(--tc-text)]">Postback key</span>
      <p className="text-xs text-[var(--tc-muted)]">
        {prefix
          ? `Active key ${prefix}… (the full key is shown only once when issued).`
          : "No Network key issued. Postbacks from this Network currently rely on the shared global key."}
      </p>
      {plain && (
        <div className="space-y-1" role="status">
          <code className="block break-all rounded border p-2 text-xs" data-testid="network-postback-key-plain">
            {plain}
          </code>
          <p className="text-xs text-[var(--tc-muted)]">
            Copy it now and send it in the x-postback-key header. It cannot be shown again.
          </p>
          <button
            type="button"
            className="tc-btn"
            onClick={() => {
              void navigator.clipboard.writeText(plain).then(() => setCopied(true));
            }}
          >
            {copied ? "Copied" : "Copy key"}
          </button>
        </div>
      )}
      {error && (
        <p role="alert" className="text-sm text-[var(--tc-danger)]">
          {error}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <button type="button" className="tc-btn" disabled={busy} onClick={() => void run("generate")}>
          {prefix ? "Rotate key" : "Generate key"}
        </button>
        {prefix && (
          <button type="button" className="tc-btn" disabled={busy} onClick={() => void run("revoke")}>
            Revoke key
          </button>
        )}
      </div>
    </div>
  );
}
