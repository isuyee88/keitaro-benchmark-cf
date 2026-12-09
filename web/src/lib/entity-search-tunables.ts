/**
 * #1148 客户端远程实体搜索的调优参数（归一化 + 可配置）。
 *
 * 规范：
 *  1) 接口规划模块化 —— 所有"经常需要调优"的量集中在单一模块，不散布在组件里。
 *  2) 变量管理 —— 优先从构建期环境变量（VITE_*，经 import.meta.env）读取，
 *     未配置时回退到这里的行业默认值，方便部署期调优（Web 侧的 env 等价物）。
 */
function positiveNumber(name: string, fallback: number): number {
  const raw = (import.meta.env[name] as string | undefined) ?? "";
  const parsed = raw === "" ? Number.NaN : Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export const entitySearchTunables = {
  /** 输入防抖时长（ms）。 */
  debounceMs: positiveNumber("VITE_REMOTE_ENTITY_SEARCH_DEBOUNCE_MS", 250),
  /** 远程搜索单页返回条数（服务端 q= 搜索）。 */
  pageSize: positiveNumber("VITE_REMOTE_ENTITY_SEARCH_PAGE_SIZE", 25),
  /** 结果列表缓存时长（ms）。 */
  staleTimeMs: positiveNumber("VITE_REMOTE_ENTITY_SEARCH_STALE_MS", 30_000),
  /** 已选实体的 label 拉取缓存时长（ms）。 */
  selectedStaleTimeMs: positiveNumber("VITE_REMOTE_ENTITY_SEARCH_SELECTED_STALE_MS", 60_000),
} as const;
