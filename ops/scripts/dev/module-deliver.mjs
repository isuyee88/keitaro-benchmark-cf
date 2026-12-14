#!/usr/bin/env node
/**
 * module-deliver.mjs —— 模块交付循环工具（#753/#719 效率工具化）。
 *
 * 为什么存在：每推进一个模块都要重复执行「建 worktree → junction → 校验 → 提交 → PR →
 * 等 CI → 甄别阻塞门禁 vs 非阻塞 flake → 合并 → 关票」。已重复 17 次，且反复踩同样的坑。
 * 本脚本把该循环固化为一条命令，并内置 4 类历史踩坑的防护：
 *   1) 校验必须跑 tsc 根 + tsconfig.web.json 双配置（只跑根会漏 number|undefined 索引错误）
 *   2) 校验必须跑全仓 eslint + prettier --check（只查单文件会漏格式门禁）
 *   3) worktree 基线若落后 origin，diff 会出现无关文件的「假删除」→ 自动检测并提示 rebase
 *   4) CI 判定区分 4 个阻塞门禁（quality/unit/qa/cloudflare）与 3 个非阻塞（e2e/perf/codex）
 *
 * 用法：
 *   node ops/scripts/dev/module-deliver.mjs setup   --branch <b> --dir <path> [--base origin/main]
 *   node ops/scripts/dev/module-deliver.mjs verify  --dir <path>
 *   node ops/scripts/dev/module-deliver.mjs baseline --dir <path>
 *   node ops/scripts/dev/module-deliver.mjs pr      --dir <path> --branch <b> --title <t> --body <file>
 *   node ops/scripts/dev/module-deliver.mjs ci      --pr <n> [--wait <sec>]
 *   node ops/scripts/dev/module-deliver.mjs merge   --pr <n> [--force-nonblocking]
 *   node ops/scripts/dev/module-deliver.mjs issue   --title <t> [--body <file>] [--labels a,b]
 *
 * 退出码：0 成功；1 失败；2 前置不满足（如阻塞门禁红）。
 */
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, symlinkSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";

import { appendEvent } from "./agent-inbox.mjs";
import { REQUIRED_GATES, autoMergeStrategy, classifyChecks, requiredReady } from "./delivery-gates.mjs";
import { buildGhEnv } from "./net-env.mjs";
import { appendSessionRoute, currentSessionId } from "./session-routes.mjs";

/** 跨平台同步等待：Windows 没有可靠的 `sleep`，用 Atomics.wait。 */
function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function run(cmd, args, cwd, { allowFail = false, quiet = false, env = process.env, retries = 0, timeout = 0 } = {}) {
  // 绝不用 shell:true —— Windows 下它把参数直接拼进命令行且不做转义，
  // 含空格的 -m/-title 会被拆成多个路径参数（dogfooding 实测：
  // `git commit -m "含 空格 的标题"` → "pathspec '空格' did not match any file(s)"）。
  // 需要 node 生态的 .cmd 时显式补后缀。
  const isWin = process.platform === "win32";
  const realCmd = isWin && (cmd === "npm" || cmd === "npx") ? `${cmd}.cmd` : cmd;
  let last = { code: 1, out: "" };
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    const r = spawnSync(realCmd, args, {
      cwd,
      encoding: "utf8",
      shell: false,
      env,
      timeout: timeout > 0 ? timeout : undefined,
      stdio: quiet ? "pipe" : ["ignore", "pipe", "pipe"],
    });
    last = { code: r.status ?? 1, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
    if (last.code === 0 || attempt === retries) break;
    sleepSync(500 * 2 ** attempt);
  }
  if (last.code !== 0 && !allowFail) {
    console.error(`\n[FAIL] ${cmd} ${args.join(" ")}\n${last.out.slice(-3000)}`);
    process.exit(1);
  }
  return last;
}

/** 所有 GitHub CLI 调用统一走代理 + 3 次退避；避免 TLS timeout 被误判成“命令失败”。 */
function runGh(args, cwd = REPO, options = {}) {
  return run("gh", args, cwd, {
    ...options,
    env: buildGhEnv(process.env),
    retries: options.retries ?? 3,
    timeout: options.timeout ?? 30_000,
  });
}

/** 解析当前仓库的 tsc 入口：TS7 native / TS6 typescript6 / TS5 lib/tsc.js 三种布局。 */
function resolveTsc(dir) {
  const candidates = [
    resolve(dir, "node_modules/@typescript/native/bin/tsc"),
    resolve(dir, "node_modules/typescript/bin/tsc6"),
    resolve(dir, "node_modules/typescript/lib/tsc.js"),
  ];
  const found = candidates.find((candidate) => existsSync(candidate));
  if (!found) throw new Error("未找到 tsc 入口（@typescript/native / typescript6 / typescript）");
  return found;
}

function arg(name, fallback = "") {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const REPO = resolve(import.meta.dirname, "../../..");

/**
 * 走 gh-git.mjs 统一传输入口（HTTPS+HTTP/1.1+socks5 主通道，SSH over 443 兜底）。
 *
 * 教训：直接 `git push/fetch` 在本机会反复 `OpenSSL SSL_read: unexpected eof` /
 * `TLS handshake timeout`，而仓库早有受测脚本能稳定连通。所有需要网络的 git 子命令
 * 一律经它，避免再次误判为「网络不行」而放弃推送。
 */
function gitNet(subcmd, args, cwd = REPO) {
  const r = spawnSync(process.execPath, [resolve(REPO, "ops/scripts/dev/gh-git.mjs"), subcmd, ...args], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  return { code: r.status ?? 1, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
}

/** 1) 建 worktree + junction node_modules（Windows 下避免重装依赖）。 */
function setup() {
  const branch = arg("branch");
  const dir = arg("dir");
  const base = arg("base", "origin/main");
  if (!branch || !dir) throw new Error("setup 需要 --branch 与 --dir");
  const target = resolve(REPO, "..", dir);
  gitNet("fetch", ["origin", "main"]);
  if (!existsSync(target)) {
    run("git", ["worktree", "add", "-b", branch, target, base], REPO);
    console.log(`[ok] worktree ${target} <- ${base}`);
  } else {
    console.log(`[skip] worktree 已存在 ${target}`);
  }
  const nm = resolve(target, "node_modules");
  if (!existsSync(nm)) {
    try {
      symlinkSync(resolve(REPO, "node_modules"), nm, "junction");
      console.log("[ok] node_modules junction");
    } catch (e) {
      console.warn(`[warn] junction 失败，需手动 npm ci: ${e.message}`);
    }
  }
}

/** 3) 基线检查：worktree 是否落后 origin（防「假删除」diff）；--rebase 时在干净树自动 rebase。 */
function baseline() {
  const dir = arg("dir", REPO);
  const wantRebase = process.argv.includes("--rebase") || process.env.AUTOPILOT_REBASE === "1";
  const fetched = gitNet("fetch", ["origin", "main"], dir);
  if (fetched.code !== 0) {
    console.error(`[FAIL] fetch origin/main 失败\n${fetched.out.slice(-800)}`);
    process.exit(2);
  }
  // 以 FETCH_HEAD 为准：gh-git 走 SSH-443 兜底时可能不更新 refs/remotes/origin/main，
  // 只看 origin/main 会把「实际落后」误判成「最新」（2026-12-06 实测，PR #1047 因此基于旧 main）。
  const fetchedHead = run("git", ["rev-parse", "--verify", "FETCH_HEAD"], dir, { allowFail: true }).out.trim();
  const remoteRef = /^[a-f0-9]{40}$/.test(fetchedHead) ? fetchedHead : "origin/main";
  const behind = run("git", ["rev-list", "--count", `HEAD..${remoteRef}`], dir, { allowFail: true });
  const n = Number(behind.out.trim() || "0");
  if (n === 0) {
    console.log(`[ok] 基线为最新 origin/main（${remoteRef === "origin/main" ? "origin/main" : "FETCH_HEAD"}）`);
    return;
  }
  if (!wantRebase) {
    console.log(`[warn] 落后 origin/main ${n} 个提交 —— diff 会出现无关文件「假删除」，请先 rebase`);
    process.exit(2);
  }
  const dirty = run("git", ["status", "--porcelain"], dir, { allowFail: true }).out.trim();
  if (dirty) {
    console.error(`[FAIL] 工作树不干净，拒绝自动 rebase：\n${dirty.slice(0, 1200)}`);
    process.exit(2);
  }
  console.log(`[..] 落后 origin/main ${n} 个提交，自动 rebase...`);
  const rebased = run("git", ["rebase", remoteRef], dir, { allowFail: true });
  if (rebased.code !== 0) {
    const conflicts = run("git", ["diff", "--name-only", "--diff-filter=U"], dir, { allowFail: true }).out.trim();
    console.error(`[FAIL] rebase 冲突，已停止（未自动解决）\n${conflicts || rebased.out.slice(-800)}`);
    process.exit(2);
  }
  console.log("[ok] 已 rebase 到 origin/main");
}

/** 2) 全量校验（双 tsc + 全仓 eslint + prettier），杜绝「只跑单文件」漏检。 */
function verify() {
  const dir = arg("dir", REPO);
  // 用 node 直接调工具的 JS 入口，而不是 npx：
  //   - Windows 下 npx 是 .cmd，spawnSync 在 shell:false 时无法直接执行；
  //   - 而 shell:true 会把含空格的参数拆开（曾导致路径参数报错）。
  // 三者都是纯 JS 入口，跨 Windows / WSL / Linux 行为一致。
  const tsc = resolveTsc(dir);
  const steps = [
    ["tsc root", process.execPath, [tsc, "--noEmit"]],
    ["tsc web", process.execPath, [tsc, "-p", "tsconfig.web.json", "--noEmit"]],
    ["eslint", process.execPath, [resolve(dir, "node_modules/eslint/bin/eslint.js"), "."]],
    ["prettier", process.execPath, [resolve(dir, "node_modules/prettier/bin/prettier.cjs"), "--check", "."]],
  ];
  for (const [label, cmd, args] of steps) {
    process.stdout.write(`[..] ${label}`);
    const r = run(cmd, args, dir, { allowFail: true, quiet: true });
    if (r.code !== 0) {
      // eslint 只要 0 error 即通过（warning 是存量棘轮），prettier 必须全绿
      if (label === "eslint") {
        const errors = /(\d+)\s+errors?/.exec(r.out);
        if (errors && Number(errors[1]) === 0) {
          console.log(` ok (0 error)`);
          continue;
        }
      }
      console.error(`\n[FAIL] ${label}\n${r.out.slice(-3000)}`);
      process.exit(1);
    }
    console.log(" ok");
  }
  console.log("[ok] 全部校验通过");
}

/** 4) 提交 + push + 建 PR。 */
function pr() {
  const dir = arg("dir", REPO);
  const branch = arg("branch");
  const title = arg("title");
  const body = arg("body");
  if (!branch || !title) throw new Error("pr 需要 --branch 与 --title");

  // 0) 确保在目标分支上。dogfooding 发现：此前只传 --branch 却从不切换，
  //    会在 main 上直接 commit（危险），必须显式创建/切换。
  const current = run("git", ["branch", "--show-current"], dir, { allowFail: true }).out.trim();
  if (current !== branch) {
    const exists = run("git", ["rev-parse", "--verify", `refs/heads/${branch}`], dir, { allowFail: true }).code === 0;
    if (!exists) {
      run("git", ["checkout", "-b", branch], dir);
      console.log(`[ok] 新建分支 ${branch}`);
    } else {
      run("git", ["checkout", branch], dir);
      console.log(`[i] 切换到已有分支 ${branch}`);
    }
  }

  run("git", ["add", "-A"], dir);
  const st = run("git", ["status", "--porcelain"], dir, { allowFail: true });
  if (st.out.trim()) {
    // 不能吞掉 commit 失败：pre-commit hook（lint-staged/prettier）失败时若继续推送，
    // 会推上一个「没有本次改动」的分支并开出误导性的 PR。
    const commit = run("git", ["commit", "-m", title], dir, { allowFail: true, quiet: true });
    if (commit.code !== 0) {
      console.error("[FAIL] git commit 失败（常见原因：pre-commit 格式/lint 未过）\n" + commit.out.slice(-1500));
      process.exit(1);
    }
    console.log("[ok] 已提交");
  } else {
    console.log("[i] 无待提交改动");
  }

  const pushed = gitNet("push", ["-u", "origin", branch], dir);
  if (pushed.code !== 0) {
    console.error("[FAIL] push 失败（网络/权限）\n" + pushed.out.slice(-800));
    process.exit(1);
  }

  const ghArgs = ["pr", "create", "--base", "main", "--head", branch, "--title", title];
  if (body) ghArgs.push("--body-file", body);
  const r = runGh(ghArgs, dir, { allowFail: true });
  const url = (/(https:\/\/github\.com\/\S+\/pull\/\d+)/.exec(r.out) || [])[1];
  if (!url) {
    console.error("[FAIL] PR 创建失败\n" + r.out.slice(-800));
    process.exit(1);
  }
  console.log(`[ok] PR ${url}`);
  // 会话路由：记录 PR → 发起会话（bridge 按 pr/sha/branch 精确回传 CI/部署结果）。
  const prNum = Number((/\/pull\/(\d+)/.exec(url) || [])[1]);
  const headSha = run("git", ["rev-parse", "HEAD"], dir, { allowFail: true }).out.trim();
  if (prNum) appendSessionRoute(dir, { kind: "pr", branch, pr: prNum, sha: headSha, title });
}

/** 5) CI 判定：只把 4 个阻塞门禁当门禁；e2e/perf/codex 为已知非阻塞。 */
function ci() {
  const prNum = arg("pr");
  const wait = Number(arg("wait", "0"));
  if (!prNum) throw new Error("ci 需要 --pr");
  const repo = "isuyee88/keitaro-benchmark-cf";
  const deadline = Date.now() + wait * 1000;
  for (;;) {
    const r = runGh(["pr", "view", prNum, "--repo", repo, "--json", "state,mergeable,statusCheckRollup"], REPO, {
      allowFail: true,
      quiet: true,
    });
    let j;
    try {
      j = JSON.parse(r.out);
    } catch {
      console.error(`[FAIL] 无法解析 PR 状态\n${r.out.slice(-800)}`);
      process.exit(1);
    }
    const state = classifyChecks(j.statusCheckRollup || []);
    const running = state.rows.filter((c) => !c.conclusion || /IN_PROGRESS|QUEUED|PENDING|WAITING/.test(c.conclusion));
    const ready = requiredReady(j.statusCheckRollup || []);
    const missing = REQUIRED_GATES.filter((gate) => !state.rows.some((row) => row.gate === gate));
    console.log(
      `[ci] ${j.state} mergeable=${j.mergeable} checks=${state.rows.length} running=${running.length} ` +
        `requiredReady=${ready} blockingFail=${state.blockingFail.length} nonBlockingFail=${state.nonBlockingFail.length}` +
        (missing.length ? ` missingRequired=${missing.join(",")}` : ""),
    );
    if (state.blockingFail.length) {
      console.error(`[FAIL] 阻塞门禁红：${state.blockingFail.map((c) => c.name).join(", ")}`);
      process.exit(2);
    }
    if (ready && !running.length) {
      console.log(
        "[ok] 阻塞门禁全绿" +
          (state.nonBlockingFail.length ? `（非阻塞：${state.nonBlockingFail.map((c) => c.name).join(", ")}）` : ""),
      );
      return;
    }
    if (Date.now() > deadline) {
      console.log(`[i] 仍在运行（${running.map((c) => c.name).join(", ") || "required 未全部出现"}），未超阻塞判定`);
      process.exit(2);
    }
    sleepSync(10_000);
  }
}

/** 6) 合并（仅在无阻塞失败时；若分支落后 main 则先 update-branch 保证 head tree 与 main 一致）。 */
function recordMergedRoute(prNum) {
  const r = runGh(
    ["pr", "view", String(prNum), "--repo", "isuyee88/keitaro-benchmark-cf", "--json", "mergeCommit"],
    REPO,
    { allowFail: true, quiet: true },
  );
  try {
    const oid = JSON.parse(r.out)?.mergeCommit?.oid;
    if (oid) appendSessionRoute(REPO, { kind: "merged", pr: Number(prNum), mergeSha: oid });
  } catch {
    /* routing record is best-effort */
  }
}

function merge() {
  const prNum = arg("pr");
  if (!prNum) throw new Error("merge 需要 --pr");
  const stateOut = runGh(
    [
      "pr",
      "view",
      prNum,
      "--repo",
      "isuyee88/keitaro-benchmark-cf",
      "--json",
      "mergeStateStatus",
      "--jq",
      ".mergeStateStatus",
    ],
    REPO,
    { allowFail: true, quiet: true },
  );
  if (stateOut.code === 0 && stateOut.out.trim() === "BEHIND") {
    console.log(`[merge] PR #${prNum} behind main, updating branch before merge...`);
    runGh(["pr", "update-branch", prNum, "--repo", "isuyee88/keitaro-benchmark-cf"], REPO, {
      allowFail: true,
    });
  }
  runGh(["pr", "merge", prNum, "--repo", "isuyee88/keitaro-benchmark-cf", "--merge", "--delete-branch=false"], REPO);
  console.log(`[ok] PR #${prNum} merged`);
  recordMergedRoute(prNum);
}

/**
 * 7) merge-when-ready —— 交付的「阻塞门禁绿→直接合并」兜底。
 * GitHub 在「非 required 检查 red」时也会拒绝 arm auto-merge（enablePullRequestAutoMerge unstable）。
 * 本命令轮询直到 4 个阻塞门禁（quality/unit/ops/qa/cloudflare）全部绿且不再运行，然后直接合并；
 * 非阻塞（e2e/perf/codex）失败或仍在跑不影响合并（与仓库「e2e 非阻塞」契约一致）。
 * 用法：module-deliver.mjs merge-when-ready --pr <n> [--wait <秒，默认 1200>] [--early]
 *   --early：lint/unit/cloudflare 阻塞门禁全绿且无阻塞 running 即合并，不等慢速非阻塞 e2e 结束（治 flaky e2e 卡合并）。
 */
function mergeWhenReady() {
  const prNum = arg("pr");
  const wait = Number(arg("wait", "1200"));
  const early = process.argv.includes("--early");
  if (!prNum) throw new Error("merge-when-ready 需要 --pr");
  const repo = "isuyee88/keitaro-benchmark-cf";
  const deadline = Date.now() + wait * 1000;
  for (;;) {
    const r = runGh(["pr", "view", prNum, "--repo", repo, "--json", "state,mergeable,statusCheckRollup"], REPO, {
      allowFail: true,
      quiet: true,
    });
    let j;
    try {
      j = JSON.parse(r.out);
    } catch {
      console.error(`[merge-when-ready] 无法解析 PR 状态\n${r.out.slice(-800)}`);
      process.exit(1);
    }
    const state = classifyChecks(j.statusCheckRollup || []);
    const running = state.rows.filter((c) => !c.conclusion || /IN_PROGRESS|QUEUED|PENDING|WAITING/.test(c.conclusion));
    const ready = requiredReady(j.statusCheckRollup || []);
    const earlyReady = early && ready;
    const missing = REQUIRED_GATES.filter((gate) => !state.rows.some((row) => row.gate === gate));
    console.log(
      `[merge-when-ready] #${prNum} state=${j.state} mergeable=${j.mergeable} running=${running.length} ` +
        `requiredReady=${ready} blockingFail=${state.blockingFail.length} nonBlockingFail=${state.nonBlockingFail.length}` +
        (early ? ` earlyReady=${earlyReady}` : "") +
        (missing.length ? ` missingRequired=${missing.join(",")}` : ""),
    );
    if (state.blockingFail.length) {
      const message = `阻塞门禁红：${state.blockingFail.map((c) => c.name).join(", ")}`;
      console.error(`[merge-when-ready] ${message}`);
      notifyLocalWebhook({ stage: "merge-when-ready", pr: Number(prNum), ok: false, error: message });
      process.exit(2);
    }
    // --early：required 全绿即合并，不等非阻塞 e2e；默认要求所有 check 都结束。
    if (earlyReady || (ready && !running.length)) {
      console.log(
        `[merge-when-ready] ok 阻塞门禁全绿` +
          (early && earlyReady ? "（--early 提前合并，不等非阻塞 e2e）" : "") +
          (state.nonBlockingFail.length
            ? `（非阻塞失败：${state.nonBlockingFail.map((c) => c.name).join(", ")}，仍按契约合并）`
            : ""),
      );
      merge();
      notifyLocalWebhook({
        stage: "merge-when-ready",
        pr: Number(prNum),
        ok: true,
        summary: "required gates green, merged",
      });
      return;
    }
    if (Date.now() > deadline) {
      const message = `未在 ${wait}s 内等到 required 门禁全绿（仍在跑: ${running.map((c) => c.name).join(", ") || "required 未全部出现"}）`;
      console.error(`[merge-when-ready] ${message}`);
      notifyLocalWebhook({ stage: "merge-when-ready", pr: Number(prNum), ok: false, error: message });
      process.exit(3);
    }
    sleepSync(10_000);
  }
}

/**
 * autopilot —— 一条命令跑完「可选单测 → 本地校验 → 提交 → 推送 → 开 PR →（等待或 --no-wait 异步自动合并）→ 落收据」。
 *
 * 零等待模式（--no-wait，配合 --auto-merge）：
 *   1) 先在本地跑 --tests（如有）与 verify（双 tsc + eslint + prettier）；
 *      若失败，立即向本地 webhook-receiver（POST http://127.0.0.1:8788/local）推送失败事件并 exit 1；
 *   2) 若通过，提交推送建 PR 并启用 GitHub auto-merge（--auto-merge），**不等待 CI，秒级退出 0**；
 *      后续 CI / 合并 / Cloudflare 部署结果由 GitHub Webhook 自动推入 .webhook-events.jsonl。
 *
 * 用法：
 *   node ops/scripts/dev/module-deliver.mjs autopilot --branch <b> --title <t> --body <file> \
 *        [--dir <path>] [--tests a.test.ts,b.test.ts] [--no-wait] [--auto-merge] [--merge] [--wait 900]
 */
function notifyLocalWebhook(payload) {
  // 先写耐久收件箱：receiver 不在时也不丢事件；HTTP 只是“唤醒”通道。
  const routedPayload = { ...payload, sessionId: payload.sessionId ?? currentSessionId() };
  try {
    appendEvent(
      {
        source: "local",
        project: "track",
        kind: payload.stage ?? "local",
        ...routedPayload,
        at: new Date().toISOString(),
      },
      REPO,
    );
  } catch (error) {
    console.warn(`[autopilot] inbox append 失败：${error instanceof Error ? error.message : String(error)}`);
  }
  const url = process.env.LOCAL_WEBHOOK_URL || "http://127.0.0.1:8788/local";
  let secret = process.env.GITHUB_WEBHOOK_SECRET || "";
  if (!secret) {
    try {
      secret = readFileSync(resolve(homedir(), ".dsh", "github-webhook-secret.txt"), "utf8").trim();
    } catch {
      return;
    }
  }
  if (!secret) return;
  spawnSync(
    process.execPath,
    [
      "-e",
      `fetch(${JSON.stringify(url)},{method:"POST",headers:{"content-type":"application/json","x-local-token":${JSON.stringify(secret)}},body:${JSON.stringify(JSON.stringify(routedPayload))}}).catch(()=>{})`,
    ],
    { cwd: REPO, encoding: "utf8", timeout: 4000, stdio: "ignore" },
  );
}

/**
 * main 是否受分支保护。
 *
 * 2026-12-06 实测：未受保护时 GitHub auto-merge 会在 CI 还没跑完就合并
 * （PR #1040 在 detect changes 红、阻塞门禁全部 SKIPPED 时仍被合并）。
 */
function branchProtected() {
  const r = runGh(
    ["api", "repos/isuyee88/keitaro-benchmark-cf/branches/main/protection", "--jq", ".required_status_checks"],
    REPO,
    { allowFail: true, quiet: true, retries: 1 },
  );
  if (r.code !== 0) return false;
  const text = r.out.trim();
  return text.length > 0 && text !== "null";
}

function runLocalTests(dir, rawTests) {
  const files = rawTests
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (files.length === 0) return { ok: true, out: "" };
  const mjs = files.filter((f) => /\.mjs$/.test(f));
  const vitest = files.filter((f) => !/\.mjs$/.test(f));
  if (vitest.length > 0) {
    const r = run(process.execPath, [resolve(dir, "node_modules/vitest/vitest.mjs"), "run", ...vitest], dir, {
      allowFail: true,
      quiet: true,
    });
    if (r.code !== 0) return { ok: false, out: r.out };
  }
  if (mjs.length > 0) {
    const r = run(process.execPath, ["--test", ...mjs], dir, { allowFail: true, quiet: true });
    if (r.code !== 0) return { ok: false, out: r.out };
  }
  return { ok: true, out: "" };
}

function autopilot() {
  const dir = resolve(arg("dir", "."));
  const branch = arg("branch");
  const title = arg("title");
  const body = arg("body");
  const testsArg = arg("tests");
  const wantMerge = process.argv.includes("--merge");
  const autoMerge = process.argv.includes("--auto-merge");
  const noWait = process.argv.includes("--no-wait");
  const wait = arg("wait", "900");
  const receiptPath = resolve(dir, arg("receipt", ".autopilot-receipts.jsonl"));
  if (!branch || !title) throw new Error("autopilot 需要 --branch 与 --title");

  const self = (args) => {
    const r = spawnSync(process.execPath, [resolve(REPO, "ops/scripts/dev/module-deliver.mjs"), ...args], {
      cwd: dir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { code: r.status ?? 1, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
  };

  const receipt = {
    at: new Date().toISOString(),
    dir,
    branch,
    title,
    sessionId: currentSessionId(),
    sha: run("git", ["rev-parse", "HEAD"], dir, { allowFail: true }).out.trim() || null,
    steps: {},
    pr: null,
    ciBlockingFail: null,
    ciNonBlockingFail: null,
    merged: false,
  };

  const fail = (stepName, msg, code = 1) => {
    receipt.outcome = "failed-at:" + stepName;
    receipt.reason = msg;
    writeReceipt(receiptPath, receipt);
    notifyLocalWebhook({
      stage: stepName,
      branch,
      title,
      pr: receipt.pr,
      sha: receipt.sha,
      ok: false,
      error: msg.slice(-400),
    });
    console.error(`[autopilot] ✗ ${stepName}: ${msg}`);
    console.error(`[autopilot] receipt -> ${receiptPath}`);
    process.exit(code);
  };

  // 成功也本地回推：让主会话 / job-ledger 无需轮询也能立刻感知“哪个分支 / PR / 结果”。
  const ok = (outcome) => {
    receipt.outcome = outcome;
    writeReceipt(receiptPath, receipt);
    notifyLocalWebhook({
      stage: outcome,
      branch,
      title,
      pr: receipt.pr,
      sha: receipt.sha,
      ok: true,
      summary: `PR #${receipt.pr} ${outcome}`,
      error: undefined,
    });
    console.log(`[autopilot] ✓ ${outcome} PR #${receipt.pr}`);
    console.log(`[autopilot] receipt -> ${receiptPath}`);
  };

  // 0) 先落盘未提交改动（2026-12-10 修）：autopilot 允许从**脏工作树**启动，
  //    而 baseline --rebase 要求干净树。此前顺序是「baseline → commit」，
  //    于是任何未提交改动都会被误报成「落后 origin/main 或 rebase 冲突」。
  const dirty0 = run("git", ["status", "--porcelain"], dir, { allowFail: true }).out.trim();
  if (dirty0) {
    run("git", ["add", "-A"], dir, { allowFail: true });
    const pre = run("git", ["commit", "-m", title], dir, { allowFail: true, quiet: true });
    receipt.steps.preCommit = pre.code === 0 ? "ok" : "fail";
    const still = run("git", ["status", "--porcelain"], dir, { allowFail: true }).out.trim();
    if (still) {
      fail("preCommit", "工作树仍有未提交改动（pre-commit 钩子失败？）：\n" + still.slice(0, 600), 1);
    }
    console.log("[autopilot] 已把未提交改动落盘为一个提交");
  } else {
    receipt.steps.preCommit = "clean";
  }

  // 1) 基线：worktree 落后 origin 会产生「假删除」diff；干净树自动 rebase。
  const b = self(["baseline", "--dir", dir, "--rebase"]);
  receipt.steps.baseline = b.code === 0 ? "ok" : "fail";
  if (b.code !== 0) fail("baseline", "落后 origin/main 或 rebase 冲突，请先处理", 2);

  // 2) 可选本地单测/模块测试
  if (testsArg) {
    const t = runLocalTests(dir, testsArg);
    receipt.steps.tests = t.ok ? "ok" : "fail";
    if (!t.ok) fail("tests", t.out.slice(-800) || "本地测试失败", 1);
  }

  // 3) 本地全量校验（双 tsc + 全仓 eslint + prettier）
  const v = self(["verify", "--dir", dir]);
  receipt.steps.verify = v.code === 0 ? "ok" : "fail";
  if (v.code !== 0) fail("verify", v.out.slice(-800) || "本地校验失败（详见上方输出）", 1);

  // 4) 提交 + 推送 + 开 PR
  const p = self(["pr", "--dir", dir, "--branch", branch, "--title", title, ...(body ? ["--body", body] : [])]);
  receipt.steps.pr = "ok"; // 若未解析出编号，下面会立即改写为 failed 并退出
  const m = /https:\/\/github\.com\/[^\s]+\/pull\/(\d+)/.exec(p.out);
  if (!m) fail("pr", "未解析出 PR 编号：" + p.out.slice(-300), 1);
  receipt.pr = Number(m[1]);
  // 事件里的 sha 必须是**已推送的 head**（提交发生在 autopilot 启动之后），否则回传的是旧 commit。
  receipt.sha = run("git", ["rev-parse", "HEAD"], dir, { allowFail: true }).out.trim() || receipt.sha;
  console.log(`[autopilot] PR #${receipt.pr}`);
  appendSessionRoute(dir, { kind: "autopilot", branch, pr: receipt.pr, sha: receipt.sha, title });

  // 5) 零等待异步模式：能安全 arm auto-merge 就 arm，否则后台等 required 全绿再合并
  if (noWait) {
    if (autoMerge || wantMerge) {
      const strategy = autoMergeStrategy({ protected: branchProtected(), autoMergeRequested: true });
      if (strategy === "arm-auto-merge") {
        const am = runGh(
          [
            "pr",
            "merge",
            String(receipt.pr),
            "--repo",
            "isuyee88/keitaro-benchmark-cf",
            "--auto",
            "--merge",
            "--delete-branch=false",
          ],
          REPO,
          { allowFail: true, quiet: true, retries: 1 },
        );
        receipt.steps.autoMerge = am.code === 0 ? "enabled" : "skipped";
        if (am.code === 0) {
          ok("dispatched-async");
          console.log(`[autopilot] (CI/Deploy 将经 Webhook 推送)`);
          return;
        }
        console.log(`[autopilot] ⚠ auto-merge 被 GitHub 拒绝，改用 merge-when-ready --early。`);
      } else {
        receipt.steps.autoMerge = "skipped-unprotected";
        console.log(
          `[autopilot] ⚠ main 无分支保护：不 arm auto-merge（否则会在 CI 完成前合并），改用 merge-when-ready --early。`,
        );
      }
      // 后台等 required 全绿再合并，并把结果回推到 agent-inbox。
      const child = spawn(
        process.execPath,
        [
          resolve(REPO, "ops/scripts/dev/module-deliver.mjs"),
          "merge-when-ready",
          "--pr",
          String(receipt.pr),
          "--wait",
          "1200",
          "--early",
        ],
        { cwd: dir, detached: true, stdio: "ignore", env: process.env, windowsHide: true },
      );
      child.unref();
      receipt.steps.autoMergeFallback = "spawned";
    }
    ok("dispatched-async");
    console.log(`[autopilot] (CI/Deploy 将经 Webhook 推送)`);
    return;
  }

  // 6) 同步模式：等 CI，只把阻塞门禁当门禁
  const c = self(["ci", "--pr", String(receipt.pr), "--wait", wait]);
  const bf = /blockingFail=(\d+)/.exec(c.out);
  const nf = /nonBlockingFail=(\d+)/.exec(c.out);
  receipt.ciBlockingFail = bf ? Number(bf[1]) : null;
  receipt.ciNonBlockingFail = nf ? Number(nf[1]) : null;
  receipt.steps.ci = c.code === 0 ? "ok" : `pending-or-fail(${c.code})`;
  if (c.code === 2) fail("ci", "阻塞门禁红或仍在运行", 2);

  // 5) 可选合并（会触发 deploy.yml 自动上线）
  if (wantMerge) {
    const g = self(["merge", "--pr", String(receipt.pr)]);
    receipt.steps.merge = g.code === 0 ? "ok" : "fail";
    receipt.merged = g.code === 0;
    if (g.code !== 0) fail("merge", "合并失败", 1);
  }

  ok(wantMerge ? "merged" : "pr-ready");
}

/**
 * 8) 创建 GitHub Issue —— Issue 是工作状态唯一来源；供 click-slow-report --issue 等工具复用。
 *    用法：module-deliver.mjs issue --title <t> [--body <file>] [--labels a,b]
 */
function issue() {
  const title = arg("title");
  const body = arg("body");
  const labels = arg("labels");
  if (!title) throw new Error("issue 需要 --title（可选 --body <file> --labels a,b）");
  const repo = "isuyee88/keitaro-benchmark-cf";
  const ghArgs = ["issue", "create", "--repo", repo, "--title", title];
  if (body) ghArgs.push("--body-file", body);
  for (const label of labels
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)) {
    ghArgs.push("--label", label);
  }
  const r = runGh(ghArgs, REPO, { allowFail: true });
  if (r.code !== 0) {
    console.error(`[FAIL] 创建 Issue 失败\n${r.out.slice(-800)}`);
    process.exit(1);
  }
  const url = /https:\/\/github\.com\/[^\s]+\/issues\/\d+/.exec(r.out)?.[0] ?? r.out.trim();
  console.log(url);
  return url;
}

/** 追加一行 JSONL 收据：供下一轮或外部 watcher 以「拉」方式获知结果，无需公网 webhook。 */
function writeReceipt(path, receipt) {
  try {
    appendFileSync(path, JSON.stringify(receipt) + "\n", "utf8");
  } catch (e) {
    console.error("[autopilot] 收据写入失败：" + (e instanceof Error ? e.message : String(e)));
  }
}

const cmd = process.argv[2];
const table = { setup, verify, baseline, pr, ci, merge, "merge-when-ready": mergeWhenReady, autopilot, issue };
if (!table[cmd]) {
  console.error(`用法: node ops/scripts/dev/module-deliver.mjs <${Object.keys(table).join("|")}> [--flags]`);
  process.exit(1);
}
table[cmd]();
