import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { dirname } from "node:path";

const TOOL = join(dirname(fileURLToPath(import.meta.url)), "extract-decls.mjs");

/** 自闭合簇抽取真实夹具 + 重连 import（走完整 CLI）。 */
test("extract-decls: 抽取自闭合簇并重连 import（剩余代码引用入口符号）", () => {
  const dir = mkdtempSync(join(tmpdir(), "extract-decls-"));
  const srcFile = join(dir, "f.ts");
  writeFileSync(
    srcFile,
    `import { helper } from "demo-lib";\n` +
      `export function a() { return b() + helper(); }\n` +
      `function b() { return 1; }\n` +
      `export function c() { return a(); }\n`,
  );
  const toFile = join(dir, "a.ts");
  const out = execFileSync(process.execPath, [TOOL, "--from", srcFile, "--decls", "a", "--to", toFile, "--yes"], {
    encoding: "utf8",
  });

  assert.match(out, /已写盘/);

  const newMod = readFileSync(toFile, "utf8");
  assert.match(newMod, /export function a\b/); // 入口 + 私有依赖都进新模块
  assert.match(newMod, /function b\b/);
  assert.match(newMod, /import \{ helper \} from "demo-lib";/); // 外部 import 带入
  assert.doesNotMatch(newMod, /export function c\b/); // 保留的 c 不进新模块

  const src = readFileSync(srcFile, "utf8");
  assert.match(src, /import \{ a \} from "\.\/a\.ts";/); // 仅 a 回流（b 为私有）
  assert.doesNotMatch(src, /function a\b[\s\S]*function a\b/);
  assert.match(src, /export function c\(\) \{ return a\(\); \}/);
  assert.doesNotMatch(src, /function b\b/); // 私有依赖整体迁走
});

/** 共享依赖：helper 同时被簇内与剩余代码引用 → 迁走并从原文件 import 回流。 */
test("extract-decls: 共享依赖随簇迁移并从原文件 import 回流", () => {
  const dir = mkdtempSync(join(tmpdir(), "extract-decls-s-"));
  const srcFile = join(dir, "f.ts");
  writeFileSync(
    srcFile,
    `export function a() { return b(); }\nfunction b() { return 1; }\nexport function c() { return b() + 2; }\n`,
  );
  const toFile = join(dir, "a.ts");
  execFileSync(process.execPath, [TOOL, "--from", srcFile, "--decls", "a", "--to", toFile, "--yes"], {
    encoding: "utf8",
  });

  const newMod = readFileSync(toFile, "utf8");
  assert.match(newMod, /export function a\b/);
  assert.match(newMod, /export function b\b/); // b 被簇迁移（含私有依赖与共享）

  const src = readFileSync(srcFile, "utf8");
  assert.match(src, /import \{ b \} from "\.\/a\.ts";/); // 剩余代码仍用 b → 回流
  assert.doesNotMatch(src, /function b\b/); // b 定义已迁走
  assert.match(src, /export function c\(\) \{ return b\(\) \+ 2; \}/);
});

/** 默认只预演不写盘。 */
test("extract-decls: 不带 --yes 只预演，不落盘", () => {
  const dir = mkdtempSync(join(tmpdir(), "extract-decls-p-"));
  const srcFile = join(dir, "f.ts");
  writeFileSync(srcFile, `export function a() { return 1; }\nexport function c() { return 2; }\n`);
  const toFile = join(dir, "a.ts");
  const out = execFileSync(process.execPath, [TOOL, "--from", srcFile, "--decls", "a", "--to", toFile], {
    encoding: "utf8",
  });
  assert.match(out, /预演/);
  let existed = true;
  try {
    readFileSync(toFile, "utf8");
  } catch {
    existed = false;
  }
  assert.equal(existed, false);
  assert.match(readFileSync(srcFile, "utf8"), /export function a\b/); // 原文件未动
});
