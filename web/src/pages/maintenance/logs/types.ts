/**
 * @module web/src/pages/maintenance/logs/types
 * Shared types, constants, and pure formatting helpers for Maintenance → Logs.
 */
import { formatDate } from "../../../lib/display-format";
import { LOGS_TABS, type LogsTab } from "../../../lib/maintenance-url";

export interface RollupRun {
  hour: string;
  rows: number;
  ok: boolean;
  error: string | null;
  updatedAt: string;
}

export interface SystemAdminLog {
  id: number;
  category: string;
  entityType: string | null;
  entityId: string | null;
  action: string;
  method: string | null;
  url: string | null;
  status: number | null;
  error: string | null;
  metadata: string | null;
  createdAt: string;
}

export interface HistoryCursor {
  before: string;
  beforeId?: string | number;
  contextSnapshotIso?: string;
}

export const newWindow = () => ({
  snapshot: Date.now(),
  revision: crypto.randomUUID(),
  page: 0,
  cursors: [undefined] as Array<HistoryCursor | undefined>,
});

export interface LogRow {
  ts: string;
  level: string;
  context: string;
  message: string;
  /** #298：实际管线分支的可读文本；无对应分支信息时为 null（显示 —）。 */
  reason: string | null;
  conversionId?: string;
  clickId?: string;
  requestUrl?: string;
  destinationUrl?: string;
  retryLabel?: string;
  retryTone?: "ok" | "error" | "warn" | "muted";
  detail?: SystemAdminLog | null;
}

export const KNOWN_SYSTEM_CATEGORIES = [
  "postback",
  "s2s",
  "rollup",
  "click_404",
  "click_blocked",
  "cron",
  "maintenance",
  "auth",
  "capi",
  "alarm",
  "ipdb",
  "settings",
  "user",
  "privacy",
  "optimizer",
  "sync",
] as const;

export const KNOWN_POSTBACK_ACTIONS = [
  "inbound_ok",
  "inbound_rejected",
  "ignored",
  "inbound_error",
  "outbound_fetch",
] as const;

export function formatMetadataJson(raw: string | null): string {
  if (!raw) return "—";
  try {
    return JSON.stringify(JSON.parse(raw), null, 2);
  } catch {
    return raw;
  }
}

/** Received conversion states, not outbound HTTP delivery results. */
export interface LogSummary {
  total: number;
  success: number;
  failed: number;
}

export const EMPTY_SUMMARY: LogSummary = { total: 0, success: 0, failed: 0 };

export const TABS = LOGS_TABS;
export type Tab = LogsTab;

export const TAB_SLUG: Record<Tab, string> = {
  System: "system",
  "Received postbacks": "received",
  "S2S postbacks": "s2s",
  "Traffic log": "traffic",
  SSL: "ssl",
};

export const TAB_LABEL_KEY: Record<Tab, string> = {
  System: "maintenance.logs.tab.system",
  "Received postbacks": "maintenance.logs.tab.received",
  "S2S postbacks": "maintenance.logs.tab.s2s",
  "Traffic log": "maintenance.logs.tab.traffic",
  SSL: "maintenance.logs.tab.ssl",
};

/** Clean log 的服务端 scope；S2S 保留独立记录，无清理入口。 */
export const CLEAN_SCOPE: Partial<Record<Tab, "system" | "postbacks" | "traffic">> = {
  System: "system",
  "Received postbacks": "postbacks",
  "Traffic log": "traffic",
};

/** 清理截止时间：默认保留最近 7 天，不限制历史只读列表的可达性。 */
export function defaultCutoff(): string {
  return formatDate(new Date(Date.now() - 7 * 24 * 3600_000).toISOString(), { zone: "UTC" });
}
