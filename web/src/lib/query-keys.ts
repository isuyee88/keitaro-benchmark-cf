import type { FilterRule } from "../../../shared/table-filters";
import { EMPTY_S2S_LOG_FILTER, type S2SLogFilter } from "../../../shared/postback-log";
import { dashboardBootstrapQueryKey } from "./dashboard-state";
import type { EntityName } from "./entities";

/** 实体列表键的参数对象；页面与预取必须传同一形状（undefined 字段参与同一哈希）。 */
export interface EntityListKeyParams {
  search?: string;
  state?: string;
  group?: string;
  source?: string;
  network?: string;
  landing?: string;
  clicks?: boolean;
  favourite?: boolean;
  sort: string;
  order: "asc" | "desc";
  sinceIso?: string;
  untilIso?: string;
  page: number;
  pageSize: number;
  flowCounts?: boolean;
  identity?: string;
}

export interface ClickLogKeyParams {
  since: string;
  until: string | undefined;
  filters: readonly FilterRule[];
  pageSize: number;
  cursor: unknown;
  page: number;
  sort: unknown;
  revision: string;
}

export interface ConversionLogKeyParams extends ClickLogKeyParams {
  contextSnapshotIso: string;
}

/** Relation selector list params; offers carry the session identity for permission-gated reads. */
export interface RelationListKeyParams {
  search: string;
  campaignId?: string;
  state?: string;
  identity?: string;
}

/**
 * 前端 TanStack Query 键工厂（已收口范围：dashboard.*、entities.list/detail、
 * logs clicks/conversions/s2s/maintenance、session.me、integrations.capiStatus）。
 * 已收口的键不得在调用点再写字面量；其余页面键按后续切片逐步迁入。
 */
export const queryKeys = {
  session: {
    me: (identity: string) => ["session", "me", identity] as const,
  },
  dashboard: {
    all: () => ["dash"] as const,
    bootstrap: dashboardBootstrapQueryKey,
    campaigns: (identity?: string) =>
      identity ? (["dash", "campaigns", identity] as const) : (["dash", "campaigns"] as const),
    // summary 同时服务主区间与对比区间：对比调用传 (compareSinceIso, since, campaignId)，
    // 主区间传 (since, until, campaignId)；两个键形态相同但时段不同，不会碰撞。
    summary: (since: string, until: string | undefined, campaignId: string, identity?: string) =>
      identity
        ? (["dash", "summary", since, until, campaignId, identity] as const)
        : (["dash", "summary", since, until, campaignId] as const),
    series: (bucket: string, since: string, until: string | undefined, campaignId: string, identity?: string) =>
      identity
        ? (["dash", "series", bucket, since, until, campaignId, identity] as const)
        : (["dash", "series", bucket, since, until, campaignId] as const),
    compareSeries: (bucket: string, compareSinceIso: string, since: string, campaignId: string, identity?: string) =>
      identity
        ? (["dash", "compare-series", bucket, compareSinceIso, since, campaignId, identity] as const)
        : (["dash", "compare-series", bucket, compareSinceIso, since, campaignId] as const),
    recent: (since: string, until: string | undefined, campaignId: string, identity?: string) =>
      identity
        ? (["dash", "recent", since, until, campaignId, identity] as const)
        : (["dash", "recent", since, until, campaignId] as const),
    panel: (dim: string, since: string, until: string | undefined, campaignId: string, identity?: string) =>
      identity
        ? (["dash", "panel", dim, since, until, campaignId, identity] as const)
        : (["dash", "panel", dim, since, until, campaignId] as const),
  },
  integrations: {
    capiStatus: () => ["integrations", "capi"] as const,
  },
  entities: {
    list: (name: EntityName, params: EntityListKeyParams) => ["entities", name, "mantine", params] as const,
    relationList: (name: EntityName, params: RelationListKeyParams) => ["entities", name, "relation", params] as const,
    detail: (name: EntityName, id: string, identity?: string) =>
      identity ? (["entity", name, id, identity] as const) : (["entity", name, id] as const),
  },
  logs: {
    clicks: (params: ClickLogKeyParams) =>
      [
        "clicks",
        params.since,
        params.until,
        params.filters,
        params.pageSize,
        params.cursor,
        params.page,
        params.sort,
        params.revision,
      ] as const,
    conversions: (params: ConversionLogKeyParams) =>
      [
        "conversions",
        params.since,
        params.until,
        params.filters,
        params.pageSize,
        params.cursor,
        params.page,
        params.sort,
        params.contextSnapshotIso,
        params.revision,
      ] as const,
    maintenance: {
      rollupStatus: (revision: string, page: number, cursor: unknown, query: string, level: string) =>
        ["rollup-status", "maintenance", revision, page, cursor, query, level] as const,
      systemAdminLogs: (
        revision: string,
        page: number,
        cursor: unknown,
        query: string,
        level: string,
        category = "",
        action = "",
      ) =>
        category || action
          ? (["system-admin-logs", "maintenance", revision, page, cursor, query, level, category, action] as const)
          : (["system-admin-logs", "maintenance", revision, page, cursor, query, level] as const),
      receivedPostbacks: (revision: string, page: number, cursor: unknown, query: string) =>
        ["maintenance-received", revision, page, cursor, query] as const,
      traffic: (revision: string, page: number, cursor: unknown, query: string) =>
        ["maintenance-traffic", revision, page, cursor, query] as const,
    },
    s2s: (view: string, filters: S2SLogFilter, cursor: number | null | undefined) =>
      ["s2s-logs", view, filters, cursor] as const,
    s2sDefault: () => ["s2s-logs", "queue", { ...EMPTY_S2S_LOG_FILTER }, null] as const,
  },
} as const;
