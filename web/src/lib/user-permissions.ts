// user-permissions.ts —— Users 编辑器的权限矩阵语义。
// 联动规则与 use-me 的 canRead/canWrite 及服务端语义一致：写权限隐含读权限，
// 因此不允许出现「write 无 read」的组合，避免 UI 组合与实际放行不一致。
import type { AuthObject, PermissionMap } from "./users";

const ACTION_ORDER = ["read", "write"] as const;

/** 规范化权限表：write 必须同时包含 read（服务端历史数据可能只有 write）。 */
export function normalizePermissions(map: PermissionMap | undefined): PermissionMap {
  const next: PermissionMap = {};
  for (const object of Object.keys(map ?? {}) as AuthObject[]) {
    const current = new Set(map?.[object] ?? []);
    if (current.has("write")) current.add("read");
    if (current.size === 0) continue;
    next[object] = ACTION_ORDER.filter((action) => current.has(action));
  }
  return next;
}

/** 勾选/取消权限并保持「write ⇒ read」：加 write 自动加 read；移 read 自动移 write。 */
export function togglePermission(map: PermissionMap, object: AuthObject, action: "read" | "write"): PermissionMap {
  const current = new Set(map[object] ?? []);
  if (current.has(action)) {
    current.delete(action);
    if (action === "read") current.delete("write");
  } else {
    current.add(action);
    if (action === "write") current.add("read");
  }
  const next: PermissionMap = { ...map };
  if (current.size === 0) delete next[object];
  else next[object] = ACTION_ORDER.filter((item) => current.has(item));
  return next;
}

/** 权限表等价（用于编辑器 dirty 判定，不依赖数组顺序）。 */
export function permissionMapEqual(a: PermissionMap, b: PermissionMap): boolean {
  const objects = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const object of objects) {
    const left = a[object as AuthObject] ?? [];
    const right = b[object as AuthObject] ?? [];
    if (left.length !== right.length) return false;
    const rightSet = new Set(right);
    if (!left.every((action) => rightSet.has(action))) return false;
  }
  return true;
}
