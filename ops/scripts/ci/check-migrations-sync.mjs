#!/usr/bin/env node
// ops/scripts/ci/check-migrations-sync.mjs
// #1749 Phase 3B：校验 migrations/*.sql 与 src/lib/testing/sqlite-d1.ts 的 MIGRATIONS 数组 1:1 同步，
// 防止 AI 或开发者新增 D1 迁移后漏注册导致本地单测 schema 与生产脱节。

import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

/**
 * 显式允许排除的历史迁移（仅限有源码注释与专项单测兜底的例外，只减不增）：
 * - 0067 / 0069：sqlite-d1.ts:90-91（#929/#953，archived_at 前缀索引在空库会影响 SQLite 计划，已有 indexes.test.ts 守卫）。
 */
export const INTENTIONAL_EXCLUSIONS = new Set(["0067_archived_indexes.sql", "0069_read_amplification_indexes.sql"]);

export function extractRegisteredMigrations(sqliteD1Source) {
  const match = String(sqliteD1Source ?? "").match(/const\s+MIGRATIONS\s*=\s*\[([\s\S]*?)\];/);
  if (!match) {
    throw new Error("无法在 src/lib/testing/sqlite-d1.ts 中定位 `const MIGRATIONS = [...]` 数组");
  }
  return [...match[1].matchAll(/"([^"]+\.sql)"/g)].map((m) => m[1]);
}

export function checkMigrationsSync({ diskFiles, registeredFiles, exclusions = INTENTIONAL_EXCLUSIONS }) {
  const issues = [];
  const sortedDisk = [...diskFiles].filter((f) => f.endsWith(".sql")).sort();
  const diskSet = new Set(sortedDisk);
  const regSet = new Set();

  for (const f of registeredFiles) {
    if (regSet.has(f)) {
      issues.push(`sqlite-d1.ts 重复注册迁移: ${f}`);
    }
    regSet.add(f);
    if (!diskSet.has(f)) {
      issues.push(`sqlite-d1.ts 注册了不存在于 migrations/ 的文件: ${f}`);
    }
  }

  for (const f of sortedDisk) {
    if (exclusions.has(f)) continue;
    if (!regSet.has(f)) {
      issues.push(`migrations/${f} 未注册到 src/lib/testing/sqlite-d1.ts 的 MIGRATIONS 数组`);
    }
  }

  let prev = "";
  for (const f of registeredFiles) {
    if (prev && f <= prev) {
      issues.push(`sqlite-d1.ts MIGRATIONS 顺序非严格递增: ${prev} -> ${f}`);
    }
    prev = f;
  }

  return {
    ok: issues.length === 0,
    diskCount: sortedDisk.length,
    registeredCount: registeredFiles.length,
    excludedCount: [...exclusions].filter((f) => diskSet.has(f)).length,
    issues,
  };
}

function main() {
  const diskFiles = readdirSync(resolve("migrations")).filter((f) => f.endsWith(".sql"));
  const sqliteD1Source = readFileSync(resolve("src/lib/testing/sqlite-d1.ts"), "utf8");
  const registeredFiles = extractRegisteredMigrations(sqliteD1Source);
  const res = checkMigrationsSync({ diskFiles, registeredFiles });

  if (!res.ok) {
    console.error("[check:migrations] FAIL:");
    for (const issue of res.issues) console.error(`  - ${issue}`);
    process.exitCode = 1;
    return;
  }
  console.log(
    `[check:migrations] PASS (disk=${res.diskCount}, registered=${res.registeredCount}, excluded=${res.excludedCount})`,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main();
}
