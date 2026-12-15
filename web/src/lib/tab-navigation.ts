// tab-navigation.ts —— #1547：自定义 Tab 列表的键盘索引（WAI-ARIA tabs 模式）。

/** 处理方向键 / Home / End；非导航键或非法列表返回 null。 */
export function nextTabIndex(key: string, current: number, total: number): number | null {
  if (!Number.isInteger(total) || total <= 0) return null;
  if (!Number.isInteger(current) || current < 0 || current >= total) return null;
  switch (key) {
    case "ArrowRight":
      return (current + 1) % total;
    case "ArrowLeft":
      return (current - 1 + total) % total;
    case "Home":
      return 0;
    case "End":
      return total - 1;
    default:
      return null;
  }
}
