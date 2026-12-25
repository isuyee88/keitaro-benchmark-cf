// 入口导出守卫：wrangler 配置里声明的每个 Durable Object class_name 必须在 src/index.ts 导出。
// 背景（2026-11-16）：新增 GLOBAL_UNIQUE_DO 时忘了在入口导出，单测全绿但 `npm run dev:remote`
// 直接起不来（workerd: "no such Durable Object class is exported"），发布前的本地联调才暴露。
// 本测试把该契约前移到单测，避免再次以「测试绿但服务起不来」的形式漏过。
import { describe, expect, it } from "vitest";

// @ts-ignore Worker typecheck excludes Node types（与 src/lib/testing/sqlite-d1.ts 同约定）。
const { readFileSync } = await import("node:fs");
const config = readFileSync("wrangler.jsonc", "utf8").replace(/^\s*\/\/.*$/gm, "");
const entryMatch = config.match(/"main"\s*:\s*"([^"]+)"/);
const entryPath = entryMatch?.[1] ?? "src/index.ts";
const indexSource = readFileSync(entryPath, "utf8");

const declared = [...config.matchAll(/"class_name"\s*:\s*"([A-Za-z0-9_]+)"/g)].map((m) => m[1]);
const sqliteClasses = [...config.matchAll(/"new_sqlite_classes"\s*:\s*\[([^\]]*)\]/g)].flatMap((m) =>
  [...m[1].matchAll(/"([A-Za-z0-9_]+)"/g)].map((x) => x[1]),
);

const exported = new Set<string>();
for (const m of indexSource.matchAll(/export\s*\{([^}]*)\}/g)) {
  for (const part of m[1].split(",")) {
    const name = part
      .trim()
      .split(/\s+as\s+/)
      .pop()
      ?.trim();
    if (name) exported.add(name);
  }
}

describe("Durable Object 入口导出契约", () => {
  it(`wrangler 声明的 class_name 全部在 ${entryPath} 导出`, () => {
    const unique = [...new Set(declared)];
    expect(unique.length).toBeGreaterThan(0);
    const missing = unique.filter((name) => !exported.has(name));
    expect(missing, `未导出：${missing.join(", ")}`).toEqual([]);
  });

  it("DO migrations 的 new_sqlite_classes 全部在入口导出", () => {
    const missing = [...new Set(sqliteClasses)].filter((name) => !exported.has(name));
    expect(missing, `未导出：${missing.join(", ")}`).toEqual([]);
  });
});
