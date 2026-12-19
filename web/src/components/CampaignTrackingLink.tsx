/**
 * @module web/src/components/CampaignTrackingLink
 * Campaign 详情页顶部的跟踪链接：基础投放地址 + 所选流量来源的参数宏，点击即复制。
 * 来源详情复用 RelationSelect 的查询缓存；未启用的 Campaign 不请求链接、直接提示。
 */
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@mantine/core";

import i18n from "../lib/i18n";
import { createTrackingLink, getEntity } from "../lib/entities";
import { appendSourceParams, sourceParamRows, sourceParamMapping } from "../lib/source-tracking-params";
import { Icon } from "./icons";

const zh = () => i18n.language === "zh-CN";

/** 渲染 Campaign 完整跟踪链接复制按钮及入参映射摘要。 */
export default function CampaignTrackingLink({
  campaignId,
  active,
  sourceId,
  domainId = "",
  inboundParameters,
}: {
  campaignId: string | null;
  active: boolean;
  sourceId: string;
  domainId?: string;
  inboundParameters?: unknown;
}) {
  const [copied, setCopied] = useState<"ok" | "error" | null>(null);
  const base = useQuery({
    queryKey: ["campaign", campaignId, "tracking-link-base", sourceId, domainId],
    queryFn: () => createTrackingLink(campaignId!),
    enabled: Boolean(campaignId) && active,
    retry: false,
    staleTime: 0,
  });
  const source = useQuery({
    queryKey: ["entity", "sources", sourceId],
    queryFn: ({ signal }) => getEntity("sources", sourceId, signal),
    enabled: Boolean(sourceId),
    retry: false,
    staleTime: 0,
  });
  const domain = useQuery({
    queryKey: ["entity", "domains", domainId],
    queryFn: ({ signal }) => getEntity("domains", domainId, signal),
    enabled: Boolean(domainId),
    retry: false,
    staleTime: 0,
  });

  const rows = sourceParamRows(source.data?.api_config);
  let resolvedBaseUrl = base.data?.url ?? "";
  const selectedHost = typeof domain.data?.hostname === "string" ? domain.data.hostname.trim().toLowerCase() : "";
  if (resolvedBaseUrl && selectedHost && /^[a-z0-9.-]+$/.test(selectedHost)) {
    try {
      const parsedUrl = new URL(resolvedBaseUrl);
      parsedUrl.host = selectedHost;
      resolvedBaseUrl = parsedUrl.toString();
    } catch {
      /* 保持原 URL */
    }
  }
  const link = resolvedBaseUrl ? appendSourceParams(resolvedBaseUrl, rows) : "";
  const mapping = sourceParamMapping(rows, inboundParameters);

  let status: string | null = null;
  if (!campaignId) status = zh() ? "保存后生成跟踪链接" : "Save the campaign to get a tracking link";
  else if (!active) status = zh() ? "启用并保存后生成跟踪链接" : "Activate and save to get a tracking link";
  else if (base.isPending) status = zh() ? "正在生成…" : "Generating…";
  else if (base.isError)
    status = base.error instanceof Error ? base.error.message : zh() ? "无法生成链接" : "Link unavailable";

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link);
      setCopied("ok");
    } catch {
      setCopied("error");
    }
  };

  return (
    <div
      data-testid="campaign-tracking-link"
      className="order-last flex w-full min-w-0 items-center gap-2 md:order-none md:w-auto md:flex-1"
    >
      {link ? (
        <Button
          type="button"
          variant="default"
          size="xs"
          data-testid="campaign-tracking-link-copy"
          onClick={copy}
          title={zh() ? "点击复制跟踪链接" : "Click to copy the tracking link"}
          leftSection={<Icon name="copy" width={14} height={14} className="shrink-0" aria-hidden="true" />}
          className="min-w-0 max-w-full font-mono"
          classNames={{ label: "min-w-0 flex items-center gap-2" }}
        >
          <span className="truncate" data-testid="campaign-tracking-link-url">
            {link}
          </span>
          <span className="shrink-0 font-sans text-[var(--tc-muted)]" role="status">
            {copied === "ok"
              ? zh()
                ? "已复制"
                : "Copied"
              : copied === "error"
                ? zh()
                  ? "复制失败"
                  : "Copy failed"
                : ""}
          </span>
        </Button>
      ) : (
        <span data-testid="campaign-tracking-link-status" className="truncate text-xs text-[var(--tc-muted)]">
          {status}
        </span>
      )}
      {link && sourceId && rows.length === 0 && source.isSuccess && (
        <span className="shrink-0 text-xs text-[var(--tc-muted)]">
          {zh() ? "所选来源未配置参数" : "Source has no parameters"}
        </span>
      )}
      {link && mapping.length > 0 && (
        <span
          data-testid="tracking-param-mapping"
          className="flex shrink-0 flex-wrap items-center gap-x-2 text-xs text-[var(--tc-muted)]"
        >
          {mapping.map((entry) => (
            <span key={entry.name} data-testid={`tracking-param-${entry.name}`}>
              {entry.name} → {entry.field ?? (zh() ? "未映射" : "not mapped")}
            </span>
          ))}
        </span>
      )}
    </div>
  );
}
