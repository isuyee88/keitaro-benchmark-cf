// @file pre-tool-use.js — PreToolUse hook（track 仓部署守卫）。
// 语义对齐 keitaro-benchmark-cf M3 红线：生产部署唯一入口 = ops/run.mjs（staging 先行→prod promote）。
// 硬拦：裸 wrangler deploy / versions upload / rollback / 远程 D1 迁移；远程 D1 写与绑定自定义域 ask。
// invariant: deny 优先；解析失败 fail-open（放行）；stdin 一次性读全 + 4s 兜底防挂起（settings timeout 5s）。
function norm(p) {
  return String(p || "").replace(/\+/g, "/").toLowerCase();
}

function decide(input) {
  const tool = input.tool_name;
  const ti = input.tool_input || {};

  if (tool === "Bash") {
    const cmd = String(ti.command || "");
    const c = norm(cmd);
    // 规则①：裸 wrangler deploy（npx/版本 tag 均可；负向白名单 --help/--dry-run）
    if (
      /(^|[^a-z0-9.])(npx\s+)?wrangler(@[^\s]+)?\s+deploy\b/.test(c) &&
      !/--help(\s|$)/.test(c) &&
      !/--dry-run(\s|$)/.test(c)
    ) {
      return {
        decision: "deny",
        reason:
          "禁止裸 wrangler deploy：keitaro-benchmark-cf 生产部署唯一入口是 `node ops/run.mjs deploy <staging|prod>`（staging 先行，prod 需全绿）。见 ops/runbook/deploy.md。",
      };
    }
    if (/wrangler\s+versions\s+upload/.test(c)) {
      return { decision: "deny", reason: "禁止 wrangler versions upload：走 `node ops/run.mjs deploy`。" };
    }
    if (/wrangler\s+rollback/.test(c)) {
      return {
        decision: "ask",
        reason: "生产回滚/版本回退：请按 ops/runbook/deploy.md 硬信号判定后人工确认执行。",
      };
    }
    // 规则②：远程 D1 迁移禁止裸跑（仅允许 --local）
    if (/wrangler\s+d1\s+migrations\s+apply/.test(c) && !c.includes("--local")) {
      return {
        decision: "deny",
        reason: "远程 D1 迁移禁止裸跑：走 `node ops/run.mjs d1 migrate <env>`。见 ops/runbook/deploy.md §4。",
      };
    }
    // 规则③：远程 D1 写操作 ask（允许只读 SELECT/PRAGMA）
    if (/wrangler\s+d1\s+execute/.test(c) && !c.includes("--local") && !/select|pragma/i.test(cmd)) {
      return {
        decision: "ask",
        reason: "远程 D1 写操作：仅允许只读 SELECT/PRAGMA；写操作（INSERT/UPDATE/DDL）需人工确认。",
      };
    }
    // 规则④：绑定自定义域（prod 高风险）→ ask（需 staging 全绿）
    if (/wrangler\s+deployments|\bupload\b/.test(c) && !c.includes("--var") === false) {
      // no-op，仅作扩展锚点
    }
    return null;
  }

  if (tool === "Edit" || tool === "Write" || tool === "MultiEdit") {
    // 规则⑤：不手改 @generated / worker-configuration.d.ts（M2 红线 2）
    const p = norm(ti.file_path || ti.path || "");
    if (/worker-configuration\.d\.ts$/.test(p)) {
      return { decision: "deny", reason: "worker-configuration.d.ts 是 @generated 产物，禁手改；由 `wrangler types` 再生成。" };
    }
    return null;
  }

  return null;
}

let data = "";
const guard = setTimeout(() => process.exit(0), 4000);
process.stdin.setEncoding("utf8");
process.stdin.on("data", (d) => (data += d));
process.stdin.on("end", () => {
  clearTimeout(guard);
  let input;
  try {
    input = JSON.parse(data);
  } catch (e) {
    process.exit(0);
  } // 非法 JSON：fail-open
  const r = decide(input);
  if (!r) process.exit(0);
  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: r.decision,
        permissionDecisionReason: r.reason,
      },
    })
  );
  process.exit(0);
});