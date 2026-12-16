/**
 * @module web/src/pages/maintenance/logs/logsColumns
 * Column definitions for TcDataTable in Maintenance → Logs.
 */
import { Anchor } from "@mantine/core";
import type { TFunction } from "i18next";
import type { DataTableColumn } from "mantine-datatable";

import { formatDateTime } from "../../../lib/display-format";
import type { LogRow, SystemAdminLog } from "./types";

function renderConversionClickCell(r: LogRow, t: TFunction) {
  if (!r.conversionId || r.conversionId === "—") return "—";
  return (
    <div className="whitespace-normal font-mono text-xs leading-4">
      <div>
        {t("maintenance.logs.convInline", {
          id: r.conversionId,
          defaultValue: `conv: ${r.conversionId}`,
        })}
      </div>
      {r.clickId && r.clickId !== "—" && (
        <div>
          {t("maintenance.logs.clickInline", {
            id: r.clickId,
            defaultValue: `click: ${r.clickId}`,
          })}
        </div>
      )}
    </div>
  );
}

function retryCellClassName(r: LogRow): string {
  const tone =
    r.retryTone === "ok"
      ? "text-[var(--tc-success-strong)]"
      : r.retryTone === "error"
        ? "text-[var(--tc-neg)]"
        : r.retryTone === "warn"
          ? "text-[var(--tc-warning-text)]"
          : "text-[var(--tc-muted)]";
  return `text-xs [overflow-wrap:anywhere] whitespace-normal ${tone}`;
}

function renderMessageCell(
  r: LogRow,
  t: TFunction,
  onSelectDetail: (detail: SystemAdminLog | null) => void,
) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <span>{r.message}</span>
      {r.detail && (r.detail.metadata || r.detail.url) && (
        <Anchor
          component="button"
          type="button"
          size="xs"
          className="tc-link shrink-0"
          onClick={() => onSelectDetail(r.detail ?? null)}
        >
          {t("maintenance.logs.detailsButton", { defaultValue: "Details" })}
        </Anchor>
      )}
    </div>
  );
}

export function buildLogsColumns(
  t: TFunction,
  onSelectDetail: (detail: SystemAdminLog | null) => void,
): DataTableColumn<LogRow>[] {
  return [
    {
      accessor: "ts",
      title: t("maintenance.logs.colDateTime", { defaultValue: "Date and time" }),
      width: 180,
      render: (r) => (r.ts ? formatDateTime(r.ts) : "—"),
    },
    {
      accessor: "level",
      title: t("maintenance.logs.colLevel", { defaultValue: "Level" }),
      width: 90,
      cellsClassName: (r) =>
        r.level === "ERROR" || r.level === "REJECTED" ? "text-[var(--tc-neg)] font-medium" : "text-[var(--tc-muted)]",
      render: (r) => r.level,
    },
    {
      accessor: "reason",
      title: t("maintenance.logs.colReason", { defaultValue: "Reason" }),
      width: 280,
      cellsClassName: "[overflow-wrap:anywhere]",
      // #298：实际管线分支原因；无分支信息显示 —。
      render: (r) => r.reason ?? "—",
    },
    {
      accessor: "context",
      title: t("maintenance.logs.colContext", { defaultValue: "Context" }),
      width: 120,
      cellsClassName: "[overflow-wrap:anywhere]",
      render: (r) => r.context,
    },
    {
      accessor: "conversionId",
      title: t("maintenance.logs.colConversionClick", { defaultValue: "Conversion / Click" }),
      width: 220,
      cellsClassName: "[overflow-wrap:anywhere]",
      render: (r) => renderConversionClickCell(r, t),
    },
    {
      accessor: "requestUrl",
      title: t("maintenance.logs.colRequestUrl", { defaultValue: "Request URL" }),
      width: 280,
      cellsClassName: "[overflow-wrap:anywhere] font-mono text-xs",
      render: (r) => r.requestUrl ?? "—",
    },
    {
      accessor: "destinationUrl",
      title: t("maintenance.logs.colDestinationUrl", { defaultValue: "Destination URL" }),
      width: 320,
      cellsClassName: "[overflow-wrap:anywhere] font-mono text-xs whitespace-pre-line",
      render: (r) => r.destinationUrl ?? "—",
    },
    {
      accessor: "retryLabel",
      title: t("maintenance.logs.colRetryDelivery", { defaultValue: "Retry / Delivery" }),
      width: 220,
      cellsClassName: retryCellClassName,
      render: (r) => r.retryLabel ?? "—",
    },
    {
      accessor: "message",
      title: t("maintenance.logs.colMessage", { defaultValue: "Message" }),
      cellsClassName: "text-[var(--tc-muted)] [overflow-wrap:anywhere]",
      render: (r) => renderMessageCell(r, t, onSelectDetail),
    },
  ];
}
