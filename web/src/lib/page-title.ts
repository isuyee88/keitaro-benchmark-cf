// page-title.ts —— 浏览器标签页标题随路由变化（对标 Keitaro：标题即当前页面名）。
export const APP_NAME = "Traffic Console";

export interface TitleRoute {
  label: string;
  to: string;
}

/** 最长前缀匹配：/campaigns/41 → Campaigns；根路径只精确匹配。 */
export function pageTitleFor(pathname: string, routes: readonly TitleRoute[], appName = APP_NAME): string {
  let best: TitleRoute | null = null;
  for (const route of routes) {
    const matches = route.to === "/" ? pathname === "/" : pathname === route.to || pathname.startsWith(route.to + "/");
    if (matches && (!best || route.to.length > best.to.length)) best = route;
  }
  return best ? `${best.label} · ${appName}` : appName;
}
