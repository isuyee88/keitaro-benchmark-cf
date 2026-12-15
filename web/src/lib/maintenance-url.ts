// maintenance-url.ts —— #1547：维护页（Logs / S2S / Archive / Geo DBs）Tab 与筛选的 URL 状态。
// 与 Dashboard / Logs 查询一致：URL 是刷新、分享、后退恢复的唯一事实源；只替换本页自有键。

import {
  ATTEMPT_STATES,
  EMPTY_S2S_LOG_FILTER,
  ENTITY_TYPES,
  TASK_STATES,
  type S2SLogFilter,
  type S2SView,
} from "../../../shared/postback-log";

// ── Logs ─────────────────────────────────────────────────────────────────────
export const LOGS_TABS = ["System", "Received postbacks", "S2S postbacks", "Traffic log", "SSL"] as const;
export type LogsTab = (typeof LOGS_TABS)[number];

const LOGS_TAB_PARAM: Record<LogsTab, string> = {
  System: "system",
  "Received postbacks": "received",
  "S2S postbacks": "s2s",
  "Traffic log": "traffic",
  SSL: "ssl",
};
const LOGS_TAB_FROM_PARAM: Record<string, LogsTab> = Object.fromEntries(
  Object.entries(LOGS_TAB_PARAM).map(([tab, param]) => [param, tab as LogsTab]),
);

const LOGS_OWNED = ["tab", "q", "level", "category", "action"] as const;
const TOKEN_RE = /^[A-Za-z0-9_-]{1,40}$/;
const MAX_SEARCH_LENGTH = 64;

export interface LogsUrlState {
  tab: LogsTab;
  q: string;
  level: "" | "ok" | "error";
  category: string;
  action: string;
}

function tokenParam(value: string | null): string {
  return value && TOKEN_RE.test(value) ? value : "";
}

export function parseLogsQuery(params: URLSearchParams): LogsUrlState {
  const rawQ = params.get("q") ?? "";
  const rawLevel = params.get("level");
  return {
    tab: LOGS_TAB_FROM_PARAM[params.get("tab") ?? ""] ?? "System",
    q: rawQ.length <= MAX_SEARCH_LENGTH ? rawQ : "",
    level: rawLevel === "ok" || rawLevel === "error" ? rawLevel : "",
    category: tokenParam(params.get("category")),
    action: tokenParam(params.get("action")),
  };
}

export function logsQueryParams(existing: URLSearchParams, state: LogsUrlState): URLSearchParams {
  const next = new URLSearchParams(existing);
  for (const key of LOGS_OWNED) next.delete(key);
  if (state.tab !== "System") next.set("tab", LOGS_TAB_PARAM[state.tab]);
  if (state.q.trim()) next.set("q", state.q);
  if (state.level) next.set("level", state.level);
  if (state.category) next.set("category", state.category);
  if (state.action) next.set("action", state.action);
  return next;
}

// ── Archive ──────────────────────────────────────────────────────────────────
export const ARCHIVE_TABS = [
  "campaigns",
  "flows",
  "offers",
  "landings",
  "sources",
  "networks",
  "groups",
  "domains",
  "users",
] as const;
export type ArchiveTab = (typeof ARCHIVE_TABS)[number];
const DEFAULT_ARCHIVE_TAB: ArchiveTab = "campaigns";

export function parseArchiveTab(params: URLSearchParams): ArchiveTab {
  const tab = params.get("tab") ?? "";
  return (ARCHIVE_TABS as readonly string[]).includes(tab) ? (tab as ArchiveTab) : DEFAULT_ARCHIVE_TAB;
}

export function archiveQueryParams(existing: URLSearchParams, tab: ArchiveTab): URLSearchParams {
  const next = new URLSearchParams(existing);
  if (tab === DEFAULT_ARCHIVE_TAB) next.delete("tab");
  else next.set("tab", tab);
  return next;
}

// ── Geo & IP DBs ─────────────────────────────────────────────────────────────
export type GeoDbsTab = "databases" | "settings";

export function parseGeoDbsTab(params: URLSearchParams): GeoDbsTab {
  return params.get("tab") === "settings" ? "settings" : "databases";
}

export function geoDbsQueryParams(existing: URLSearchParams, tab: GeoDbsTab): URLSearchParams {
  const next = new URLSearchParams(existing);
  if (tab === "databases") next.delete("tab");
  else next.set("tab", tab);
  return next;
}

// ── S2S delivery logs ────────────────────────────────────────────────────────
const S2S_OWNED = ["view", "since", "until", "entity_type", "entity_id", "state"] as const;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_ENTITY_ID_LENGTH = 128;

export interface S2SQueryState {
  view: S2SView;
  filter: S2SLogFilter;
}

function dateParam(value: string | null): string {
  if (!value || !DATE_RE.test(value)) return "";
  return Number.isFinite(Date.parse(`${value}T00:00:00.000Z`)) ? value : "";
}

export function parseS2SQuery(params: URLSearchParams): S2SQueryState {
  const view: S2SView = params.get("view") === "attempts" ? "attempts" : "queue";
  const states: readonly string[] = view === "queue" ? TASK_STATES : ATTEMPT_STATES;
  const rawEntityType = params.get("entity_type") ?? "";
  const rawEntityId = (params.get("entity_id") ?? "").trim();
  const rawState = params.get("state") ?? "";
  return {
    view,
    filter: {
      ...EMPTY_S2S_LOG_FILTER,
      since: dateParam(params.get("since")),
      until: dateParam(params.get("until")),
      entity_type: (ENTITY_TYPES as readonly string[]).includes(rawEntityType) ? rawEntityType : "",
      entity_id: rawEntityId.length > 0 && rawEntityId.length <= MAX_ENTITY_ID_LENGTH ? rawEntityId : "",
      state: states.includes(rawState) ? rawState : "",
    },
  };
}

export function s2sQueryParams(existing: URLSearchParams, state: S2SQueryState): URLSearchParams {
  const next = new URLSearchParams(existing);
  for (const key of S2S_OWNED) next.delete(key);
  if (state.view !== "queue") next.set("view", state.view);
  for (const key of ["since", "until", "entity_type", "entity_id", "state"] as const) {
    const value = state.filter[key];
    if (value) next.set(key, value);
  }
  return next;
}
