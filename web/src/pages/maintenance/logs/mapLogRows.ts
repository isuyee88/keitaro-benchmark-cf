/**
 * @module web/src/pages/maintenance/logs/mapLogRows
 * Pure row-mapping helpers transforming System, Received postbacks, and Traffic log payloads into LogRow[].
 */
import type { TFunction } from "i18next";

import type { ClickRow } from "../../../lib/clicks";
import type { ConversionRow } from "../../../lib/conversions";
import { receivedPostbackReason, trafficClickReason } from "../../../lib/log-reasons";
import { deriveSystemLogView, type LogLabelResolver } from "../../../lib/system-log-meta";
import type { LogRow, RollupRun, SystemAdminLog, Tab } from "./types";

interface MapLogRowsParams {
  tab: Tab;
  rollupEnabled: boolean;
  systemAdminEnabled: boolean;
  rollupRuns: RollupRun[] | undefined;
  systemAdminLogs: SystemAdminLog[] | undefined;
  conversions: ConversionRow[] | undefined;
  clicks: ClickRow[] | undefined;
  t: TFunction;
  logLabel: LogLabelResolver;
}

function mapRollupRows(rollupRuns: RollupRun[] | undefined, t: TFunction): LogRow[] {
  return (rollupRuns ?? []).map((r) => ({
    ts: r.updatedAt,
    level: r.ok ? "OK" : "ERROR",
    context: "rollup",
    message: t("maintenance.logs.rollupMessage", {
      hour: r.hour,
      rows: r.rows,
      error: r.error
        ? t("maintenance.logs.rollupErrorSuffix", { error: r.error, defaultValue: ` · ${r.error}` })
        : "",
      defaultValue: `${r.hour} · ${r.rows} rows${r.error ? ` · ${r.error}` : ""}`,
    }),
    reason: null,
    detail: null,
  }));
}

function mapSystemAdminRows(logs: SystemAdminLog[] | undefined, logLabel: LogLabelResolver): LogRow[] {
  return (logs ?? []).map((l) => {
    const isErr = (l.status !== null && l.status >= 400) || Boolean(l.error);
    const ctx = l.entityId ? `${l.category}:${l.entityId}` : l.category;
    const msgParts = [l.method, l.action, l.status != null ? `HTTP ${l.status}` : null].filter(Boolean);
    const view = deriveSystemLogView(l, logLabel);
    return {
      ts: l.createdAt,
      level: isErr ? "ERROR" : "OK",
      context: ctx,
      message: msgParts.join(" · "),
      reason: l.error,
      conversionId: view.conversionId,
      clickId: view.clickId,
      requestUrl: view.requestUrl,
      destinationUrl: view.destinationUrl,
      retryLabel: view.retryLabel,
      retryTone: view.retryTone,
      detail: l,
    };
  });
}

function mapReceivedRows(
  conversions: ConversionRow[] | undefined,
  t: TFunction,
  logLabel: LogLabelResolver,
): LogRow[] {
  return (conversions ?? []).map((r) => ({
    ts: r.createdAt,
    level: r.status === "rejected" ? "REJECTED" : "APPROVED",
    context: "postback",
    message: t("maintenance.logs.receivedMessage", {
      conversionId: r.conversionId,
      clickId: r.clickId,
      revenue: r.revenue,
      defaultValue: `${r.conversionId} · click ${r.clickId} · ${r.revenue} revenue`,
    }),
    reason: receivedPostbackReason(
      { status: r.status, conversionType: r.conversionType, statusRaw: r.statusRaw },
      logLabel,
    ),
  }));
}

function mapTrafficRows(clicks: ClickRow[] | undefined, t: TFunction, logLabel: LogLabelResolver): LogRow[] {
  return (clicks ?? []).map((r) => ({
    ts: r.ts,
    level: r.isBot ? "BOT" : "CLICK",
    context: r.campaignId || "—",
    message: t("maintenance.logs.trafficMessage", {
      clickId: r.clickId,
      country: r.country ?? "—",
      device: r.device ?? "—",
      offerId: r.offerId ?? "—",
      defaultValue: `${r.clickId} · ${r.country ?? "—"} · ${r.device ?? "—"} · offer ${r.offerId ?? "—"}`,
    }),
    reason: trafficClickReason({ isBot: r.isBot, offerId: r.offerId }, logLabel),
  }));
}

export function mapLogRows({
  tab,
  rollupEnabled,
  systemAdminEnabled,
  rollupRuns,
  systemAdminLogs,
  conversions,
  clicks,
  t,
  logLabel,
}: MapLogRowsParams): LogRow[] {
  if (tab === "System") {
    const rollupRows = rollupEnabled ? mapRollupRows(rollupRuns, t) : [];
    const adminRows = systemAdminEnabled ? mapSystemAdminRows(systemAdminLogs, logLabel) : [];
    return [...adminRows, ...rollupRows].sort((a, b) => (b.ts > a.ts ? 1 : b.ts < a.ts ? -1 : 0));
  }
  if (tab === "Received postbacks") return mapReceivedRows(conversions, t, logLabel);
  if (tab === "Traffic log") return mapTrafficRows(clicks, t, logLabel);
  return [];
}
