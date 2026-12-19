import { describe, expect, it } from "vitest";

import { normalizePermissions, permissionMapEqual, togglePermission } from "./user-permissions";
import type { PermissionMap } from "./users";

describe("user-permissions（写隐含读）", () => {
  it("normalize 为历史 write-only 数据补 read", () => {
    const input: PermissionMap = { offers: ["write"], reports: ["read"], campaigns: ["read", "write"] };
    expect(normalizePermissions(input)).toEqual({
      offers: ["read", "write"],
      reports: ["read"],
      campaigns: ["read", "write"],
    });
  });

  it("normalize 丢弃空对象并保持顺序", () => {
    expect(normalizePermissions({ offers: [], networks: ["write"], settings: [] })).toEqual({
      networks: ["read", "write"],
    });
  });

  it("勾选 write 自动补 read；取消 read 自动移除 write", () => {
    let map: PermissionMap = {};
    map = togglePermission(map, "offers", "write");
    expect(map.offers).toEqual(["read", "write"]);
    map = togglePermission(map, "offers", "read");
    expect(map.offers).toBeUndefined(); // read 移除 → write 一并移除 → 该对象无权限
    map = togglePermission(map, "offers", "read");
    expect(map.offers).toEqual(["read"]);
    map = togglePermission(map, "offers", "write");
    expect(map.offers).toEqual(["read", "write"]);
    map = togglePermission(map, "offers", "write");
    expect(map.offers).toEqual(["read"]);
  });

  it("不修改其他对象，并支持等价比较忽略顺序", () => {
    const map: PermissionMap = { offers: ["read"], reports: ["read", "write"] };
    const next = togglePermission(map, "reports", "write");
    expect(next).toEqual({ offers: ["read"], reports: ["read"] });
    expect(map).toEqual({ offers: ["read"], reports: ["read", "write"] });
    expect(permissionMapEqual({ offers: ["read", "write"] }, { offers: ["write", "read"] })).toBe(true);
    expect(permissionMapEqual({ offers: ["read"] }, { offers: ["read", "write"] })).toBe(false);
    expect(permissionMapEqual({}, {})).toBe(true);
  });
});
