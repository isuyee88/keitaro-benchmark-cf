import { beforeAll, describe, expect, it, vi } from "vitest";
import { app } from "../app";
import { signJwt } from "../lib/jwt";
import { createTestD1 } from "../lib/testing/sqlite-d1";
import { clickDetailQuery } from "../lib/clicks";
import { conversionLogQuery } from "../lib/conversion-log";

const SECRET = "maintenance-search-test-secret-0123456789";
const since = "2026-11-01T00:00:00.000Z";
const until = "2026-11-02T00:00:00.000Z";
const paths = ["/api/admin/rollup/status", "/api/admin/clicks", "/api/admin/conversions"];
let auth: { headers: { authorization: string } };
beforeAll(async () => {
  const { token } = await signJwt("admin", SECRET);
  auth = { headers: { authorization: `Bearer ${token}` } };
});

describe("#535 maintenance search boundaries", () => {
  it.each(paths)("%s rejects duplicate and overlong q before querying", async (path) => {
    const query = vi.fn();
    const prepare = vi.fn();
    const env = { ADMIN_JWT_SECRET: SECRET, DB: { prepare }, ANALYTICS_SQL: { query } } as any;
    for (const suffix of ["q=one&q=two", `q=${"x".repeat(65)}`]) {
      const response = await app.request(`${path}?since_iso=${since}&until_iso=${until}&${suffix}`, auth, env);
      expect(response.status).toBe(400);
    }
    expect(query).not.toHaveBeenCalled();
    expect(prepare).not.toHaveBeenCalled();
  });

  it.each(paths)("%s rejects equal valid whole-hour boundaries", async (path) => {
    const response = await app.request(`${path}?since_iso=${since}&until_iso=${since}`, auth, {
      ADMIN_JWT_SECRET: SECRET,
    } as any);
    expect(response.status).toBe(400);
    expect(((await response.json()) as { error: string }).error).toMatch(/since_iso|until_iso/);
  });

  it("binds trimmed click q to a case-folded literal search without changing generic CONTAINS", async () => {
    const query = vi.fn().mockResolvedValue({ data: [] });
    const response = await app.request(`/api/admin/clicks?since_iso=${since}&q=%20Ab_%25%5C%20`, auth, {
      ADMIN_JWT_SECRET: SECRET,
      ANALYTICS_SQL: { query },
    } as any);
    expect(response.status).toBe(200);
    expect(query).toHaveBeenCalledOnce();
    const options = query.mock.calls[0][0];
    const sql = options.query;
    expect(sql).toContain("position(lower(blob1), lower($idSearch)) > 0");
    expect(sql).not.toContain("Ab_%");
    expect(options).toMatchObject({ params: { idSearch: "Ab_%\\" } });
    const generic = clickDetailQuery({
      sinceISO: since,
      limit: 10,
      filters: [{ field: "clickId", operator: "CONTAINS", values: ["MiXeD"] }],
    });
    expect(generic.sql).toContain("position(blob1,");
    expect(generic.sql).not.toContain("lower(blob1)");
  });

  it.each(["System", "Received"])(
    "%s executes mixed-case and literal special-character searches in SQLite",
    async (kind) => {
      const db = await createTestD1();
      const rows = ["Prefix-Ab_%\\-Tail", "prefix-abX%\\-tail", "prefix-ab_Y\\-tail", "prefix-ab_%X-tail"];
      for (const [index, value] of rows.entries()) {
        if (kind === "System") {
          await db
            .prepare("INSERT INTO rollup_runs(hour_utc,rows,ok,error,updated_at) VALUES (?,1,0,?,?)")
            .bind(`2026-11-01T0${index}:00:00.000Z`, value, since)
            .run();
        } else {
          await db
            .prepare("INSERT INTO conversions(conversion_id,click_id,status,created_at) VALUES (?,?,'approved',?)")
            .bind(value, `click-${index}`, since)
            .run();
        }
      }
      const env = { ADMIN_JWT_SECRET: SECRET, DB: db } as any;
      const path = kind === "System" ? paths[0] : paths[2];
      const response = await app.request(
        `${path}?since_iso=${since}&until_iso=${until}&q=${encodeURIComponent("  aB_%\\  ")}`,
        auth,
        env,
      );
      expect(response.status).toBe(200);
      const body: any = await response.json();
      const matches = kind === "System" ? body.runs : body.rows;
      expect(matches).toHaveLength(1);
      expect(kind === "System" ? matches[0].error : matches[0].conversionId).toBe(rows[0]);
      const blank = await app.request(`${path}?since_iso=${since}&until_iso=${until}&q=%20%20`, auth, env);
      expect(blank.status).toBe(200);
      const all: any = await blank.json();
      expect(kind === "System" ? all.runs : all.rows).toHaveLength(4);
    },
  );

  it("keeps generic conversion CONTAINS case-sensitive", () => {
    const query = conversionLogQuery({
      sinceISO: since,
      limit: 10,
      filters: [{ field: "conversionId", operator: "CONTAINS", values: ["MiXeD"] }],
    });
    expect(query.sql).toContain("instr(c.conversion_id,");
    expect(query.sql).not.toContain("lower(c.conversion_id)");
  });
});
