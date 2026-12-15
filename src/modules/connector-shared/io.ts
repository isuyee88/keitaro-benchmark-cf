/**
 * connector-shared/io.ts —— B08：流量源（sources）与联盟网络（networks）连接器共用的
 * 请求体/同步元数据边界原语。两域各自的类型与策略（金额清洗、同步策略返回语义）保留在各自 routes；
 * 这里只收编「同一份实现被复制」的部分。
 */

/** 请求体解析为普通对象：非对象 / 数组 / JSON 异常统一退化为 {}。 */
export async function readJsonBody(c: { req: { json: () => Promise<unknown> } }): Promise<Record<string, unknown>> {
  try {
    const body = await c.req.json();
    return body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** 保存配置时保留上次同步元数据（网络与流量源两侧原样复制的逻辑；字段类型随入参保留）。 */
export function preserveLastSyncFields<
  T extends { lastSyncedAt?: unknown; lastSyncStatus?: unknown; lastSyncSummary?: unknown } | null | undefined,
>(prev: T): Partial<Pick<NonNullable<T>, "lastSyncedAt" | "lastSyncStatus" | "lastSyncSummary">> {
  const source = prev ?? ({} as NonNullable<T>);
  return {
    ...(source.lastSyncedAt ? { lastSyncedAt: source.lastSyncedAt } : {}),
    ...(source.lastSyncStatus ? { lastSyncStatus: source.lastSyncStatus } : {}),
    ...(source.lastSyncSummary ? { lastSyncSummary: source.lastSyncSummary } : {}),
  };
}
