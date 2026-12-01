// session-expiry.test.ts —— #680 会话到期撮存取 + 续期逻辑（纯函数，node 环境可测）。
import { afterEach, describe, expect, it } from "vitest";

import { sessionExpirySeconds, recordSessionExpiry, clearSessionExpiry } from "./session-expiry";

const KEY = "admin.token.exp";

// node 环境无 localStorage；用最小 polyfill（本仓单测隔离内存态，不触浏览器）。
function installStorage(store: Record<string, string>) {
  const storage = {
    getItem: (k: string) => (k in store ? store[k] : null),
    setItem: (k: string, v: string) => {
      store[k] = String(v);
    },
    removeItem: (k: string) => {
      delete store[k];
    },
  };
  (globalThis as Record<string, unknown>).localStorage = storage;
}

afterEach(() => {
  delete (globalThis as Record<string, unknown>).localStorage;
});

describe("#680 session-expiry / silent renewal", () => {
  it("recordSessionExpiry 写到期撮（秒）；sessionExpirySeconds 读回", () => {
    const store: Record<string, string> = {};
    installStorage(store);
    recordSessionExpiry(3600);
    expect(Number(store[KEY])).toBeGreaterThan(Date.now() / 1000);
    expect(sessionExpirySeconds()).toBeGreaterThan(Date.now() / 1000);
  });

  it("clearSessionExpiry 移除到期撮", () => {
    const store: Record<string, string> = { [KEY]: "9999999999" };
    installStorage(store);
    clearSessionExpiry();
    expect(store[KEY]).toBeUndefined();
    expect(sessionExpirySeconds()).toBeUndefined();
  });

  it("无到期记录 → undefined（不触发续期）", () => {
    installStorage({});
    expect(sessionExpirySeconds()).toBeUndefined();
  });
});
