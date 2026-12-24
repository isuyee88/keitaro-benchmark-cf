// exports.test.ts —— F7 #34 导出记录（真实 SQLite + migration 0015）。
// GET 列表不返回 content（省带宽）；下载走独立端点且带 Content-Disposition。
import { describe, it, expect, beforeAll, beforeEach } from "vitest";

import { app } from "../app";
import { signJwt } from "../lib/jwt";
import { createTestD1 } from "../lib/testing/sqlite-d1";
import { CSV_BOM, CSV_EXPORT_MAX_BYTES, fitCsvToByteLimit } from "../../web/src/lib/csv";
import { D1_MAX_ROW_BYTES, EXPORT_MAX_CONTENT_BYTES } from "../../shared/export-limits";

const SECRET = "test-admin-secret-0123456789abcdef";
let AUTH: { headers: { authorization: string } };
let DB: any;

beforeAll(async () => {
  const { token } = await signJwt("admin", SECRET);
  AUTH = { headers: { authorization: `Bearer ${token}` } };
});

beforeEach(async () => {
  DB = await createTestD1();
});

function env() {
  return { DB, ADMIN_JWT_SECRET: SECRET } as any;
}

async function call(method: string, path: string, body?: unknown, auth = true) {
  return app.request(
    path,
    {
      method,
      headers: { ...(auth ? AUTH.headers : {}), ...(body === undefined ? {} : { "content-type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    },
    env(),
  );
}

describe("GET /api/admin/exports", () => {
  it("空列表返回 ok 且 no-store", async () => {
    const res = await call("GET", "/api/admin/exports");
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(((await res.json()) as any).rows).toEqual([]);
  });

  it("limit 越界 → 400；无 token → 401", async () => {
    expect((await call("GET", "/api/admin/exports?limit=0")).status).toBe(400);
    expect((await call("GET", "/api/admin/exports?limit=999")).status).toBe(400);
    expect((await call("GET", "/api/admin/exports", undefined, false)).status).toBe(401);
  });
});

describe("POST /api/admin/exports", () => {
  it("export content limit leaves headroom under the D1 2,000,000-byte row limit (#667)", () => {
    expect(D1_MAX_ROW_BYTES).toBe(2_000_000);
    expect(EXPORT_MAX_CONTENT_BYTES).toBe(1_900_000);
    expect(EXPORT_MAX_CONTENT_BYTES).toBeLessThanOrEqual(D1_MAX_ROW_BYTES - 100_000);
    expect(CSV_EXPORT_MAX_BYTES).toBe(EXPORT_MAX_CONTENT_BYTES);
  });

  it("rejects 1,999,999-byte content with 413 instead of a D1 row-size 500 (#667)", async () => {
    const res = await call("POST", "/api/admin/exports", {
      fileName: "edge.csv",
      format: "csv",
      content: "x".repeat(1_999_999),
    });
    expect(res.status).toBe(413);
  });

  it("stores and redownloads the frontend's fitted BOM bytes at exactly the server limit", async () => {
    const rows = ["x".repeat(CSV_EXPORT_MAX_BYTES - 6), "overflow"];
    const fitted = fitCsvToByteLimit(rows, (items) => ["h", ...items].join("\r\n"));
    expect(fitted.trimmed).toBe(true);
    expect(fitted.rows).toHaveLength(1);
    const content = CSV_BOM + fitted.csv;
    const original = new TextEncoder().encode(content);
    expect(original.byteLength).toBe(CSV_EXPORT_MAX_BYTES);
    const created = await call("POST", "/api/admin/exports", { fileName: "boundary.csv", format: "csv", content });
    expect(created.status).toBe(201);
    const { row } = (await created.json()) as { row: { id: string; size_bytes: number } };
    expect(row.size_bytes).toBe(CSV_EXPORT_MAX_BYTES);
    const downloaded = await call("GET", `/api/admin/exports/${row.id}/download`);
    expect(downloaded.status).toBe(200);
    expect(new Uint8Array(await downloaded.arrayBuffer())).toEqual(original);
    expect(
      (await call("POST", "/api/admin/exports", { fileName: "over.csv", format: "csv", content: content + "x" }))
        .status,
    ).toBe(413);
  });

  it("记录一条导出，列表最新在前、不含 content", async () => {
    const created = await call("POST", "/api/admin/exports", {
      fileName: "clicks.csv",
      format: "csv",
      content: "head\na,b\n",
    });
    expect(created.status).toBe(201);
    const row = ((await created.json()) as any).row;
    expect(row).toMatchObject({ file_name: "clicks.csv", format: "csv", size_bytes: 9 });

    const list = (await (await call("GET", "/api/admin/exports")).json()) as any;
    expect(list.rows).toHaveLength(1);
    expect(list.rows[0]).toMatchObject({ id: row.id, file_name: "clicks.csv" });
    expect(list.rows[0].content).toBeUndefined();
  });

  it("校验：文件名/格式/内容；超 2MB → 413", async () => {
    expect((await call("POST", "/api/admin/exports", { fileName: "", format: "csv", content: "x" })).status).toBe(400);
    expect(
      (await call("POST", "/api/admin/exports", { fileName: "a/b.csv", format: "csv", content: "x" })).status,
    ).toBe(400);
    expect((await call("POST", "/api/admin/exports", { fileName: "x.csv", format: "json", content: "x" })).status).toBe(
      400,
    );
    expect((await call("POST", "/api/admin/exports", { fileName: "x.csv", format: "csv", content: "" })).status).toBe(
      400,
    );
    expect(
      (
        await call("POST", "/api/admin/exports", {
          fileName: "big.csv",
          format: "csv",
          content: "x".repeat(2 * 1024 * 1024 + 1),
        })
      ).status,
    ).toBe(413);
  });
});

describe("GET /:id/download", () => {
  it("下载返回 csv bytes + Content-Disposition；未知 id → 404", async () => {
    const created = await call("POST", "/api/admin/exports", {
      fileName: "clicks.csv",
      format: "csv",
      content: "a,b\n",
    });
    const { id } = ((await created.json()) as any).row;

    const dl = await call("GET", `/api/admin/exports/${id}/download`);
    expect(dl.status).toBe(200);
    expect(dl.headers.get("content-type")).toContain("text/csv");
    expect(dl.headers.get("content-disposition")).toContain("clicks.csv");
    expect(await dl.text()).toBe("a,b\n");

    expect((await call("GET", `/api/admin/exports/${id}/download`, undefined, false)).status).toBe(401);
    expect((await call("GET", "/api/admin/exports/does-not-exist/download")).status).toBe(404);
  });
});

describe("DELETE /:id", () => {
  it("删除记录；未知 id → 404", async () => {
    const created = await call("POST", "/api/admin/exports", { fileName: "clicks.csv", format: "csv", content: "x" });
    const { id } = ((await created.json()) as any).row;

    const del = await call("DELETE", `/api/admin/exports/${id}`);
    expect(del.status).toBe(200);
    expect(((await del.json()) as any).deleted).toBe(true);
    expect((await call("DELETE", `/api/admin/exports/${id}`)).status).toBe(404);
    expect(((await (await call("GET", "/api/admin/exports")).json()) as any).rows).toHaveLength(0);
  });

  it("enforces member ownership on list, download, and delete while allowing administrators (#1746 E-7)", async () => {
    const memberPerms = { reports: ["read", "write"] };
    const alice = (await signJwt("alice", SECRET, Date.now(), { role: "member", permissions: memberPerms })).token;
    const bob = (await signJwt("bob", SECRET, Date.now(), { role: "member", permissions: memberPerms })).token;
    const admin = (await signJwt("root", SECRET, Date.now(), { role: "administrator" })).token;
    const req = (token: string, method: string, path: string, body?: unknown) =>
      app.request(
        path,
        {
          method,
          headers: {
            authorization: `Bearer ${token}`,
            ...(body === undefined ? {} : { "content-type": "application/json" }),
          },
          body: body === undefined ? undefined : JSON.stringify(body),
        },
        env(),
      );

    const created = await req(alice, "POST", "/api/admin/exports", {
      fileName: "alice.csv",
      format: "csv",
      content: "a\n1\n",
    });
    expect(created.status).toBe(201);
    const { id } = ((await created.json()) as any).row;

    // Bob cannot see, download, or delete Alice's export
    const bobList = (await (await req(bob, "GET", "/api/admin/exports")).json()) as any;
    expect(bobList.rows).toEqual([]);
    expect((await req(bob, "GET", `/api/admin/exports/${id}/download`)).status).toBe(403);
    expect((await req(bob, "DELETE", `/api/admin/exports/${id}`)).status).toBe(403);

    // Alice can download her own export; administrator can download & delete it
    expect((await req(alice, "GET", `/api/admin/exports/${id}/download`)).status).toBe(200);
    expect((await req(admin, "GET", `/api/admin/exports/${id}/download`)).status).toBe(200);
    expect((await req(admin, "DELETE", `/api/admin/exports/${id}`)).status).toBe(200);
  });

  it("stores CSV payload in R2 (with lightweight D1 pointer), streams download, and cleans up R2 on delete (#1746 E-7)", async () => {
    const r2Store = new Map<string, Uint8Array>();
    const LANDING_MEDIA = {
      put: async (key: string, val: Uint8Array) => {
        r2Store.set(key, new Uint8Array(val));
      },
      get: async (key: string) => {
        const buf = r2Store.get(key);
        return buf ? { body: buf, size: buf.byteLength } : null;
      },
      delete: async (key: string) => {
        r2Store.delete(key);
      },
    };
    const r2Env = { ...env(), LANDING_MEDIA };
    const csv = "\uFEFFcol1,col2\r\nhello,world\r\n";

    const created = await app.request(
      "/api/admin/exports",
      {
        method: "POST",
        headers: { ...AUTH.headers, "content-type": "application/json" },
        body: JSON.stringify({ fileName: "r2-report.csv", format: "csv", content: csv }),
      },
      r2Env,
    );
    expect(created.status).toBe(201);
    const { id } = ((await created.json()) as any).row;
    expect(r2Store.size).toBe(1);
    const [storedKey] = [...r2Store.keys()];
    expect(storedKey).toMatch(/^exports\/[0-9a-f-]+\.csv$/);

    // D1 row stores only the compact pointer, never the raw CSV payload
    const dbRow = (await DB.prepare("SELECT content FROM exported_reports WHERE id = ?").bind(id).first()) as {
      content: string;
    };
    expect(dbRow.content).toBe(`__r2_export__:${storedKey}`);

    const dl = await app.request(`/api/admin/exports/${id}/download`, { headers: AUTH.headers }, r2Env);
    expect(dl.status).toBe(200);
    expect(new Uint8Array(await dl.arrayBuffer())).toEqual(new TextEncoder().encode(csv));

    const del = await app.request(`/api/admin/exports/${id}`, { method: "DELETE", headers: AUTH.headers }, r2Env);
    expect(del.status).toBe(200);
    expect(r2Store.size).toBe(0);
  });
});
