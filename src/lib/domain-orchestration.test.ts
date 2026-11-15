// domain-orchestration.test.ts —— #147/#303：Cloudflare 附挂状态机 + 部分失败补偿（定向）。
// 用真实 SQLite（createTestD1，含 0053 列）+ 注入 fake CloudflareClient，驱动四条主路径：
//   ① 幂等；② CF 成功 + D1 写失败 → 回滚 CF（cf_rolled_back）；③ D1 attaching 成功 + CF 失败
//   → error（CF 未残留）；④ 归档不可 attach；⑤ detach 幂等 / CF 成功 + D1 写失败 → drift。
import { describe, it, expect, beforeEach, vi } from "vitest";

import { createTestD1 } from "./testing/sqlite-d1";
import { attachDomain, detachDomain, validateCloudflareCandidate, type CloudflareClient } from "./domain-orchestration";

let DB: any;

async function seed(id: string, hostname: string, cf_status = "external") {
  DB.raw.exec(`INSERT INTO domains (id, hostname, cf_status) VALUES ('${id}', '${hostname}', '${cf_status}');`);
}

function makeClient(overrides: Partial<CloudflareClient> = {}) {
  return {
    ensureAttached: vi.fn(async () => ({ ok: true as const, zoneId: "zone-1", domainId: "dom-1" })),
    ensureDetached: vi.fn(async () => ({ ok: true as const })),
    ...overrides,
  };
}

beforeEach(async () => {
  DB = await createTestD1();
});

describe("validateCloudflareCandidate（平台约束本地可判部分）", () => {
  it("rejects wildcard, accepts valid domains (incl apex)", () => {
    expect(validateCloudflareCandidate("*.example.com")).toMatch(/wildcard/);
    expect(validateCloudflareCandidate("")).toMatch(/required/);
    expect(validateCloudflareCandidate("localhost")).toMatch(/at least one dot/);
    expect(validateCloudflareCandidate("track.example.com")).toBeNull();
    expect(validateCloudflareCandidate("example.com")).toBeNull(); // apex 可附挂 Custom Domain
  });
});

describe("attachDomain：状态机与幂等", () => {
  it("external → attached（CF 成功，D1 落库），并写入 zone", async () => {
    await seed("1", "track.example.com", "external");
    const client = makeClient();
    const out = await attachDomain(DB, client, "1");
    expect(out.ok).toBe(true);
    expect(out.status).toBe("attached");
    expect(out.httpStatus).toBe(200);
    expect(client.ensureAttached).toHaveBeenCalledOnce();
    const row = await DB.prepare("SELECT cf_status, cf_zone_id, cf_domain_id FROM domains WHERE id='1'").first();
    expect(row.cf_status).toBe("attached");
    expect(row.cf_zone_id).toBe("zone-1");
  });

  it("attached → 再 attach 幂等返回，不再打 CF", async () => {
    await seed("1", "track.example.com", "attached");
    const client = makeClient();
    const out = await attachDomain(DB, client, "1");
    expect(out.ok).toBe(true);
    expect(out.status).toBe("attached");
    expect(client.ensureAttached).not.toHaveBeenCalled();
  });

  it("归档域不可 attach → 409（须先 restore 再 reattach）", async () => {
    await seed("1", "track.example.com", "external");
    DB.raw.exec("UPDATE domains SET archived_at='2026-01-01T00:00:00Z' WHERE id='1'");
    const client = makeClient();
    const out = await attachDomain(DB, client, "1");
    expect(out.ok).toBe(false);
    expect(out.httpStatus).toBe(409);
    expect(client.ensureAttached).not.toHaveBeenCalled();
  });

  it("不存在 → 404", async () => {
    const out = await attachDomain(DB, makeClient(), "nope");
    expect(out.ok).toBe(false);
    expect(out.httpStatus).toBe(404);
  });
});

describe("attachDomain：部分失败补偿（定向）", () => {
  it("CF 成功 + D1 提交失败 → 回滚 CF（cf_rolled_back）+ error", async () => {
    await seed("1", "track.example.com", "external");
    const client = makeClient();
    // 第 1 次 UPDATE（attaching）成功，第 2 次（attached 提交）失败——模拟 D1 写失败。
    let updates = 0;
    const orig = DB.prepare.bind(DB);
    DB.prepare = (sql: string) => {
      const stmt = orig(sql);
      if (/\bUPDATE domains\b/i.test(sql)) {
        updates += 1;
        if (updates === 2)
          return {
            bind: () => ({
              run: () => {
                throw new Error("d1 committed failed");
              },
            }),
          };
      }
      return stmt;
    };
    const out = await attachDomain(DB, client, "1");
    expect(out.ok).toBe(false);
    expect(out.httpStatus).toBe(502);
    expect(out.compensation).toBe("cf_rolled_back");
    // 补偿：CF 侧 ensureDetached 被调用，避免孤立自定义域名。
    expect(client.ensureDetached).toHaveBeenCalledOnce();
    expect(client.ensureDetached).toHaveBeenCalledWith("track.example.com");
    const row = await DB.prepare("SELECT cf_status, cf_err_note FROM domains WHERE id='1'").first();
    expect(row.cf_status).toBe("error");
    expect(row.cf_err_note).toMatch(/cf_attached_d1_failed/);
  });

  it("D1 attaching 成功 + CF 失败 → status=error + 明确文案，且不再调用 CF 回滚（无残留）", async () => {
    await seed("1", "track.example.com", "external");
    const client = makeClient({
      ensureAttached: vi.fn(async () => ({ ok: false as const, error: "zone CNAME conflict" })),
    });
    const out = await attachDomain(DB, client, "1");
    expect(out.ok).toBe(false);
    expect(out.httpStatus).toBe(502);
    expect(out.error).toBe("zone CNAME conflict");
    expect(client.ensureDetached).not.toHaveBeenCalled(); // CF 从未创建，无需回滚
    const row = await DB.prepare("SELECT cf_status, cf_err_note FROM domains WHERE id='1'").first();
    expect(row.cf_status).toBe("error");
    expect(row.cf_err_note).toBe("zone CNAME conflict");
  });
});

describe("detachDomain：状态机与部分失败补偿", () => {
  it("attached → detached", async () => {
    await seed("1", "track.example.com", "attached");
    const client = makeClient();
    const out = await detachDomain(DB, client, "1");
    expect(out.ok).toBe(true);
    expect(out.status).toBe("detached");
    expect(client.ensureDetached).toHaveBeenCalledOnce();
    const row = await DB.prepare("SELECT cf_status FROM domains WHERE id='1'").first();
    expect(row.cf_status).toBe("detached");
  });

  it("external/detached → 再 detach 幂等返回，不打 CF", async () => {
    await seed("1", "track.example.com", "external");
    const client = makeClient();
    const out = await detachDomain(DB, client, "1");
    expect(out.ok).toBe(true);
    expect(client.ensureDetached).not.toHaveBeenCalled();
  });

  it("CF 成功 + D1 写失败（含重试） → 置 error + drift 标记", async () => {
    await seed("1", "track.example.com", "attached");
    const client = makeClient();
    let updates = 0;
    const orig = DB.prepare.bind(DB);
    // 第 1 次（detaching）成功；第 2、3 次（detached 提交 + 重试）失败；第 4 次（error 标记）成功。
    DB.prepare = (sql: string) => {
      const stmt = orig(sql);
      if (/\bUPDATE domains\b/i.test(sql)) {
        updates += 1;
        if (updates === 2 || updates === 3)
          return {
            bind: () => ({
              run: () => {
                throw new Error("d1 detached failed");
              },
            }),
          };
      }
      return stmt;
    };
    const out = await detachDomain(DB, client, "1");
    expect(out.ok).toBe(false);
    expect(out.httpStatus).toBe(502);
    expect(out.compensation).toBe("drift");
    expect(client.ensureDetached).toHaveBeenCalledOnce();
    const row = await DB.prepare("SELECT cf_status, cf_err_note FROM domains WHERE id='1'").first();
    expect(row.cf_status).toBe("error");
    expect(row.cf_err_note).toMatch(/cf_detached_d1_failed/);
  });
});
