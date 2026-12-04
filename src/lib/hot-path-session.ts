// hot-path-session.ts —— 点击热路径的 D1 读会话选择。
//
// 背景（2026-11-16 实测）：D1 单区 running_in_region=WNAM（美西），强制 `first-primary` 的每次读
// 都跨区 ≈170ms；点击路径有多次这样的读 → p50 ≈945ms。
// 已启用 D1 读复制（read_replication=auto）。点击热路径的**读**允许就近副本，代价是副本复制延迟
// （通常亚秒级）内可能读到稍旧的 routing 配置；写仍走主库，管理端列表读同样可选副本（见 adminReadSession）。
// 可用 `CLICK_READ_MODE=primary` / `ADMIN_READ_MODE=primary` 一键回退到强一致行为。
export type HotPathReadMode = "replica" | "primary";

export function hotPathReadMode(value: unknown): HotPathReadMode {
  return String(value ?? "")
    .trim()
    .toLowerCase() === "primary"
    ? "primary"
    : "replica";
}

/** 返回点击热路径使用的 DB 会话；无 withSession（测试/本地）时原样返回。 */
export function hotPathSession<T extends { withSession?: (constraint: string) => unknown }>(
  database: T,
  mode: HotPathReadMode = "replica",
): T {
  if (typeof database.withSession !== "function") return database;
  // first-unconstrained：允许 D1 就近副本（副本不可用时自动回主库）。
  // first-primary：强制主库（旧行为，跨区 ~170ms/读）。
  return database.withSession(mode === "primary" ? "first-primary" : "first-unconstrained") as T;
}

/** 管理端只读列表的读模式：默认 replica，仅显式 ADMIN_READ_MODE=primary 时回主库。 */
export function adminReadMode(value: unknown): HotPathReadMode {
  return String(value ?? "")
    .trim()
    .toLowerCase() === "primary"
    ? "primary"
    : "replica";
}

/** 管理端列表读会话；传入有效 D1 bookmark 时走 `withSession(bookmark)` 以保证在任意就近副本读到自己写入。 */
export function adminReadSession<T extends { withSession?: (constraint: string) => unknown }>(
  database: T,
  mode: HotPathReadMode = "replica",
  bookmark?: string,
): T {
  if (typeof database.withSession !== "function") return database;
  const cleanBookmark = parseD1Bookmark(bookmark);
  if (cleanBookmark) return database.withSession(cleanBookmark) as T;
  return hotPathSession(database, mode);
}

const BOOKMARK_PATTERN = /^[\x21-\x7e]{1,256}$/;

/** 校验并裁剪客户端传来的 `x-d1-bookmark` 头；非法或空白一律忽略并回退无状态会话。 */
export function parseD1Bookmark(raw: string | null | undefined): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  return BOOKMARK_PATTERN.test(trimmed) ? trimmed : undefined;
}

/** 安全读取 D1DatabaseSession 当前最新因果书签（测试桩或未执行查询时返回 undefined）。 */
export function d1BookmarkOf(session: unknown): string | undefined {
  if (!session || typeof session !== "object") return undefined;
  const getter = (session as { getBookmark?: () => unknown }).getBookmark;
  if (typeof getter !== "function") return undefined;
  try {
    return parseD1Bookmark(getter.call(session) as string | null | undefined);
  } catch {
    return undefined;
  }
}
