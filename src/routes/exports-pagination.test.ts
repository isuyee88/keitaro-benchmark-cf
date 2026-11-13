import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { app } from "../app";
import { signJwt } from "../lib/jwt";
import { createTestD1 } from "../lib/testing/sqlite-d1";

const SECRET = "test-admin-secret-0123456789abcdef";
const CREATED = "2026-11-10T12:00:00.000Z";
let authorization: string;
let DB: Awaited<ReturnType<typeof createTestD1>>;

beforeAll(async () => {
  authorization = `Bearer ${(await signJwt("admin", SECRET)).token}`;
});
beforeEach(async () => {
  DB = await createTestD1();
});

function call(path: string, method = "GET") {
  return app.request(path, { method, headers: { authorization } }, { DB, ADMIN_JWT_SECRET: SECRET } as any);
}

async function seed(count: number, fileName = "report") {
  await DB.batch(
    Array.from({ length: count }, (_, index) =>
      DB.prepare(
        "INSERT INTO exported_reports (file_name, format, size_bytes, content, created_at) VALUES (?, 'csv', ?, ?, ?)",
      ).bind(`${fileName}-${index + 1}.csv`, 19, "currency,date\r\nEUR,2026-11-10\r\n", CREATED),
    ),
  );
}

async function list(query = "") {
  const response = await call(`/api/admin/exports${query ? `?${query}` : ""}`);
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  return (await response.json()) as {
    rows: Array<{ id: string; file_name: string; format: string; created_at: string; content?: string }>;
    total: number;
    offset: number;
    limit: number;
    has_more: boolean;
    snapshot_id: number;
  };
}

describe("#194 export history pagination", () => {
  it("keeps an empty snapshot empty after a later insertion without truncating valid offsets", async () => {
    const empty = await list();
    expect(empty).toMatchObject({ rows: [], total: 0, snapshot_id: 0, has_more: false });
    await seed(1);
    expect(await list("snapshot_id=0")).toMatchObject({ rows: [], total: 0, snapshot_id: 0, has_more: false });
    expect(await list("offset=100001")).toMatchObject({ rows: [], total: 1, offset: 100001, has_more: false });
  });

  it("reaches all 121 records with equal timestamps in stable numeric ID order", async () => {
    await seed(121);
    const first = await list("limit=25");
    expect(first).toMatchObject({ total: 121, offset: 0, limit: 25, has_more: true, snapshot_id: 121 });
    const ids = first.rows.map((row) => row.id);
    for (const offset of [25, 50, 75, 100]) {
      const page = await list(`limit=25&offset=${offset}&snapshot_id=${first.snapshot_id}`);
      expect(page.total).toBe(121);
      expect(page.offset).toBe(offset);
      expect(page.has_more).toBe(offset + page.rows.length < page.total);
      ids.push(...page.rows.map((row) => row.id));
    }
    expect(ids).toEqual(Array.from({ length: 121 }, (_, index) => String(121 - index)));
    expect(new Set(ids).size).toBe(121);
    expect(first.rows.every((row) => row.content === undefined)).toBe(true);
  });

  it("freezes membership by insertion ID even when a new report has an old creation timestamp", async () => {
    await seed(101);
    const first = await list("limit=100");
    await DB.prepare(
      "INSERT INTO exported_reports (file_name, format, size_bytes, content, created_at) VALUES ('late.csv', 'csv', 1, 'x', ?)",
    )
      .bind("2020-01-01T00:00:00.000Z")
      .run();
    const oldWindow = await list(`limit=100&offset=100&snapshot_id=${first.snapshot_id}`);
    expect(oldWindow).toMatchObject({ total: 101, snapshot_id: 101, has_more: false });
    expect(oldWindow.rows.map((row) => row.id)).toEqual(["1"]);
    const latest = await list("limit=100&offset=100");
    expect(latest).toMatchObject({ total: 102, snapshot_id: 102 });
    expect(latest.rows.map((row) => row.file_name)).toEqual(["report-1.csv", "late.csv"]);
  });

  it("searches beyond the old first 100 records and treats filename wildcards literally", async () => {
    await seed(2, "EUR_100%");
    await seed(110, "unrelated");
    const first = await list(`limit=1&q=${encodeURIComponent("eur_100%")}`);
    expect(first).toMatchObject({ total: 2, has_more: true });
    expect(first.rows.map((row) => row.file_name)).toEqual(["EUR_100%-2.csv"]);
    const next = await list(`limit=1&offset=1&snapshot_id=${first.snapshot_id}&q=${encodeURIComponent("eur_100%")}`);
    expect(next).toMatchObject({ total: 2, has_more: false });
    expect(next.rows.map((row) => row.file_name)).toEqual(["EUR_100%-1.csv"]);
  });

  it.each([
    "offset=-1",
    "offset=1.5",
    "offset=9007199254740992",
    "offset=9007199254740991",
    "offset=oops",
    "snapshot_id=-1",
    "snapshot_id=1.5",
    "snapshot_id=9007199254740992",
    "snapshot_id=oops",
    "snapshot_id=",
    `q=${"x".repeat(201)}`,
  ])("rejects invalid paging and search parameters: %s", async (query) => {
    const response = await call(`/api/admin/exports?${query}`);
    expect(response.status).toBe(400);
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("reports the new total and an empty last page after those reports are deleted", async () => {
    await seed(101);
    const last = await list("limit=25&offset=100");
    expect(last.rows.map((row) => row.id)).toEqual(["1"]);
    expect((await call("/api/admin/exports/1", "DELETE")).status).toBe(200);
    const empty = await list(`limit=25&offset=100&snapshot_id=${last.snapshot_id}`);
    expect(empty).toMatchObject({ rows: [], total: 100, has_more: false });
    expect((await list(`limit=25&offset=75&snapshot_id=${last.snapshot_id}`)).rows).toHaveLength(25);
  });

  it("keeps default list compatibility and original report bytes/format/date while paging", async () => {
    await seed(101);
    const legacy = await list();
    expect(legacy.limit).toBe(100);
    expect(legacy.rows).toHaveLength(100);
    const old = await list("offset=100");
    expect(old.rows[0]).toMatchObject({ id: "1", format: "csv", created_at: CREATED });
    const download = await call("/api/admin/exports/1/download");
    expect(download.status).toBe(200);
    expect(download.headers.get("content-type")).toBe("text/csv; charset=utf-8");
    expect(await download.text()).toBe("currency,date\r\nEUR,2026-11-10\r\n");
  });

  it("preserves the BOM and Unicode bytes stored by CSV producers through the download API", async () => {
    const content = "\uFEFFcurrency,date,name\r\nEUR,2026-11-10,报告\r\n";
    const bytes = new TextEncoder().encode(content);
    await DB.prepare(
      "INSERT INTO exported_reports (file_name, format, size_bytes, content, created_at) VALUES ('unicode.csv', 'csv', ?, ?, ?)",
    )
      .bind(bytes.length, content, CREATED)
      .run();
    const response = await call("/api/admin/exports/1/download");
    expect(response.status).toBe(200);
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes);
  });
});
