// pagination.ts —— #539 对象列表分页的共享页数学（Legacy 与 Mantine 共同消费者）。
// 约定：URL 与内部状态保持 0-based（page=0 首屏且在 URL 中省略）；用户可见控件为 1-based。
// 服务器契约（src/routes/admin.ts）：offset 校验 0..100_000，越界 400 —— 控件与 URL 都不得生成预算外偏移。
export const MAX_LIST_OFFSET = 100_000;

function saneSize(pageSize: number): number {
  return Number.isFinite(pageSize) && pageSize >= 1 ? Math.floor(pageSize) : 25;
}

/** 给定页大小，最大的 0-based 页码使 offset = page * size 仍落在服务器预算内。 */
export function maxOffsetPage(pageSize: number): number {
  return Math.max(0, Math.floor(MAX_LIST_OFFSET / saneSize(pageSize)));
}

/** 1-based 总页数；受服务器 offset 预算截断（超大 total 也不会渲染出不可到达的页码）。 */
export function totalPages(total: number, pageSize: number): number {
  const size = saneSize(pageSize);
  const raw = Math.max(0, Math.ceil((Number.isFinite(total) && total >= 0 ? total : 0) / size));
  return Math.min(raw, maxOffsetPage(size) + 1);
}

/** 把请求的 0-based 页码 clamp 到既真实（total 内）又可到达（预算内）的范围。 */
export function clampPage(page: number, total: number, pageSize: number): number {
  const requested = Number.isFinite(page) ? Math.floor(page) : 0;
  const size = saneSize(pageSize);
  const boundedTotal = Number.isFinite(total) && total >= 0 ? total : 0;
  const lastReachable = Math.min(Math.max(0, Math.ceil(boundedTotal / size) - 1), maxOffsetPage(size));
  return Math.min(Math.max(0, requested), lastReachable);
}

/** 把 URL 里的 0-based 页码 clamp 到预算内（此时 total 未知，只能按页大小预算）。 */
export function clampUrlPage(page: number, pageSize: number): number {
  const requested = Number.isFinite(page) ? Math.floor(page) : 0;
  return Math.min(Math.max(0, requested), maxOffsetPage(pageSize));
}

export type PageItem = number | "ellipsis-left" | "ellipsis-right";

/**
 * 页码窗口（1-based）：≤7 页全列出；否则首/末页 + 当前页周围 5 个数字 + 省略号。
 * 省略号以 "ellipsis-left"/"ellipsis-right" 标记，由渲染方决定展示与 aria 语义。
 */
export function pageItems(current: number, total: number): PageItem[] {
  const pages = Number.isFinite(total) && total >= 0 ? Math.floor(total) : 0;
  if (pages <= 0) return [];
  if (pages <= 7) return Array.from({ length: pages }, (_, i) => i + 1);
  const c = Math.min(Math.max(1, Math.floor(current)), pages);
  let lo = Math.max(2, c - 2);
  let hi = Math.min(pages - 1, c + 2);
  if (hi - lo < 4) {
    if (hi === pages - 1) lo = Math.max(2, hi - 4);
    else hi = Math.min(pages - 1, lo + 4);
  }
  const middle: PageItem[] = [];
  for (let p = lo; p <= hi; p += 1) middle.push(p);
  return [
    1,
    ...(lo > 2 ? (["ellipsis-left"] as PageItem[]) : []),
    ...middle,
    ...(hi < pages - 1 ? (["ellipsis-right"] as PageItem[]) : []),
    pages,
  ];
}

/** 解析跳页输入（1-based）；非法/空/小于 1 返回 null（不跳转），合法值 clamp 到已知页数。 */
export function parseJumpPage(raw: string, knownPages: number): number | null {
  const pages = Number.isFinite(knownPages) && knownPages >= 0 ? Math.floor(knownPages) : 0;
  if (pages < 1) return null;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const n = Number(trimmed);
  if (!Number.isSafeInteger(n) || n < 1) return null;
  return Math.min(n, pages);
}
