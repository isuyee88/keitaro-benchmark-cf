// 写后新鲜窗口：管理端写成功后的短窗口内，列表读带 fresh=1 走 D1 主库，避免副本延迟看不到自己的写入。
export const FRESH_READ_WINDOW_MS = 15_000;

let freshUntil = 0;

export function markAdminWrite(): void {
  freshUntil = Date.now() + FRESH_READ_WINDOW_MS;
}

export function isFreshReadWindow(): boolean {
  return Date.now() < freshUntil;
}

/** 仅测试用：清空窗口。 */
export function resetFreshReadForTest(): void {
  freshUntil = 0;
}
