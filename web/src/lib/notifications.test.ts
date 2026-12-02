// notifications.test.ts —— #541 通知中心纯函数：未读计数、已读标记、来源路由映射。
// node 环境无 localStorage/fetch，storage 以注入的内存实现代替；fetchNotifications 的
// 401-不跳转语义由 e2e（notifications.spec.ts）覆盖。
import { describe, it, expect } from "vitest";

import {
  NOTIFICATION_ROUTES,
  NOTIFICATIONS_SEEN_KEY,
  readSeenAt,
  unreadCount,
  writeSeenAt,
  type AdminNotification,
  type NotificationStorage,
} from "./notifications";

function makeStorage(initial: Record<string, string> = {}): NotificationStorage {
  const data = { ...initial };
  return {
    getItem: (key) => data[key] ?? null,
    setItem: (key, value) => {
      data[key] = value;
    },
  };
}

const item = (overrides: Partial<AdminNotification> = {}): AdminNotification => ({
  id: "rollup:2026-11-28T00:00:00.000Z",
  kind: "rollup",
  severity: "error",
  at: "2026-11-28T00:05:00.000Z",
  detail: "AE query failed",
  entity: null,
  ...overrides,
});

describe("unreadCount", () => {
  it("无标记视为全部未读（首次访问）", () => {
    const items = [item({ at: "2026-11-28T00:05:00.000Z" }), item({ at: "2026-11-28T00:10:00.000Z" })];
    expect(unreadCount(items, null)).toBe(2);
  });

  it("标记之后的新条目计为未读，旧条目不计", () => {
    const items = [
      item({ at: "2026-11-28T00:05:00.000Z" }),
      item({ at: "2026-11-28T00:10:00.000Z" }),
      item({ at: "2026-11-28T00:15:00.000Z" }),
    ];
    expect(unreadCount(items, "2026-11-28T00:10:00.000Z")).toBe(1);
  });

  it("标记覆盖全部条目或晚于全部条目时为 0", () => {
    const items = [item({ at: "2026-11-28T00:05:00.000Z" })];
    expect(unreadCount(items, "2026-11-28T00:05:00.000Z")).toBe(0); // 等于标记不算未读
    expect(unreadCount(items, "2026-11-28T12:00:00.000Z")).toBe(0);
  });

  it("无效标记与空列表安全返回", () => {
    expect(unreadCount([], "2026-11-28T00:00:00.000Z")).toBe(0);
    expect(unreadCount([item()], "not-a-date")).toBe(1); // 无效标记退化为全部未读
    expect(unreadCount([item({ at: "broken" })], null)).toBe(0); // at 不可解析不计数
  });
});

describe("已读标记 (readSeenAt / writeSeenAt)", () => {
  it("写入合法 ISO 后可读回原字节", () => {
    const storage = makeStorage();
    writeSeenAt("2026-11-28T00:20:00.000Z", storage);
    expect(readSeenAt(storage)).toBe("2026-11-28T00:20:00.000Z");
    expect(storage.getItem(NOTIFICATIONS_SEEN_KEY)).toBe("2026-11-28T00:20:00.000Z");
  });

  it("缺失或损坏的标记读为 null（首次访问语义）", () => {
    expect(readSeenAt(makeStorage())).toBeNull();
    expect(readSeenAt(makeStorage({ [NOTIFICATIONS_SEEN_KEY]: "garbage" }))).toBeNull();
    expect(readSeenAt(null)).toBeNull();
  });

  it("storage 写入异常时静默（不抛错）", () => {
    const storage: NotificationStorage = {
      getItem: () => null,
      setItem: () => {
        throw new Error("quota exceeded");
      },
    };
    expect(() => writeSeenAt("2026-11-28T00:20:00.000Z", storage)).not.toThrow();
  });
});

describe("来源路由映射", () => {
  it("三类信号各自映射到可跳转来源页", () => {
    expect(NOTIFICATION_ROUTES.rollup).toBe("/maintenance/logs");
    expect(NOTIFICATION_ROUTES.postback).toBe("/maintenance/logs");
    expect(NOTIFICATION_ROUTES.domain).toBe("/domains");
  });
});
