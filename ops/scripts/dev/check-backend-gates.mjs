// check-backend-gates.mjs —— #1185 后端单一入口自动约束 audit gate（归一化）。
//
// 目的：把 AGENTS.md §1 / §3 已确立的「D1 / KV / 缓存单一入口」「管理侧 requireAdmin 全局守卫」
// 自动化为可在 CI 跑的门禁；对既有后端做 Zod 边界校验落地抽查。**只审计、报告，不自动改代码**
// （防误伤），存量发现列在报告里由人工评审收敛。
//
// 两层分级：
//   ERROR（硬不变量，命中 → exit 1 阻止）：
//     G1. D1 访问只走 src/infra/db/：非 infra 非测试的业务代码禁止直接 `.prepare/.batch/.withSession`。
//         补充现有 ESLint `no-restricted-syntax`（其只拦 `.prepare`，未拦 `.batch/.withSession`）。
//     G2. 管理侧鉴权单一挂载：/api/admin/* 必须先在 src/app.ts 经 requireAdmin 全局守卫再挂路由；
//         禁止在 app.ts 之外新增 /api/admin 路由注册（会脱离全局守卫）。
//   WARN（只报告，不阻止；人工评审收敛）：
//     W1. KV 访问绕过 src/infra/cache：直接对 KV binding 调 `.get/.put/.delete/.list`（存量名单）。
//     W2. 外部写入端点读 `req.json()` 但文件内既无 zod parse/safeParse 也无手写 parse 校验
//         （「写入宽松、读取严格」对称性风险点候选——AGENTS.md §7.1 往返契约关注点）。
//
// 异常自愈 + 主动报告（本脚本遵守）：
//   - 纯静态扫描无网络/API 调用，故不引入网络重试；文件级瞬时读错（EMFILE/ETXTBSY 等）按
//     单个文件 try/catch 跳过并记入 `unreadable`，绝不因一个文件读不到而整批崩溃。
//   - 每个 gate **独立 try/catch**：某 gate 扫描抛错 → 只把该 gate 标记 `failed`（结构化记录、
//     截断错误、计为 error），**继续审计其余 gate**，结果互不覆盖。
//   - 最终总是打印/输出全量分层结果：每个 gate 的 status/count + errors + warns + 元信息。
//   - 错误消息截断（默认 200 字符），不打印密钥/敏感信息；CLI/CI 退出码保留（0/1/2）。
//
// 用法：
//   node ops/scripts/dev/check-backend-gates.mjs
//   --strict  把 W1/W2 由「只报告」升级为「命中即 exit 1」（用于人工收敛冲刺，默认不开启）。
//   --json    输出机器可读 JSON 到 stdout（便于 CI 采集）。
//
// 直接运行时才执行 main；被 .test.mjs 引用的纯扫描函数不带副作用。
import { readFileSync, readdirSync, statSync } from "node:fs";
import { basename, join } from "node:path";

const KV_BINDINGS = ["DOMAIN_CONFIG_CACHE", "LANDING_PAGE_CACHE", "IP_DB_CACHE"];
const KV_METHODS = ["get", "put", "delete", "list", "getWithMetadata"];
const D1_DIRECT_METHODS = ["prepare", "batch", "withSession"];

// 允许直接触碰 D1 的门面文件（G1 排除区）。
//  - src/infra/db/  ：D1 唯一入口门面本体。
//  - src/lib/testing/：SQLite 测试桩。
//  - src/lib/hot-path-session.ts：infra/db 的会话实现（infra/db re-export `hotPathSession`/
//    `adminReadSession`/`parseD1Bookmark` 等，属于 facade 本体而非业务层）。
const D1_ALLOWED = [/^src\/infra\/db\//, /^src\/lib\/testing\//, /^src\/lib\/hot-path-session\.ts$/];

// 允许直接触碰 KV binding 的实现文件（W1 排除区；这些是 infra/cache 的内部实现/统一门面）。
const KV_ALLOWED = [
  /^src\/infra\/cache\//,
  /^src\/lib\/kv-store\.ts$/,
  /^src\/lib\/edge-cache\.ts$/,
  /^src\/lib\/cache\.ts$/,
  /^src\/lib\/cache-telemetry\.ts$/,
  /^src\/lib\/tiered-cache\.ts$/,
  /^src\/lib\/livecfg-cache-store\.ts$/,
];

function isTest(rel) {
  return /\.test\.[cm]?[jt]sx?$/.test(rel);
}

function isCommentLine(trimmed) {
  return trimmed.startsWith("//") || trimmed.startsWith("/*") || trimmed.startsWith("*");
}

/** 截断错误消息（防泄敏感信息、限输出体积）。 */
function truncate(message) {
  const s = String(message ?? "").trim();
  return s.length > 200 ? `${s.slice(0, 200)}…` : s;
}

/**
 * 收集 src/** 下所有 `.ts` 文件为 Map<rel, content>。
 * 异常自愈：单个文件读失败不崩整批——跳过并记入 `unreadable`，其余正常收集。
 * @param {string} rootDir
 * @returns {{files:Map<string,string>, unreadable:Array<{file:string,error:string}>}}
 */
export function collectSrcFiles(rootDir) {
  const files = new Map();
  const unreadable = [];
  const srcDir = join(rootDir, "src");
  const walk = (dir, prefix) => {
    for (const name of readdirSync(dir)) {
      const abs = join(dir, name);
      const rel = prefix ? `${prefix}/${name}` : name;
      let st;
      try {
        st = statSync(abs);
      } catch (err) {
        unreadable.push({ file: rel, error: truncate(err.message) }); // 文件缺失/瞬时不可 stat → 跳过继续
        continue;
      }
      if (st.isDirectory()) {
        walk(abs, rel);
      } else if (/\.ts$/.test(name)) {
        try {
          files.set(rel, readFileSync(abs, "utf8"));
        } catch (err) {
          unreadable.push({ file: rel, error: truncate(err.message) }); // 读失败 → 跳过继续
        }
      }
    }
  };
  if (!statSyncSafe(srcDir)) return { files, unreadable };
  walk(srcDir, "src");
  return { files, unreadable };
}

function statSyncSafe(p) {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

/**
 * G1：扫描 src/** 非测试非 infra 文件里直接 `.prepare/.batch/.withSession(...)` 的绕过调用。
 * 非 infra / 非测试代码中的直接调用一律报告。
 * @param {Map<string,string>} files
 * @returns {Array<{file:string,line:number,method:string,code:string,level:"error"}>}
 */
export function scanD1Bypass(files) {
  const re = new RegExp(`\\.(${D1_DIRECT_METHODS.join("|")})\\(`);
  const found = [];
  for (const [rel, content] of files) {
    if (!rel.startsWith("src/") || isTest(rel) || D1_ALLOWED.some((r) => r.test(rel))) continue;
    const lines = content.split("\n");
    for (let i = 0; i < lines.length; i++) {
      const trimmed = lines[i].trim();
      if (isCommentLine(trimmed)) continue;
      const m = re.exec(lines[i]);
      if (m) {
        found.push({
          file: rel,
          line: i + 1,
          method: m[1],
          code: trimmed.length > 100 ? `${trimmed.slice(0, 100)}…` : trimmed,
          level: "error",
        });
      }
    }
  }
  return found;
}

/**
 * W1：扫描 src/** 非测试非 infra 文件里绕过 src/infra/cache 直接对 KV binding 调方法的调用。
 * @param {Map<string,string>} files
 * @returns {Array<{file:string,line:number,binding:string,method:string,code:string,level:"warn"}>}
 */
export function scanKvBypass(files) {
  const found = [];
  const re = new RegExp(`\\.(${KV_BINDINGS.join("|")})\\.(${KV_METHODS.join("|")})\\s*\\(`, "g");
  for (const [rel, content] of files) {
    if (!rel.startsWith("src/") || isTest(rel) || KV_ALLOWED.some((r) => r.test(rel))) continue;
    const lines = content.split("\n");
    for (let i = 0; i < lines.length; i++) {
      const trimmed = lines[i].trim();
      if (isCommentLine(trimmed)) continue;
      re.lastIndex = 0;
      let m;
      while ((m = re.exec(lines[i])) !== null) {
        found.push({
          file: rel,
          line: i + 1,
          binding: m[1],
          method: m[2],
          code: trimmed.length > 100 ? `${trimmed.slice(0, 100)}…` : trimmed,
          level: "warn",
        });
      }
    }
  }
  return found;
}

/**
 * G2a：审计 src/app.ts 里 requireAdmin 全局守卫相对 /api/admin 路由的挂载顺序。
 * @param {string} appTs
 * @returns {Array<{level:"error"|"pass",msg:string}>}
 */
export function auditAdminGuard(appTs) {
  const notes = [];
  const lines = appTs.split("\n");
  const guardIdx = lines.findIndex((l) => l.includes('app.use("/api/admin/*"') && l.includes("requireAdmin"));
  if (guardIdx === -1) {
    notes.push({ level: "error", msg: 'src/app.ts 缺少 `app.use("/api/admin/*", requireAdmin)` 全局守卫' });
    return notes;
  }
  const adminRouteIdxs = [];
  lines.forEach((l, i) => {
    if (
      /app\.route\(\s*["'`]\/api\/admin/.test(l) ||
      /for\s*\(const\s+\w+\s+of\s+ENTITY_NAMES\)\s*app\.route\(\s*["'`]\/api\/admin/.test(l)
    ) {
      adminRouteIdxs.push(i);
    }
  });
  const firstAdminRoute = adminRouteIdxs.length ? adminRouteIdxs[0] : -1;
  if (firstAdminRoute !== -1 && firstAdminRoute < guardIdx) {
    notes.push({
      level: "error",
      msg: `首个 /api/admin 路由在 requireAdmin 守卫之前注册（guard@L${guardIdx + 1}，route@L${firstAdminRoute + 1}）：存在未鉴权窗口`,
    });
  } else {
    notes.push({
      level: "pass",
      msg: `requireAdmin 全局守卫先于所有 /api/admin 路由（guard@L${guardIdx + 1}，共 ${adminRouteIdxs.length} 条注册）`,
    });
  }
  return notes;
}

/**
 * G2b：扫描 app.ts 之外的文件里是否有人新挂 /api/admin 路由（脱离全局守卫）。
 * @param {Map<string,string>} files
 * @returns {Array<{file:string,line:number,code:string,level:"error"}>}
 */
export function scanAdminRoutesOutsideApp(files) {
  const found = [];
  const re = /\bapp\.route\(\s*["'`]\/api\/admin|\bapp\.(get|post|put|patch|delete|use)\(\s*["'`]\/api\/admin/;
  for (const [rel, content] of files) {
    if (rel === "src/app.ts" || !rel.startsWith("src/") || isTest(rel)) continue;
    const lines = content.split("\n");
    for (let i = 0; i < lines.length; i++) {
      const trimmed = lines[i].trim();
      if (isCommentLine(trimmed)) continue;
      if (re.test(lines[i])) {
        found.push({
          file: rel,
          line: i + 1,
          code: trimmed.length > 100 ? `${trimmed.slice(0, 100)}…` : trimmed,
          level: "error",
        });
      }
    }
  }
  return found;
}

/**
 * W2：写入端点读 `req.json()` 但文件内无 zod parse/safeParse 也无手写 parse 校验的文件。
 * @param {Map<string,string>} files
 * @returns {Array<{file:string,level:"warn",note:string}>}
 */
export function scanWriteWithoutZod(files) {
  const found = [];
  for (const [rel, content] of files) {
    if (!rel.startsWith("src/routes/") && !rel.startsWith("src/modules/")) continue;
    if (isTest(rel)) continue;
    if (!/\.(post|put|patch)\(\s*["'`]/.test(content)) continue; // 无写端点 → 跳过
    if (!/req\.json\(/.test(content)) continue; // 不消费 JSON body → 跳过
    const hasZod = /from\s+["']zod["']/.test(content) || /\.(safeParse|parse|strictParse)\(/.test(content);
    const hasManualParse = /function\s+\w*[Pp]arse\w*\s*\(|\b(?:parse|validate|normalize|coerce|sanitize)\w*\s*\(/.test(
      content,
    );
    if (hasZod || hasManualParse) continue;
    found.push({
      file: rel,
      level: "warn",
      note: "写入端点读 req.json() 但无 zod parse/safeParse 或手写 parse 校验（潜在“写宽松读严格”对称性风险点）",
    });
  }
  return found;
}

/**
 * G3：Phase 3 点击热路径纯核禁 D1 边界——`src/core/click-kernel/**`（非测试）禁止：
 *   1) import `infra/db`、`live-click-config`、`live-config-cache`、`hot-path-session`、`d1`；
 *   2) 访问 `env.DB` / `c.env.DB` 或直接出现 `D1Database` 运行时依赖。
 * 确保新点击内核在物理与编译边界上严格 0 D1 耦合。
 * @param {Map<string,string>} files
 * @returns {Array<{file:string,line:number,code:string,level:"error"}>}
 */
export function scanClickKernelD1Imports(files) {
  const found = [];
  const importRe =
    /(?:import|export)\s+(?!type\b)[\s\S]*?\bfrom\s+["']([^"']*(?:infra\/db|live-click-config|live-config-cache|hot-path-session)[^"']*)["']/;
  const dbAccessRe = /\b(?:env|c\.env)\.DB\b/;
  for (const [rel, content] of files) {
    if (!rel.startsWith("src/core/click-kernel/") || isTest(rel)) continue;
    const lines = content.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const trimmed = lines[i].trim();
      if (!trimmed || isCommentLine(trimmed)) continue;
      if (importRe.test(trimmed) || dbAccessRe.test(trimmed)) {
        found.push({ file: rel, line: i + 1, code: trimmed.slice(0, 120), level: "error" });
      }
    }
  }
  return found;
}

/** 单 gate 运行器：独立 try/catch，失败只标记该 gate，不影响其它 gate。 */
export function runGate(id, fn) {
  try {
    return { id, status: "pass", findings: fn(), error: null };
  } catch (err) {
    return { id, status: "failed", findings: [], error: truncate(err.message) }; // 截断记录，不中断整体
  }
}

/**
 * 汇总审计结果（供 main 与测试复用）。
 * 每个 gate 独立运行；某 gate 执行失败（status="failed"）→ 记一条 RUN error，但保留其它 gate 结果。
 * @param {Map<string,string>} files
 * @param {{strict?:boolean}} [opts]
 */
export function auditBackend(files, { strict = false } = {}) {
  const g1 = runGate("G1", () => scanD1Bypass(files));
  const g2a = runGate("G2a", () => auditAdminGuard(files.get("src/app.ts") ?? ""));
  const g2b = runGate("G2b", () => scanAdminRoutesOutsideApp(files));
  const g3 = runGate("G3", () => scanClickKernelD1Imports(files));
  const w1 = runGate("W1", () => scanKvBypass(files));
  const w2 = runGate("W2", () => scanWriteWithoutZod(files));

  const gates = [
    {
      id: "G1",
      name: "D1 单一入口（无直接 prepare/batch/withSession）",
      status: g1.status,
      count: g1.findings.length,
      error: g1.error,
    },
    { id: "G2a", name: "requireAdmin 全局守卫先于 /api/admin 路由", status: g2a.status, error: g2a.error },
    {
      id: "G2b",
      name: "无 app.ts 之外新增 /api/admin 挂载",
      status: g2b.status,
      count: g2b.findings.length,
      error: g2b.error,
    },
    {
      id: "G3",
      name: "点击纯核禁 D1/infra/db 边界（src/core/click-kernel/**）",
      status: g3.status,
      count: g3.findings.length,
      error: g3.error,
    },
    {
      id: "W1",
      name: "KV 单一入口（直接 binding 调用，仅报告）",
      status: w1.status,
      count: w1.findings.length,
      error: w1.error,
    },
    {
      id: "W2",
      name: "写入端点 Zod 边界校验（仅报告）",
      status: w2.status,
      count: w2.findings.length,
      error: w2.error,
    },
  ];

  const errors = [];
  for (const f of g1.findings) errors.push({ kind: "G1", ...f });
  for (const f of g2b.findings) errors.push({ kind: "G2b", ...f });
  for (const f of g3.findings) errors.push({ kind: "G3", ...f });
  for (const note of g2a.findings) {
    if (note.level === "error") {
      errors.push({ kind: "G2a", file: "src/app.ts", line: null, code: note.msg, level: "error" });
    }
  }
  for (const g of gates) {
    if (g.status === "failed") {
      errors.push({
        kind: "RUN",
        file: null,
        line: null,
        code: `审计项 ${g.id} 执行失败（${g.error}）`,
        level: "error",
      });
    }
  }

  const warns = [];
  for (const f of w1.findings) warns.push({ kind: "W1", ...f });
  for (const f of w2.findings) warns.push({ kind: "W2", file: f.file, line: null, code: f.note, level: "warn" });

  return { gates, errors, warns, unreadable: [], strict };
}

function printReport(result) {
  const { gates, errors, warns, unreadable, strict } = result;
  console.log("[backend-gates] ===== 后端单一入口自动约束 audit =====");
  for (const g of gates) {
    const flag = g.status === "failed" ? "FAIL" : g.status === "pass" ? "OK  " : "--  ";
    const count = g.count != null ? ` (${g.count})` : "";
    console.log(`  [${flag}] ${g.id} ${g.name}${count}${g.error ? ` — ${g.error}` : ""}`);
  }
  if (errors.length === 0) {
    console.log("  [OK] G1/G2 硬不变量全部通过");
  } else {
    for (const e of errors) {
      const at = e.line ? `${e.file}:${e.line}` : (e.file ?? "-");
      console.error(`  [ERR] ${e.kind} ${at}  ${e.code}`);
    }
  }
  if (unreadable.length > 0) {
    console.warn(`  [WARN] ${unreadable.length} 个文件读取失败被跳过（不影响其余审计）：`);
    for (const u of unreadable) console.warn(`    ${u.file} — ${u.error}`);
  }
  if (warns.length === 0) {
    console.log("  [--] W1/W2 无告警");
  } else {
    console.log(`  [WARN] ${warns.length} 条（仅报告，不阻止；人工评审收敛）：`);
    for (const w of warns) {
      const at = w.line ? ` ${w.file}:${w.line}` : ` ${w.file}`;
      console.warn(`    [${w.kind}]${at}  ${w.code}`);
    }
  }
  const blockCount = errors.length + (strict ? warns.length : 0);
  console.log(
    `[backend-gates] 汇总 → gates=${gates.length} errors=${errors.length} warns=${warns.length} strict=${strict} → ${blockCount > 0 ? "FAIL" : "PASS"}`,
  );
}

/**
 * CLI 入口。退出码：0=通过（无 error）；1=有 error（或 strict 下有 warn）；2=src 目录不可读。
 * 采集文件数也做汇总报告；读取失败的个别文件只记 warning，不影响退出码。
 */
export function main(argv, cwd) {
  const args = argv ?? process.argv.slice(2);
  const strict = args.includes("--strict");
  const asJson = args.includes("--json");
  const root = cwd ?? process.cwd();
  let files;
  try {
    const collected = collectSrcFiles(root);
    files = collected.files;
    const result = auditBackend(files, { strict });
    result.unreadable = collected.unreadable;
    if (asJson) {
      process.stdout.write(JSON.stringify(result, null, 2) + "\n");
    } else {
      printReport(result);
    }
    const blockCount = result.errors.length + (strict ? result.warns.length : 0);
    return blockCount > 0 ? 1 : 0;
  } catch (err) {
    // src 目录整体不可读（stat 失败/路径偏移）→ 明确退出码 2，不无限阻塞。
    console.error(`[backend-gates] 无法读取 ${join(root, "src")}：${truncate(err.message)}`);
    return 2;
  }
}

if (process.argv[1] && basename(process.argv[1]) === "check-backend-gates.mjs") {
  process.exitCode = main();
}
