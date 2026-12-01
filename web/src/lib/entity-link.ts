// entity-link.ts —— 实体内联引用导航的单一真源（#677）。
//
// 目标：凡是表格/日志/报表里展示「另一个实体的 ID/名称」的地方，都用真实可导航的链接，
// 点一下直达该实体的编辑/详情页（`${ENTITY_CONFIGS[entity].path}/:id` 与 router.tsx 的
// `${name}/:id` 路由同源）。空 id / 未知实体返回 null，渲染端据此降级为纯文本，绝不产生死链。
import { ENTITY_CONFIGS, type EntityName } from "./entities";

/** 实体编辑/详情页 href；空、纯空白或非有限值一律 null。 */
export function entityHref(entity: EntityName, id: string | number | null | undefined): string | null {
  if (id == null) return null;
  const value = String(id).trim();
  if (!value || value === "0" || value === "undefined" || value === "null") return null;
  return `${ENTITY_CONFIGS[entity].path}/${encodeURIComponent(value)}`;
}

/** 新建实体页 href（`${path}/new`）。 */
export function entityCreateHref(entity: EntityName): string {
  return `${ENTITY_CONFIGS[entity].path}/new`;
}

/**
 * 日志（Clicks / Conversions）里携带「实体 ID」的列 → 目标实体。
 * 标签仍取该列现有 value()（已做名称回退），这里只补可导航的 href。
 */
export const LOG_ENTITY_COLUMNS: Readonly<Record<string, EntityName>> = Object.freeze({
  campaignId: "campaigns",
  flowId: "flows",
  landingId: "landings",
  offerId: "offers",
  sourceId: "sources",
});

export function logEntityForColumn(key: string): EntityName | undefined {
  return LOG_ENTITY_COLUMNS[key];
}

/** 报表实体维度 → 目标实体（与 report.ts 的 ENTITY_DIMENSION_KEYS 同集合）。 */
export const DIMENSION_ENTITY: Readonly<Record<string, EntityName>> = Object.freeze({
  campaignId: "campaigns",
  offerId: "offers",
  flowId: "flows",
  landingId: "landings",
  sourceId: "sources",
});

export function dimensionEntity(dim: string): EntityName | undefined {
  return DIMENSION_ENTITY[dim];
}

/** 计数类单元格的目标列表 + 筛选参数（同列表读取该 query 参数）。 */
export function filteredListHref(path: string, param: string, id: string | number | null | undefined): string | null {
  const value = id == null ? "" : String(id).trim();
  if (!value) return null;
  return `${path}?${param}=${encodeURIComponent(value)}`;
}
