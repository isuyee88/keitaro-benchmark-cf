// 写后新鲜窗口 + D1 Session Bookmark 因果传递（#665 P2）：
// 优先通过 x-d1-bookmark 沿 D1 副本就近读到自己写入；同时保留短窗口 fresh=1 兜底。
export const FRESH_READ_WINDOW_MS = 15_000;

let freshUntil = 0;
let d1Bookmark: string | null = null;

export function markAdminWrite(): void {
  freshUntil = Date.now() + FRESH_READ_WINDOW_MS;
}

export function isFreshReadWindow(): boolean {
  return Date.now() < freshUntil;
}

export function setD1Bookmark(bookmark: string | null | undefined): void {
  const trimmed = typeof bookmark === "string" ? bookmark.trim() : "";
  if (trimmed && /^[\x21-\x7e]{1,256}$/.test(trimmed)) d1Bookmark = trimmed;
}

export function getD1Bookmark(): string | null {
  return d1Bookmark;
}

/** 仅测试用：清空窗口与 D1 bookmark。 */
export function resetFreshReadForTest(): void {
  freshUntil = 0;
  d1Bookmark = null;
}
