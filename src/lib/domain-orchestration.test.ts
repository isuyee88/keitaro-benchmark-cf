// domain-orchestration.test.ts —— #147/#303：Cloudflare 附挂状态机 + 部分失败补偿（定向）。
// 用真实 SQLite（createTestD1，含 0053 列）+ 注入 fake CloudflareClient，驱动四条主路径：
//   ① 幂等；② CF 成功 + D1 写失败 → 回滚 CF（cf_rolled_back）；③ D1 attaching 成功 + CF 失败
//   → error（CF 未残留）；④ 归档不可 attach；⑤ detach 幂等 / CF 成功 + D1 写失败 → drift。
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

import { createTestD1 } from "./testing/sqlite-d1";
import {
  attachDomain,
  createCloudflareClient,
  detachDomain,
  validateCloudflareCandidate,
  type CloudflareClient,
} from "./domain-orchestration";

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
    expect(client.ensureDetached).toHaveBeenCalledWith("track.example.com", { domainId: "dom-1" });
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

  it("CF 业务冲突（httpStatus=409，如 100117 既有 DNS 记录）→ 透传 409 而非 502", async () => {
    await seed("1", "link.isenmy.com", "external");
    const msg = "[100117] Hostname 'link.isenmy.com' already has externally managed DNS records";
    const client = makeClient({
      ensureAttached: vi.fn(async () => ({ ok: false as const, error: msg, httpStatus: 409 as const })),
    });
    const out = await attachDomain(DB, client, "1");
    expect(out.ok).toBe(false);
    expect(out.httpStatus).toBe(409);
    expect(out.error).toBe(msg);
    const row = await DB.prepare("SELECT cf_status, cf_err_note FROM domains WHERE id='1'").first();
    expect(row.cf_status).toBe("error");
    expect(row.cf_err_note).toBe(msg);
    const log = await DB.prepare("SELECT status, error FROM admin_logs WHERE entity_id='1' ORDER BY id DESC").first();
    expect(log.status).toBe(409);
    expect(log.error).toBe(msg);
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

  it("所有权不符（httpStatus=409）→ 透传 409 而非 502", async () => {
    await seed("1", "prod.example.com", "attached");
    const client = makeClient({
      ensureDetached: vi.fn(async () => ({
        ok: false as const,
        error: "refusing to detach 'prod.example.com': served by 'other-worker', not 'keitaro-benchmark-cf'",
        httpStatus: 409 as const,
      })),
    });
    const out = await detachDomain(DB, client, "1");
    expect(out.ok).toBe(false);
    expect(out.httpStatus).toBe(409);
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

describe("createCloudflareClient（真实契约，stub fetch 定向）", () => {
  afterEach(() => vi.unstubAllGlobals());

  const errOf = (r: { ok: boolean; error?: string }): string => (r.ok ? "unexpected ok" : (r.error ?? "no error"));
  const ENV = { CF_API_TOKEN: "tok", CF_ACCOUNT_ID: "acct", CF_WORKER_NAME: "keitaro-benchmark-cf" } as never;

  /** 按 URL/method 分发的 stub fetch：记录 calls，按 handler 返回。 */
  function mockFetch(handler: (url: string, method: string) => { status: number; body: unknown }) {
    const calls: { url: string; method: string; body?: string }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, opts: { method?: string; body?: string }) => {
        const method = opts?.method ?? "GET";
        calls.push({ url: String(url), method, body: opts?.body });
        const r = handler(String(url), method);
        return new Response(JSON.stringify(r.body), {
          status: r.status,
          headers: { "content-type": "application/json" },
        });
      }),
    );
    return calls;
  }

  it("未配置凭据 → 未配置错误（不伪造成功）", async () => {
    const client = createCloudflareClient({} as never);
    const a = await client.ensureAttached("qa.example.com");
    expect(a.ok).toBe(false);
    expect(errOf(a)).toMatch(/not configured/);
  });

  it("attach：先按 hostname 反查 zone，再 POST /workers/domains（含 zone_id）", async () => {
    const calls = mockFetch((url, _method) => {
      if (url.includes("/zones")) {
        return { status: 200, body: { success: true, result: [{ id: "zone-isuyee", name: "qa.example.com" }] } };
      }
      return {
        status: 200,
        body: { success: true, result: { id: "dom-42", zone_id: "zone-isuyee", status: "pending" } },
      };
    });
    const client = createCloudflareClient(ENV);
    const out = await client.ensureAttached("qa.example.com");
    expect(out.ok).toBe(true);
    if (!out.ok) throw new Error("expected ok");
    expect(out.zoneId).toBe("zone-isuyee");
    expect(calls[0].url).toContain("/zones");
    // 真实契约：attach = 集合级 PUT（POST 在该 API Token 认证方案下 405/10405）。
    const put = calls.find((c) => c.method === "PUT");
    expect(put?.url).toBe("https://api.cloudflare.com/client/v4/accounts/acct/workers/domains");
    expect(put && JSON.parse(put.body ?? "{}")).toEqual({
      hostname: "qa.example.com",
      service: "keitaro-benchmark-cf",
      zone_id: "zone-isuyee",
      environment: "production",
    });
  });

  it("attach：无归属 zone → 失败（明确文案 + httpStatus=409），不打 create", async () => {
    const calls = mockFetch(() => ({ status: 200, body: { success: true, result: [] } }));
    const client = createCloudflareClient(ENV);
    const out = await client.ensureAttached("qa.example.com");
    expect(out.ok).toBe(false);
    expect(errOf(out)).toMatch(/no owned Cloudflare zone/);
    if (!out.ok) expect(out.httpStatus).toBe(409);
    expect(calls.filter((c) => c.method === "PUT")).toHaveLength(0);
  });

  it("attach：业务校验错误（如 10092 / 409 100117）→ error 回显 [code] 文案 + httpStatus=409", async () => {
    mockFetch((url, _method) => {
      if (url.includes("/zones"))
        return { status: 200, body: { success: true, result: [{ id: "z", name: "qa.example.com" }] } };
      return { status: 400, body: { success: false, errors: [{ code: 10092, message: "invalid worker domain" }] } };
    });
    const client = createCloudflareClient(ENV);
    const out = await client.ensureAttached("qa.example.com");
    expect(out.ok).toBe(false);
    expect(errOf(out)).toMatch(/\[10092\]/);
    if (!out.ok) expect(out.httpStatus).toBe(409);

    mockFetch((url, _method) => {
      if (url.includes("/zones"))
        return { status: 200, body: { success: true, result: [{ id: "z", name: "isenmy.com" }] } };
      return {
        status: 409,
        body: {
          success: false,
          errors: [
            {
              code: 100117,
              message: "Hostname 'link.isenmy.com' already has externally managed DNS records (A, CNAME, etc).",
            },
          ],
        },
      };
    });
    const conflict = await client.ensureAttached("link.isenmy.com");
    expect(conflict.ok).toBe(false);
    expect(errOf(conflict)).toMatch(/\[100117\]/);
    if (!conflict.ok) expect(conflict.httpStatus).toBe(409);
  });

  it("attach：Cloudflare 上游 5xx → httpStatus=502", async () => {
    mockFetch((url, _method) => {
      if (url.includes("/zones"))
        return { status: 200, body: { success: true, result: [{ id: "z", name: "qa.example.com" }] } };
      return { status: 503, body: { success: false, errors: [{ message: "service unavailable" }] } };
    });
    const client = createCloudflareClient(ENV);
    const out = await client.ensureAttached("qa.example.com");
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.httpStatus).toBe(502);
  });

  it("detach：所有权 pre-check——List 显示他人 service → 拒绝（不 DELETE + httpStatus=409）", async () => {
    const calls = mockFetch(() => ({
      status: 200,
      body: { success: true, result: [{ id: "foreign-id", hostname: "prod.example.com", service: "other-worker" }] },
    }));
    const client = createCloudflareClient(ENV);
    const out = await client.ensureDetached("prod.example.com");
    expect(out.ok).toBe(false);
    expect(errOf(out)).toMatch(/refusing to detach/);
    if (!out.ok) expect(out.httpStatus).toBe(409);
    expect(calls.filter((c) => c.method === "DELETE")).toHaveLength(0);
  });

  it("detach：List 确认属本 Worker → DELETE 用 List 的 id（非 hostname）", async () => {
    const calls = mockFetch(() => ({
      status: 200,
      body: { success: true, result: [{ id: "dom-7", hostname: "qa.example.com", service: "keitaro-benchmark-cf" }] },
    }));
    const client = createCloudflareClient(ENV);
    const out = await client.ensureDetached("qa.example.com");
    expect(out.ok).toBe(true);
    const del = calls.find((c) => c.method === "DELETE");
    expect(del?.url).toBe("https://api.cloudflare.com/client/v4/accounts/acct/workers/domains/dom-7");
  });

  it("detach：List 确认缺席且无兜底 id → 幂等 ok（不打 DELETE）", async () => {
    const calls = mockFetch(() => ({ status: 200, body: { success: true, result: [] } }));
    const client = createCloudflareClient(ENV);
    const out = await client.ensureDetached("gone.example.com");
    expect(out.ok).toBe(true);
    expect(calls.filter((c) => c.method === "DELETE")).toHaveLength(0);
  });
});

describe("attachDomain 回滚：可用性区分（QA Major-1）", () => {
  beforeEach(async () => {
    DB = await createTestD1();
  });

  it("CF 成功 + D1 提交失败 + 回滚失败 → compensation=cf_rollback_failed（据实审计）", async () => {
    await seed("1", "qa.example.com", "external");
    const client = makeClient({
      ensureDetached: vi.fn(async () => ({ ok: false, error: "rollback network error" })),
    });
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
    expect(out.compensation).toBe("cf_rollback_failed");
    expect(out.error ?? "").toMatch(/rollback failed/);
    const row = await DB.prepare("SELECT cf_status, cf_err_note FROM domains WHERE id='1'").first();
    expect(row.cf_status).toBe("error");
    expect(row.cf_err_note).toMatch(/cf_attached_d1_failed: rollback failed/);
  });

  it("CF 成功 + D1 提交失败 + 回滚成功 → compensation=cf_rolled_back", async () => {
    await seed("1", "qa.example.com", "external");
    const client = makeClient(); // ensureDetached → ok（假 client 默认 ok）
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
    expect(out.compensation).toBe("cf_rolled_back");
  });
});

describe("#436 Cloudflare security reader", () => {
  const env = { CF_API_TOKEN: "t", CF_ACCOUNT_ID: "a", CF_WORKER_NAME: "w" } as never;

  it("returns null for hostnames outside the account (no probing of arbitrary domains)", async () => {
    const { createCloudflareSecurityReader } = await import("./domain-orchestration");
    const original = globalThis.fetch;
    globalThis.fetch = (async () =>
      Response.json({ success: true, result: [{ id: "z1", name: "isuyee.com" }] })) as typeof fetch;
    try {
      await expect(createCloudflareSecurityReader(env)("evil.example.com")).resolves.toBeNull();
    } finally {
      globalThis.fetch = original;
    }
  });

  it("reads SSL/redirect/proxy for an owned zone", async () => {
    const { createCloudflareSecurityReader } = await import("./domain-orchestration");
    const original = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/zones?")) return Response.json({ success: true, result: [{ id: "z1", name: "isuyee.com" }] });
      if (url.includes("always_use_https")) return Response.json({ success: true, result: { value: "on" } });
      if (url.includes("/settings/ssl")) return Response.json({ success: true, result: { value: "full" } });
      if (url.includes("dns_records")) return Response.json({ success: true, result: [{ proxied: true }] });
      return Response.json({ success: false });
    }) as typeof fetch;
    try {
      await expect(createCloudflareSecurityReader(env)("p.isuyee.com")).resolves.toEqual({
        is_ssl: 1,
        ssl_redirect: 1,
        cloudflare_proxy: 1,
      });
    } finally {
      globalThis.fetch = original;
    }
  });

  it("returns null when credentials are absent", async () => {
    const { createCloudflareSecurityReader } = await import("./domain-orchestration");
    await expect(createCloudflareSecurityReader({} as never)("p.isuyee.com")).resolves.toBeNull();
  });
});
