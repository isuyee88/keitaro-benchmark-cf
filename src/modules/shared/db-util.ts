// modules/shared/db-util.ts —— Admin 路由侧共用的极薄数据访问/错误识别工具。
// #719：后端四层依赖规划的共享工具层落点；只放无 Hono 依赖、跨域复用的函数。
// 由 src/routes/admin.ts 与 src/modules/<domain>/routes.ts 共用。
export function isUniqueError(e: unknown): boolean {
  return /UNIQUE constraint failed/i.test(e instanceof Error ? e.message : String(e));
}
