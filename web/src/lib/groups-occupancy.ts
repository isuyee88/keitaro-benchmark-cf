// groups-occupancy.ts —— #552：Group 占用（occupancy）的展示与批量下拉标注辅助。
// 占用来自 groups 列表随行下发的 `occupancy: { total, byEntity }`；本文件把
// “被哪些对象类型引用 / 总占用 / per-type 文案 / 下拉标注”收敛成纯函数，便于单元测试，
// 并与 Count 列 / 删除确认 / 批量分配下拉共用同一口径。
export interface GroupOccupancy {
  total?: number;
  byEntity?: Record<string, number>;
}

/** 与后端 GROUP_REF_TABLES 一致的展示顺序（campaigns → … → networks）。 */
export const GROUP_ENTITY_ORDER = ["campaigns", "offers", "landings", "domains", "sources", "networks"] as const;

/** 该组当前被哪些对象类型引用（按固定顺序），含防御性未知键。 */
export function occupiedEntities(occupancy?: GroupOccupancy | null): Array<{ entity: string; count: number }> {
  const byEntity = occupancy?.byEntity ?? {};
  const order: string[] = GROUP_ENTITY_ORDER.filter((entity) => (byEntity[entity] ?? 0) > 0);
  for (const key of Object.keys(byEntity)) {
    if (!order.includes(key) && (byEntity[key] ?? 0) > 0) order.push(key);
  }
  return order.map((entity) => ({ entity, count: Number(byEntity[entity] ?? 0) }));
}

export function occupancyTotal(occupancy?: GroupOccupancy | null): number {
  const total = Number(occupancy?.total ?? 0);
  return Number.isFinite(total) ? total : 0;
}

/** per-type 文案，如 `2 Campaigns, 1 Offer`；无占用返回空串。label 用于本地化实体名。 */
export function groupOccupancyDetail(
  occupancy?: GroupOccupancy | null,
  label: (entity: string) => string = (entity) => entity,
): string {
  return occupiedEntities(occupancy)
    .map(({ entity, count }) => `${count} ${label(entity)}`)
    .join(", ");
}

/** 批量分配下拉的标注：被占用时显示该组已作用的对象类型，未占用仅显示名称。 */
export function groupOptionLabel(
  name: string,
  occupancy?: GroupOccupancy | null,
  label: (entity: string) => string = (entity) => entity,
): string {
  const detail = groupOccupancyDetail(occupancy, label);
  return detail ? `${name} (${detail})` : name;
}
