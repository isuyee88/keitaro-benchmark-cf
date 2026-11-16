import { describe, expect, it } from "vitest";

import { hotPathReadMode, hotPathSession } from "./hot-path-session";

describe("hotPathReadMode", () => {
  it("默认 replica；显式 primary 才回退主库", () => {
    expect(hotPathReadMode(undefined)).toBe("replica");
    expect(hotPathReadMode("")).toBe("replica");
    expect(hotPathReadMode("replica")).toBe("replica");
    expect(hotPathReadMode("PRIMARY")).toBe("primary");
    expect(hotPathReadMode(" primary ")).toBe("primary");
  });
});

describe("hotPathSession", () => {
  const fakeDb = () => {
    const calls: string[] = [];
    const db = { withSession: (constraint: string) => (calls.push(constraint), { inner: true }) };
    return { db, calls };
  };

  it("replica 模式用 first-unconstrained（允许就近副本）", () => {
    const { db, calls } = fakeDb();
    hotPathSession(db as never, "replica");
    expect(calls).toEqual(["first-unconstrained"]);
  });

  it("primary 模式保留旧的 first-primary 强一致读", () => {
    const { db, calls } = fakeDb();
    hotPathSession(db as never, "primary");
    expect(calls).toEqual(["first-primary"]);
  });

  it("无 withSession 的测试 DB 原样返回", () => {
    const plain = { prepare: () => undefined };
    expect(hotPathSession(plain as never)).toBe(plain);
  });
});
