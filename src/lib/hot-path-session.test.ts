import { describe, expect, it } from "vitest";

import {
  adminReadMode,
  adminReadSession,
  d1BookmarkOf,
  hotPathReadMode,
  hotPathSession,
  parseD1Bookmark,
} from "./hot-path-session";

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

describe("adminReadMode", () => {
  it("只认 primary，其余一律 replica", () => {
    expect(adminReadMode(undefined)).toBe("replica");
    expect(adminReadMode("")).toBe("replica");
    expect(adminReadMode("replica")).toBe("replica");
    expect(adminReadMode("primary")).toBe("primary");
    expect(adminReadMode(" PRIMARY ")).toBe("primary");
  });
});

describe("adminReadSession", () => {
  it("replica 模式用 first-unconstrained；primary 模式用 first-primary", () => {
    const calls: string[] = [];
    const db = { withSession: (constraint: string) => (calls.push(constraint), { inner: true }) };
    adminReadSession(db as never);
    adminReadSession(db as never, "primary");
    expect(calls).toEqual(["first-unconstrained", "first-primary"]);
  });

  it("无 withSession 时原样返回", () => {
    const plain = { prepare: () => undefined };
    expect(adminReadSession(plain as never)).toBe(plain);
  });

  it("传入有效 D1 bookmark 时走 withSession(bookmark) 并安全读取 getBookmark", () => {
    const calls: string[] = [];
    const session = { getBookmark: () => "bm-0001-abc" };
    const db = { withSession: (constraint: string) => (calls.push(constraint), session) };
    const got = adminReadSession(db as never, "replica", " bm-0001-abc ");
    expect(got).toBe(session);
    expect(calls).toEqual(["bm-0001-abc"]);
    expect(d1BookmarkOf(got)).toBe("bm-0001-abc");
    expect(parseD1Bookmark("bad bookmark\n")).toBeUndefined();
  });
});
