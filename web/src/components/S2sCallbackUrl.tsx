/**
 * @module web/src/components/S2sCallbackUrl
 * Displays and copies the pre-assembled inbound S2S postback callback URL for traffic sources and affiliate networks.
 */
import { useState } from "react";
import { Button } from "@mantine/core";
import { useQuery } from "@tanstack/react-query";
import { fetchSettings, type PostbackAliases } from "../lib/settings";
import { settingsRetryOptions } from "../lib/settings-retry";

function p(n: string[] | undefined, fb: string): string {
  return encodeURIComponent(n?.[0] ?? fb);
}

function build(origin: string, key: string, aliases: PostbackAliases | undefined): string {
  return (
    `${origin}/api/postback?key=${encodeURIComponent(key)}` +
    `&${p(aliases?.subid, "subid")}={click_id}` +
    `&${p(aliases?.tid, "transaction_id")}={transaction_id}` +
    `&${p(aliases?.status, "status")}={status}` +
    `&${p(aliases?.payout, "payout")}={payout}` +
    `&${p(aliases?.date, "date")}={date}`
  );
}

/**
 * 给流量源/联盟配置 S2S 回传的入站回调地址（自动拼好，一键复制）。用在各类 S2S postback 编辑器顶部。
 */
export default function S2sCallbackUrl() {
  const [copied, setCopied] = useState(false);
  const q = useQuery({ queryKey: ["settings"], queryFn: fetchSettings, ...settingsRetryOptions });
  const origin = typeof window !== "undefined" ? window.location.origin : "";
  const key = q.data?.postback.key ?? "<POSTBACK_KEY>";
  const url = build(origin, key, q.data?.settings.postback.aliases);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      /* copy unsupported: stay quiet, user can select manually */
    }
  };

  return (
    <div className="space-y-1">
      <span className="block text-xs text-[var(--tc-text-muted)]">
        给流量源/联盟配置 S2S 回传（我们的回调地址）：复制后粘贴到对端
      </span>
      <code
        className="block break-all rounded border border-[var(--tc-border)] bg-[var(--tc-surface-muted)] p-2 font-mono text-xs"
        data-testid="s2s-callback-url"
      >
        {url}
      </code>
      <Button
        type="button"
        size="sm"
        disabled={!url.includes("{click_id}")}
        onClick={() => void copy()}
        data-testid="s2s-callback-url-copy"
      >
        {copied ? "已复制" : "复制 S2S 回传地址"}
      </Button>
    </div>
  );
}
