// 静态资源路由守卫：wrangler 的 run_worker_first 只允许绕过 isAssetPath 白名单，SPA 外壳与其余路径必须先过 Worker。
// 背景：run_worker_first=true 时每个 /assets/* 请求都计 Worker 调用（静态资源本应免费）；
// 但 2026-11-16 QA 证明「部分路径 worker-first」若放过 SPA 外壳，Host 策略（admin gate/catch）会失效。
// 本测试把「绕过集合 == isAssetPath 白名单」锁成契约，二者任一单独变化都会失败。
import { describe, expect, it } from "vitest";

import { ASSET_BYPASS_PATTERNS, isAdminEntryPath, isAssetPath } from "./host-policy";

// @ts-ignore Worker typecheck excludes Node types（与 do-entry-exports.test.ts 同约定）。
const { readFileSync } = await import("node:fs");
const config = readFileSync("wrangler.jsonc", "utf8").replace(/^\s*\/\/.*$/gm, "");

function runWorkerFirstValues(): string[][] {
  const out: string[][] = [];
  for (const match of config.matchAll(/"run_worker_first"\s*:\s*(\[[^\]]*\]|true|false)/g)) {
    const raw = match[1];
    out.push(raw.startsWith("[") ? [...raw.matchAll(/"([^"]+)"/g)].map((m) => m[1]) : [raw]);
  }
  return out;
}

describe("assets routing config", () => {
  it("wrangler.jsonc parses as strict JSONC (same parser as the release DO-lifecycle check)", async () => {
    // @ts-ignore Worker typecheck excludes Node types.
    const ts = (await import("typescript")).default;
    const parsed = ts.parseConfigFileTextToJson("wrangler.jsonc", readFileSync("wrangler.jsonc", "utf8"));
    expect(parsed.error).toBeUndefined();
    expect(parsed.config?.name).toBe("keitaro-benchmark-cf");
  });

  it("run_worker_first is an array: /* first, assets bypass exactly matches the isAssetPath whitelist", () => {
    const values = runWorkerFirstValues();
    expect(values.length).toBeGreaterThan(0);
    for (const rwf of values) {
      expect(rwf[0]).toBe("/*");
      expect(new Set(rwf.slice(1))).toEqual(new Set(ASSET_BYPASS_PATTERNS));
      expect(rwf.length).toBeLessThanOrEqual(100);
    }
  });

  it("every bypass pattern is an asset path under host policy", () => {
    expect(ASSET_BYPASS_PATTERNS).toContain("!/assets/*");
    for (const pattern of ASSET_BYPASS_PATTERNS) {
      expect(pattern.startsWith("!/")).toBe(true);
      const sample = pattern.slice(1).replace("*", "index-abc123.js");
      expect(isAssetPath(sample)).toBe(true);
    }
  });

  it("SPA shell and admin entry paths are never bypassed", () => {
    for (const path of ["/", "/campaigns", "/login", "/index.html", "/anything.html"]) {
      expect(isAssetPath(path)).toBe(false);
      const bypassed = ASSET_BYPASS_PATTERNS.some(
        (p) => p.slice(1) === path || (p.endsWith("/*") && path.startsWith(p.slice(1, -1))),
      );
      expect(bypassed).toBe(false);
    }
    expect(isAdminEntryPath("/")).toBe(true);
  });
});
