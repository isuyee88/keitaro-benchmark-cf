// domain-meta-migration.test.ts —— #436 迁移自检：0059 只做 expand-only 增列，且真库落列。
// 判据：文件不含禁改 DDL（DROP/RENAME/ALTER TABLE...DROP——与 expand-only-guard 同正则思路；
// 守卫本体在 ops/scripts/dev/expand-only-guard.mjs，此处校验迁移内容与最终 schema）。
import { describe, it, expect } from "vitest";

import { createTestD1 } from "./testing/sqlite-d1";

// @ts-expect-error Node-only migration fixture.
const { readFileSync } = await import("node:fs");

const FILE = "migrations/0059_domain_metadata.sql";
const NEW_COLUMNS = [
  "registrar",
  "dns_provider",
  "ssl_redirect",
  "is_ssl",
  "cloudflare_proxy",
  "error_status",
  "error_solution",
  "next_check_at",
];

const sql = readFileSync(FILE, "utf8");

/** 去除注释与字符串/引号，仅看可执行 SQL（与 expand-only-guard 思路一致但不复制其实现）。 */
function stripComments(sql: string): string {
  return sql
    .replace(/--[^\n\r]*/g, " ")
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/['"`][^'"`]*['"`]/g, " ");
}

describe("#436 domains 元数据迁移自检", () => {
  it("迁移只做 expand-only（ALTER TABLE ... ADD COLUMN 增列，无 DROP/RENAME）", () => {
    const masked = stripComments(sql);
    expect(masked).not.toMatch(/\bDROP\s+TABLE\b/i);
    expect(masked).not.toMatch(/\bDROP\s+COLUMN\b/i);
    expect(masked).not.toMatch(/\bALTER\s+TABLE\b[^;]*\bDROP\b/i);
    expect(masked).not.toMatch(/\bRENAME\b/i);
  });

  it("对 domains 逐一 ADD COLUMN 新增全部 #436 元数据列（admin_dashboard 已存在，不重复加）", () => {
    for (const col of NEW_COLUMNS) {
      expect(sql).toMatch(new RegExp(`ALTER TABLE domains ADD COLUMN ${col}\\b`, "i"));
    }
    // admin_dashboard 在 0016 已建；此处不得重复 ADD COLUMN（会爆列已存在）。
    expect(sql).not.toMatch(/ADD COLUMN admin_dashboard\b/i);
  });

  it("0060 adds only the nullable DNS evidence column", () => {
    const nameservers = readFileSync("migrations/0060_domain_nameservers.sql", "utf8");
    expect(stripComments(nameservers).trim()).toBe("ALTER TABLE domains ADD COLUMN dns_nameservers TEXT;");
  });

  it("真库（全部迁移跑满）domains 表含新列，且 schema_version 抬高", async () => {
    const db: any = await createTestD1();
    try {
      const cols = db.raw.prepare("PRAGMA table_info(domains)").all() as Array<{ name: string }>;
      const names = cols.map((c) => c.name);
      for (const col of NEW_COLUMNS) expect(names).toContain(col);
      expect(names).toContain("admin_dashboard");
      expect(cols.find((col) => col.name === "dns_nameservers")).toMatchObject({ notnull: 0, dflt_value: null });
      const meta = db.raw.prepare("SELECT value FROM app_meta WHERE key='schema_version'").get() as {
        value: string;
      } | null;
      expect(meta?.value).toBe("1.35.0");
    } finally {
      db.close();
    }
  });
});
