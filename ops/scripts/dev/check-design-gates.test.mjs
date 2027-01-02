// check-design-gates.test.mjs —— #881 Phase 4 被动回归：构造「新增了 .tc-btn」的假 diff，
// 验证门禁核心 `scanAddedLines` 能拒绝；干净 diff 放行。纯函数单测，不触网、无子进程。
import assert from "node:assert/strict";
import { test } from "node:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { scanAddedLines } from "./check-design-gates.mjs";

const hunk = (newStart) => `@@ -10,2 +${newStart},2 @@`;

function diff(newFileLines) {
  return [
    "diff --git a/web/src/pages/Foo.tsx b/web/src/pages/Foo.tsx",
    "index 0000000..1111111 100644",
    "--- a/web/src/pages/Foo.tsx",
    "+++ b/web/src/pages/Foo.tsx",
    hunk(42),
    ...newFileLines,
  ].join("\n");
}

test('新增 `className="tc-btn"` 被拒绝', () => {
  const out = scanAddedLines(diff(['+      <button className="tc-btn">增</button>']));
  assert.equal(out.length, 1);
  assert.equal(out[0].kind, "tc");
  assert.match(out[0].token, /tc-btn/);
  assert.equal(out[0].file, "web/src/pages/Foo.tsx");
  assert.equal(out[0].line, 42);
});

test("新增 `tc-btn-primary` / `tc-select` 变体同样被拒绝", () => {
  const out = scanAddedLines(
    diff([
      '+      <button className="tc-btn tc-btn-primary">存</button>',
      '+    <select className="tc-select w-full" />',
    ]),
  );
  assert.equal(out.length, 2);
  assert.ok(out.every((v) => v.kind === "tc"));
});

test("新增 `fixed inset-0` 手写全屏浮层被拒绝", () => {
  const out = scanAddedLines(diff(['+      <div className="fixed inset-0 z-20 bg-black/40" />']));
  assert.equal(out.length, 1);
  assert.equal(out[0].kind, "overlay");
});

test("存量（− 删除行）与上下文行不被检查", () => {
  // `-` 删除行即使含 tc-btn 也不算「新增」；空串 / 非 + 开头行不命中。
  const out = scanAddedLines(['-      <button className="tc-btn">旧</button>', "   <div>上下文</div>"].join("\n"));
  assert.equal(out.length, 0);
});

test("干净的新增行放行", () => {
  const out = scanAddedLines(
    diff([
      "+      <Button onClick={save}>保存</Button>",
      '+      <Modal opened={open} onClose={close} title="标题" />',
    ]),
  );
  assert.equal(out.length, 0);
});

test("同形非违规 token 不误伤（tc-icon-btn / 普通 fixed 定位）", () => {
  const out = scanAddedLines(
    diff([
      '+      <button className="tc-icon-btn" />', // 手写按钮家族但不在四类清单内 → 不拦
      '+      <div className="fixed inset-x-0 bottom-0" />', // 非 inset-0 → 不拦
    ]),
  );
  assert.equal(out.length, 0);
});

test("改写既有 tc-* 控制行（删除同 token）不按净新增拦截", () => {
  const diff = [
    "diff --git a/web/src/pages/Foo.tsx b/web/src/pages/Foo.tsx",
    "--- a/web/src/pages/Foo.tsx",
    "+++ b/web/src/pages/Foo.tsx",
    "@@ -10,1 +10,1 @@",
    '-      <button className="tc-btn" onClick={save}>保存</button>',
    '+      <button className="tc-btn min-h-[44px] sm:min-h-0" onClick={save}>保存</button>',
  ].join("\n");
  assert.equal(scanAddedLines(diff).length, 0);
});

test("同一文件净新增第二个手写控件仍被拦截", () => {
  const diff = [
    "diff --git a/web/src/pages/Foo.tsx b/web/src/pages/Foo.tsx",
    "--- a/web/src/pages/Foo.tsx",
    "+++ b/web/src/pages/Foo.tsx",
    "@@ -10,1 +10,3 @@",
    '-      <button className="tc-btn">旧</button>',
    '+      <button className="tc-btn">旧</button>',
    '+      <button className="tc-btn">新</button>',
  ].join("\n");
  const out = scanAddedLines(diff);
  assert.equal(out.length, 1);
});

test("跨 hunk / 多文件都能正确归位行号与文件名", () => {
  const multi = [
    "diff --git a/web/src/a.tsx b/web/src/a.tsx",
    "--- a/web/src/a.tsx",
    "+++ b/web/src/a.tsx",
    hunk(5),
    '+      <button className="tc-btn">x</button>',
    "diff --git a/web/src/b.tsx b/web/src/b.tsx",
    "--- a/web/src/b.tsx",
    "+++ b/web/src/b.tsx",
    hunk(100),
    '+      <div className="fixed inset-0" />',
  ].join("\n");
  const out = scanAddedLines(multi);
  assert.equal(out.length, 2);
  assert.deepEqual(
    out.map((v) => [v.file, v.line, v.kind]),
    [
      ["web/src/a.tsx", 5, "tc"],
      ["web/src/b.tsx", 100, "overlay"],
    ],
  );
});

test("CI 环境无法解析 base 时 fail-closed（不再静默跳过）", () => {
  const tmp = mkdtempSync(join(tmpdir(), "design-gates-ci-"));
  try {
    const script = fileURLToPath(new URL("./check-design-gates.mjs", import.meta.url));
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

function diffFor(filePath, newFileLines) {
  return [
    `diff --git a/${filePath} b/${filePath}`,
    `--- a/${filePath}`,
    `+++ b/${filePath}`,
    hunk(20),
    ...newFileLines,
  ].join("\n");
}

test("#1956 禁止业务 CSS 新增 !important，但豁免 prefers-reduced-motion 规则", () => {
  const bad = scanAddedLines(diffFor("web/src/styles.css", ["+  padding-top: 4px !important;"]));
  assert.equal(bad.length, 1);
  assert.equal(bad[0].kind, "important");

  const allowed = scanAddedLines(
    diffFor("web/src/styles.css", [
      "+    animation-duration: 0.01ms !important;",
      "+    scroll-behavior: auto !important;",
    ]),
  );
  assert.equal(allowed.length, 0);
});

test("#1956 禁止新增 40em / 40.0625em 断点漂移，放行 48em", () => {
  const bad = scanAddedLines(
    diffFor("web/src/styles.css", [
      "+@media (max-width: 40em) {",
      "+@media (min-width: 40.0625em) and (hover: hover) {",
    ]),
  );
  assert.equal(bad.length, 2);
  assert.ok(bad.every((v) => v.kind === "breakpoint"));

  const ok = scanAddedLines(
    diffFor("web/src/styles.css", [
      "+@media (max-width: 48em) {",
      "+@media (min-width: 48.0625em) and (hover: hover) {",
    ]),
  );
  assert.equal(ok.length, 0);
});

test("#1956 禁止业务页新增裸 <Table> 或绕过 TcDataTable 的裸 <DataTable>", () => {
  const bad = scanAddedLines(
    diffFor("web/src/pages/Demo.tsx", ["+      <Table striped>", "+      <DataTable<Row> records={rows} />"]),
  );
  assert.deepEqual(
    bad.map((v) => v.kind),
    ["raw-table", "raw-datatable"],
  );

  const allowed = scanAddedLines(
    diffFor("web/src/components/TcDataTable.tsx", ["+      <DataTable<T> records={rows} />"]),
  );
  assert.equal(allowed.length, 0);
});

test("#1956 禁止业务文件新增裸 fetch()，豁免 api/auth/bootstrap/rum 与单测", () => {
  const bad = scanAddedLines(diffFor("web/src/lib/custom.ts", ['+  const res = await fetch("/api/foo");']));
  assert.equal(bad.length, 1);
  assert.equal(bad[0].kind, "raw-fetch");

  const allowedAuth = scanAddedLines(diffFor("web/src/lib/auth.ts", ['+  const res = await fetch("/api/auth");']));
  assert.equal(allowedAuth.length, 0);

  const allowedMethod = scanAddedLines(
    diffFor("web/src/lib/custom.ts", ["+  const res = await apiFetch('/api/foo');", "+  async fetch(id: string) {"]),
  );
  assert.equal(allowedMethod.length, 0);

  const cssWildcard = scanAddedLines(diffFor("web/src/styles.css", ["+  * { color: red !important; }"]));
  assert.equal(cssWildcard.length, 1);
  assert.equal(cssWildcard[0].kind, "important");
});
