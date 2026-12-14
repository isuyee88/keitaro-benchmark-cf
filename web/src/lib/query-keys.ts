import type { FilterRule } from "../../../shared/table-filters";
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

/**
 * 前端 TanStack Query 键的唯一工厂。
 * 页面 useQuery、预取与写后失效只从这里取键；不得在调用点再手写字面量。
 */
export const queryKeys = {
  dashboard: {
    bootstrap: dashboardBootstrapQueryKey,
    campaigns: () => ["dash", "campaigns"] as const,
  },
  entities: {
    list: (name: EntityName, params: EntityListKeyParams) => ["entities", name, "mantine", params] as const,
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
      systemAdminLogs: (revision: string, page: number, cursor: unknown, query: string, level: string) =>
        ["system-admin-logs", "maintenance", revision, page, cursor, query, level] as const,
      receivedPostbacks: (revision: string, page: number, cursor: unknown, query: string) =>
        ["maintenance-received", revision, page, cursor, query] as const,
      traffic: (revision: string, page: number, cursor: unknown, query: string) =>
        ["maintenance-traffic", revision, page, cursor, query] as const,
    },
  },
} as const;
