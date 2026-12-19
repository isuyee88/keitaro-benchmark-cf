// app-nav-active.ts —— 侧栏导航激活判定（#1185 / #1644）。
// 单测覆盖纯函数；AppShell 只负责渲染（不把路由匹配散落在 JSX 里）。

export type NavChildLike = { to?: string } | { action: string } | { disabled: true };

export interface NavGroupLike {
  icon: string;
  children: readonly NavChildLike[];
}

/**
 * 段边界匹配：`/reports/clicks` 激活 `/reports/clicks` 及其子路径，但不激活 `/reports/clicks-archive`。
 * 旧实现 `pathname.startsWith(to)` 会把邻近前缀路径误判为同一分组。
 */
export function isSegmentActive(pathname: string, to: string): boolean {
  return pathname === to || pathname.startsWith(`${to}/`);
}

/** `/reports/trends` 是顶层 Trends 的旧深链（router.tsx 的 alias）。 */
export const LEGACY_TRENDS_PATH = "/reports/trends";

/**
 * 顶层链接激活判定。
 * 决策（#1185）：`/reports/trends` 与 `/trends` 渲染同一 Trends 页面，因此激活顶层 Trends 入口；
 * Reports 分组只对自己的子路由（/reports/create、/reports/clicks、/reports/conversions、
 * /reports/exported）激活，避免 `/reports/trends` 同时高亮两个入口。
 */
export function isLinkActive(node: { to: string }, pathname: string): boolean {
  if (node.to === "/") return pathname === "/";
  if (node.to === "/trends" && isSegmentActive(pathname, LEGACY_TRENDS_PATH)) return true;
  return isSegmentActive(pathname, node.to);
}

/** 分组激活：仅当某个子路由按段边界命中；不会因为兄弟前缀（如 `/settings/maintenance`）误激活。 */
export function isGroupActive(group: NavGroupLike, pathname: string): boolean {
  return group.children.some(
    (child) => "to" in child && typeof child.to === "string" && isSegmentActive(pathname, child.to),
  );
}

/** 分组按钮 `aria-controls` 与子 `<ul id>` 的稳定 id。 */
export function groupListId(icon: string): string {
  return `app-nav-group-${icon}`;
}
