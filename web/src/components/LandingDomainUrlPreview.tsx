// LandingDomainUrlPreview.tsx —— 着陆页编辑器内展示「绑定域名 + URL 别名」访问预览，
// 复用 RelationSelect 相同的 ["entity", "domains", domainId] 查询缓存，点击即可复制。
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { getEntity } from "../lib/entities";

export default function LandingDomainUrlPreview({
  domainId,
  alias,
  landingId,
}: {
  domainId: string;
  alias: string;
  landingId?: string | null;
}) {
  const [copied, setCopied] = useState(false);
  const domain = useQuery({
    queryKey: ["entity", "domains", domainId],
    queryFn: ({ signal }) => getEntity("domains", domainId, signal),
    enabled: Boolean(domainId),
    retry: false,
    staleTime: 0,
  });

  const cleanAlias = alias.trim();
  if (!cleanAlias && !domainId) return null;

  const host = typeof domain.data?.hostname === "string" ? domain.data.hostname.trim().toLowerCase() : "";
  const origin = host && /^[a-z0-9.-]+$/.test(host) ? `https://${host}` : window.location.origin;
  const previewUrl = cleanAlias
    ? domainId
      ? `${origin}/${cleanAlias}`
      : `${origin}/lp/${cleanAlias}`
    : landingId
      ? `${origin}/lp/site/${landingId}`
      : "";

  if (!previewUrl) return null;

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(previewUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* 忽略剪贴板权限错误 */
    }
  };

  return (
    <div
      data-testid="landing-domain-url-preview"
      className="flex flex-wrap items-center gap-2 rounded border border-[var(--tc-border)] bg-[var(--tc-surface)] px-3 py-2 text-xs text-[var(--tc-text)]"
    >
      <span className="text-[var(--tc-muted)]">Access URL:</span>
      <code className="font-mono text-xs break-all">{previewUrl}</code>
      <button type="button" onClick={copy} className="tc-link ml-auto text-xs">
        {copied ? "Copied" : "Copy"}
      </button>
    </div>
  );
}
