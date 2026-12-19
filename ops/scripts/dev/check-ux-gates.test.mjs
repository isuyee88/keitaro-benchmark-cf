// check-ux-gates.test.mjs —— #881 Phase 4 触控/溢出/可读性门禁被动回归。
// 纯函数单测（checkLine） + base 分辨率（resolveBase 复用自 check-design-gates.mjs）。
// 不触网、无子进程。
import assert from "node:assert/strict";
import { test } from "node:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { iterAddedLines, resolveBase } from "./check-design-gates.mjs";
import { checkLine, LINE_HEIGHT_MIN, TOUCH_MIN_PX, VIEWPORT_PX } from "./check-ux-gates.mjs";

// ── 触控目标太小 ────────────────────────────────────────────────────────────
test("新增 diff 行的过小触控目标 → error", () => {
  const out = checkLine('      <button style={{ height: "32px" }}>保存</button>', { isAdded: true });
  const touch = out.filter((f) => f.kind === "touch");
  assert.equal(touch.length, 1);
  assert.equal(touch[0].severity, "error");
  assert.match(touch[0].token, /32px/);
});

test("Mantine 交互组件显式小高度同样被识别", () => {
  const out = checkLine('      <ActionIcon className="h-[28px] w-[28px]">x</ActionIcon>', { isAdded: true });
  const touch = out.filter((f) => f.kind === "touch");
  assert.ok(touch.length >= 1, "应命中高度或宽度");
  assert.ok(touch.every((f) => f.severity === "error"));
});

test("同一触控问题：存量（isAdded=false）→ warn，新增（isAdded=true）→ error", () => {
  const line = '      <Button style={{ height: "30px" }}>确定</Button>';
  const warn = checkLine(line, { isAdded: false }).filter((f) => f.kind === "touch");
  const err = checkLine(line, { isAdded: true }).filter((f) => f.kind === "touch");
  assert.equal(warn[0].severity, "warn");
  assert.equal(err[0].severity, "error");
});

test("非交互元素的小高度 → 不触发触控检查（防误报）", () => {
  const out = checkLine('      <div style={{ height: "20px" }} />', { isAdded: true });
  assert.ok(!out.some((f) => f.kind === "touch"));
});

test("达标尺寸（>= TOUCH_MIN_PX）不误伤", () => {
  const out = checkLine(`      <Button style={{ height: "${TOUCH_MIN_PX}px" }}>保存</Button>`, { isAdded: true });
  assert.ok(!out.some((f) => f.kind === "touch"));
});

// ── 横向溢出 ────────────────────────────────────────────────────────────────
test("overflow-x 内联 / Tailwind → 识别（新增 error）", () => {
  const inline = checkLine("      <div style={{ overflowX: 'hidden' }} />", { isAdded: true });
  const tw = checkLine('      <div className="overflow-x-auto" />', { isAdded: true });
  assert.equal(inline.filter((f) => f.kind === "overflow")[0].severity, "error");
  assert.equal(tw.filter((f) => f.kind === "overflow").length, 1);
});

test("固定宽度超出 375px 视口 → overflow（新增 error）", () => {
  const out = checkLine(`      <Table className="min-w-[600px]" />`, { isAdded: true });
  const ov = out.filter((f) => f.kind === "overflow");
  assert.equal(ov.length, 1);
  assert.equal(ov[0].severity, "error");
  assert.match(ov[0].token, /600px/);
});

test("宽度不超过视口 → 不误报 overflow", () => {
  const out = checkLine(`      <div style={{ width: "${VIEWPORT_PX}px" }} />`, { isAdded: true });
  assert.ok(!out.some((f) => f.kind === "overflow"));
});

test("最大宽度允许容器收缩，不冒充固定宽度或最小宽度", () => {
  for (const token of ["max-w-[960px]", "md:max-w-[960px]"]) {
    assert.ok(
      !checkLine(`<div className="w-full ${token}" />`, { isAdded: true }).some((f) => f.kind === "overflow"),
      token,
    );
  }
});

test("最大宽度后仍识别真实固定宽度和最小宽度", () => {
  for (const token of ["w-[600px]", "min-w-[600px]", "md:w-[600px]", "md:min-w-[600px]"]) {
    const findings = checkLine(`<div className="max-w-[960px] ${token}" />`, { isAdded: true });
    assert.ok(
      findings.some((f) => f.kind === "overflow" && f.severity === "error" && /600px/.test(f.token)),
      token,
    );
  }
});

test("过小最大宽度仍限制交互触控目标，非交互元素不误报", () => {
  for (const token of ["max-w-[24px]", "sm:max-w-[24px]"]) {
    const findings = checkLine(`<button className="${token}">保存</button>`, { isAdded: true });
    assert.ok(
      findings.some((f) => f.kind === "touch" && f.severity === "error"),
      token,
    );
    assert.ok(!checkLine(`<div className="${token}" />`).some((f) => f.kind === "touch"), token);
  }
});

test("同类多个尺寸逐个检查：前置窄宽度不掩盖后续固定宽度", () => {
  for (const token of ["sm:w-[200px] w-[600px]", "sm:min-w-[200px] min-w-[600px]"]) {
    const findings = checkLine(`<div className="max-w-[960px] ${token}" />`, { isAdded: true });
    assert.ok(
      findings.some((f) => f.kind === "overflow" && /600px/.test(f.token)),
      token,
    );
  }
  assert.ok(
    checkLine('<button className="sm:w-[40px] w-[24px]">保存</button>', { isAdded: true }).some(
      (f) => f.kind === "touch" && f.severity === "error",
    ),
  );
});

test("横向溢出存量（isAdded=false）→ warn", () => {
  const out = checkLine('      <div className="overflow-x-hidden" />', { isAdded: false });
  assert.equal(out.filter((f) => f.kind === "overflow")[0].severity, "warn");
});

// ── 可读性（始终 WARN，不因新增升级） ─────────────────────────────────────
test("font-size < 13px → readability warn", () => {
  const out = checkLine('      <Text style={{ fontSize: "11px" }}>小字</Text>', { isAdded: true });
  const rd = out.filter((f) => f.kind === "readability");
  assert.equal(rd.length, 1);
  assert.equal(rd[0].severity, "warn"); // 即使新增行也不升级为 error
  assert.match(rd[0].token, /11px/);
});

test("行高 < 1.4 → readability warn；>= 阈值不误伤", () => {
  assert.ok(checkLine("      <div style={{ lineHeight: 1.2 }} />").some((f) => f.kind === "readability"));
  assert.ok(
    !checkLine(`      <div style={{ lineHeight: ${LINE_HEIGHT_MIN} }} />`).some((f) => f.kind === "readability"),
  );
});

// ── base 分辨率（复用 check-design-gates.resolveBase） ────────────────────
// 单测注入 mock refExists，不依赖真实 git ref（CI 的 ops-gate 是浅克隆，main/origin/main 可能不存在）。
test("--base CLI 优先解析存在 ref", () => {
  assert.equal(resolveBase(["--base", "main"], { refExists: (ref) => ref === "main" }), "main");
});

test("无 --base 时回落到 origin/main 或 main（非空）", () => {
  const base = resolveBase([], {
    refExists: (ref) => ref === "origin/main" || ref === "main",
  });
  assert.ok(base === "origin/main" || base === "main");
});

// ── diff 新增行基础设施（iterAddedLines 复用自 check-design-gates） ────────
test("iterAddedLines 正确归位文件/行号/内容", () => {
  const diff = [
    "diff --git a/web/src/a.tsx b/web/src/a.tsx",
    "--- a/web/src/a.tsx",
    "+++ b/web/src/a.tsx",
    "@@ -10,2 +42,2 @@",
    "+      <Button height={30} />",
    "   <div>上下文</div>",
    "diff --git a/web/src/b.tsx b/web/src/b.tsx",
    "--- a/web/src/b.tsx",
    "+++ b/web/src/b.tsx",
    "@@ -1,1 +7,1 @@",
    '+      <div className="min-w-[500px]" />',
  ].join("\n");
  const rows = [...iterAddedLines(diff)];
  assert.deepEqual(
    rows.map((r) => [r.file, r.line]),
    [
      ["web/src/a.tsx", 42],
      ["web/src/b.tsx", 7],
    ],
  );
  assert.ok(rows[0].content.includes("Button"));
});

test("CI 环境无法解析 base 时 fail-closed（不再静默跳过）", () => {
  const tmp = mkdtempSync(join(tmpdir(), "ux-gates-ci-"));
  try {
    const script = fileURLToPath(new URL("./check-ux-gates.mjs", import.meta.url));
    let status = 0;
    let stderr = "";
    try {
      execFileSync(process.execPath, [script], {
        cwd: tmp,
        env: { ...process.env, CI: "true", DESIGN_GATE_BASE: "", GITHUB_BASE_REF: "" },
        stdio: "pipe",
      });
    } catch (error) {
      status = Number(error.status ?? 1);
      stderr = String(error.stderr ?? "");
    }
    assert.equal(status, 2);
    assert.match(stderr, /fail-open|无法解析 base/);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
