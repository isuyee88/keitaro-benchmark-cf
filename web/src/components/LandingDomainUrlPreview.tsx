/**
 * @module web/src/components/LandingDomainUrlPreview
 * Landing editor preview bar showing the bound domain + URL alias with one-click copy.
 */
import { useState } from "react";
import { UnstyledButton } from "@mantine/core";
import { useQuery } from "@tanstack/react-query";
import { buildLandingAccessUrl } from "../../../shared/entity-alias";
import { getEntity } from "../lib/entities";

/**
 * Displays the resolved Landing access URL for the selected domain and alias, with clipboard copy.
 */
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
  const previewUrl = buildLandingAccessUrl({
    origin: window.location.origin,
    landingId,
    alias: cleanAlias,
    boundHost: host,
  });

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
      <div className="ml-auto flex items-center gap-3">
        <a
          href={previewUrl}
          target="_blank"
          rel="noopener noreferrer"
          data-testid="landing-domain-url-open"
          className="tc-link text-xs"
        >
          Open ↗
        </a>
        <UnstyledButton type="button" onClick={copy} className="tc-link text-xs">
          {copied ? "Copied" : "Copy"}
        </UnstyledButton>
      </div>
    </div>
  );
}
