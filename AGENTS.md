# AGENTS.md

> **给 AI 编码代理的仓库契约。** 只写「能改变代理行为」的规则。
> 不记录历史决策、变更日志、一次性事故——那些在 `git log` 与 `docs/`。
>
> **基线**：`main` @ `3695ebd7` · **最后核对**：2026-12-10
> ⚠️ 本文件是发布门禁的 evidence authority 文件之一：改动它会使已归档的发布证据失效（预期行为）。

---

## 0 · 60 秒上手

| 我要… | 去哪 |
|---|---|
| 知道这是什么项目、边界在哪 | [`README.md`](README.md) |
| 知道代码放哪 | §1 仓库地图 |
| 把项目跑起来 / 验证 | §2 命令 |
| 确认没破坏架构 | §3 架构不变量 |
| 提交代码 | §4 变更流程 |
| 判断「做完了」 | §5 完成定义 |
| 查已知坑与文档谎言 | §9 已知偏差 |
| 确认某个旧机制是否还有效 | §10 已废弃机制 |

**三条最常犯的错误**：① 把 `docs/` 里的机制性断言当事实（必须先回代码核实）；② 用裸 `wrangler deploy` 发布；③ 声称「测试通过」而没有退出码证据。

---

## 1 · 仓库地图

| 路径 | 内容 | 改动时注意 |
|---|---|---|
| `src/routes/` | Worker 路由（`/c`、`/api/postback`、`/api/report`、`/api/admin/*`） | 管理端点必须挂 `requireAdmin` |
| `src/lib/` | 业务逻辑与契约实现 | 点击热路径不要放同步 I/O |
| `src/infra/db/` | **D1 访问唯一入口** | 禁止在路由/业务层写裸 `.prepare()` |
| `src/infra/cache/` | **缓存 / KV 访问唯一入口** | 同上，禁止绕过 |
| `src/durable/` | DO：`UniqueShard` / `GlobalUniqueShard` / `ClickContextShard` | DO 类名一经上线不可改名（分片重排） |
| `src/modules/` | 连接器（流量源 / 联盟网络）、Landing 站点 | 适配器必须复用统一归一化器 |
| `shared/` | 前后端共享契约（过滤器、字段、导出格式） | 改这里会同时影响 web 与 worker |
| `migrations/` | D1 迁移链（80 条，expand-only） | 只加不删；不可回滚 |
| `web/` | 管理端 SPA（React 19 / Mantine 9） | 与 worker 类型通过 `shared/` 对齐 |
| `e2e/` | Playwright 用例（**当前无 CI 执行，见 §9**） | UI 改动须本地跑并贴结果 |
| `ops/scripts/` · `ops/runbook/` | 运维脚本与运行手册 | 发布门禁实现在 `ops/run.mjs` |
| `docs/` | 设计、契约、证据、评审 | 新增须入 [`docs/README.md`](docs/README.md) |

---

## 2 · 命令

**一律照抄执行，不要自己拼命令。**

| 目的 | 命令 | 通过判据 |
|---|---|---|
| 装依赖 | `npm install` | exit 0 |
| 本地全栈 | `npm run dev:local` | 迁移链 + fixture + workerd 起来 |
| 连远端联调 | `npm run dev:remote` | 能读写模拟生产资源（授权边界见 §6） |
| 格式 + lint | `npm run lint` | **exit 0**（eslint + prettier，含 Markdown） |
| 类型检查 | `npm run typecheck` | **exit 0**（双 tsc + qa receiver） |
| 单元 / 契约 | `npm run test` | **exit 0** |
| ops 自测 | `npm run test:ops` | **exit 0** |
| E2E | `npm run test:e2e` | **exit 0**（需先起服务；CI 不跑，见 §9） |
| 环境自检 | `npm run doctor:cloudflare` | exit 0 |
| 交付 | §4 | — |

**禁止**：裸 `wrangler deploy` / `wrangler versions upload`；直推 `main`；跳过 `ops/run.mjs`。

---

## 3 · 架构不变量

违反任何一条都会被拒收，即使测试全绿。

1. **D1 访问只走 `src/infra/db/`**（`queryAll` / `queryOne` / `executeSql` / `executeBatch` / `prepareStmt` / `chunkedInQuery` / `dbSession`）。理由：统一参数上限、读写会话、用量归因。
2. **缓存与 KV 只走 `src/infra/cache/`**。理由：分层 TTL 与失效契约集中，散落调用会让缓存一致性无法推理。
3. **点击 302 路径禁止同步 D1 / Analytics 查询**；一切写用 `c.executionCtx.waitUntil()`。当前目标：客户端首跳 **P95 < 200ms**。
4. **配置只有一个 TTL 真源**：`CLICK_CONFIG_CACHE_TTL`（路由配置 / Landing HTML / Offer 容量共用）。不要新增"看起来独立"的 TTL 开关。
5. **迁移 expand-only**：只加表 / 列 / 索引，不改不删；发布时 upload 前自动 apply，不可回滚。改 schema 前加载 `d1-migrations` skill。
6. **转化 + 归因 + 出站 outbox 同批原子写**。任何"先写转化再补归因"的拆分都会破坏 `|A−F| = 0` 对账。
7. **金额允许负值**（rejected 退款扣回）。不要加非负校验。
8. **管理端 CSP 用内联脚本内容哈希**，不加 `unsafe-inline`。
9. **前端不得引入第二套状态/表格原语**：表格用共享 `TcDataTable`，列顺序只有一个状态源。

---

## 4 · 变更流程

```
① 建分支（不直推 main）
② 本地快检：npm run lint && npm run typecheck && npm run test
③ 交付：
   node ops/scripts/dev/module-deliver.mjs autopilot \
     --branch <branch> --title "<title>" --body <pr-body-file> \
     [--tests a.test.ts,b.test.ts] --no-wait --auto-merge
④ CI 阻塞门禁全绿：quality / ops / unit / qa / cloudflare
⑤ 独立评审（非作者）
⑥ 发布：node ops/run.mjs deploy prod --yes
```

- ③ 的本地失败会推事件到 `127.0.0.1:8788/local` 并 `exit 1`，不污染远端。
- CI 门禁映射的唯一实现是 `ops/scripts/dev/delivery-gates.mjs`；**改门禁必须同时改它**。
- 发布只允许**本机**执行；Git common-dir 排他锁跨 worktree 生效，残留锁不自动抢占。

---

## 5 · 完成定义与证据

**「做完了」= 下列全部成立**，缺一项就是没做完：

- [ ] 改动与需求逐条对应，无未声明范围扩张
- [ ] `npm run lint` / `typecheck` / `test` 本地 exit 0（贴退出码）
- [ ] 新行为有测试，且**先红后绿**（能说出反例）
- [ ] 涉及 UI 的：本地跑过相关 Playwright 用例并贴结果
- [ ] 非作者评审通过
- [ ] 没有留下"以后再说"的静默缺口（要么修，要么开 Issue 并写明）

**证据四要素**——缺任一，该数字不可引用、不可写进 Issue 或文档：
`基线 commit` · `核对日期` · `观测口径`（客户端 / Worker / 实验室）· `样本量 + 冷热分组`

**分层记账，互不冒充**：

| 层 | 证明什么 | 不能证明什么 |
|---|---|---|
| 本地 fixture / workerd | 逻辑正确、往返契约 | 真实边缘、真实 D1 会话、DO 跨区 |
| 真实远端读写 | 数据链路通 | 性能达标、生产版本 |
| CI 绿 | 回归未破 | 业务验收 |
| 部署成功 + health | 版本上线 | 点击 / 转化 / 全流程 |

**不得声称**：未跑的测试「通过」；未做的验收「已达标」；health 200「业务正常」。

---

## 6 · 安全与数据边界

- **secrets 不进仓库**：一律 `wrangler secret` 或 `.dev.vars`（gitignored）。日志禁止写入 token / 完整请求体（错误截断 4KB）。
- **最短路径优先**：能本地复现的不要连远端；能只读的不要写。
- **生产数据**：当前绑定内是**开发测试用模拟生产数据**。
  - ✅ 用户已授权（2026-11-10）：本地开发服务器直接读写生产 Worker / D1 / AE，含新增与更新测试数据，**无需逐次申请**，不必改连 Preview。
  - ❌ **仍需逐次明确批准**：删除数据、`purge`、任何不可逆清理。自动化验证**不得**自动删除远端数据。
- **最小权限**：`.codex/config.toml` 的 MCP 只用 search/docs；不得向账户级 MCP 注入宽权限 Cloudflare token。GitHub 写操作只走已认证 `gh` CLI。

---

## 7 · 用户明令的硬约束（不可协商）

### 7.1 清理不得丢失功能（2026-12-04，最高优先级）

> 清理代码时不得丢失功能、不得降级能力、不得影响性能与用户体验。**违反即回滚。**

- 判据从紧：必须确认目标确实是「应丢弃的 / 多余的 / 冗余且无意义的」。**拿不准 → 不清理，先报告。**
- 明确不得清理：**参数别名（inbound parameter aliases）**，以及任何用户可见、可配置、影响投放效果的功能面。
- 清理前回答三问并留证：① 全仓引用检索（含动态键、配置与数据里的键名）；② 是否有存量数据依赖（表列 / KV / AE 投影 / 用户配置）；③ 是否有测试、文档、Issue 仍在承诺它。
- **往返契约**：写入端接受的输入，读取端必须能解析，反之亦然。「写入宽松、读取严格」是已知的功能丢失源，新增或修改此类校验**必须补往返测试**。
- 清理 PR 必须声明：删了什么、为什么可删、引用检索证据、回归结果。不得以「重构 / 精简 / 瘦身」为名顺带删能力。

> 事故背景（只此一句，防止重犯）：一次全角逗号 `，` 让整份别名映射被判无效，17 个槽位静默失效数小时，只有一条 `console.warn`。恢复手段曾被滥用为"静默降级"，现改为读写两侧 NFKC 归一化。

### 7.2 发布 bypass（2026-11-28 授权）

`--bypass` 跳过 preflight / stage / reader-floor 证据门禁，**仅限阻塞或事故场景**。

- 用户原话：「当前项目授权绕过这个要求，因为你老是卡在这个地方。」——已授权模块迭代中遇到门禁阻塞可继续用，**无需每批再问**。
- 但**不豁免**：正常 PR、干净 exact-main、本地 build/bundle、`gh-<sha>` tag、D1 / DO / capture / 单次上传 / 上线健康核验。
- 必须如实记录缺失证据与 `evidenceMode=bypass` 发布身份；该发布**不得**作为后续 strict 的 reader floor。
- ⚠️ 当前**自动部署恒走 bypass**（见 §9），已超出本授权范围。

### 7.3 目标

**完整替代 Keitaro，不止对齐**：优先用 Cloudflare 原生能力做 Keitaro 做不到的事（账户域名 / 三级域名管理、`request.cf` 全字段 Bot 判定、Workers 原生性能）。落后即换，但**先报告**（旧→新、范围、迁移与回滚路径）再替换。

---

## 8 · 文档治理

本仓最大的隐性成本是**文档与代码漂移**（§9 即其产物）。

1. 新增文档必须登记到 [`docs/README.md`](docs/README.md)；删除 / 重命名必须清链（含 Issue 正文）。
2. 引用文件、命令、路径前先确认存在。
3. 验收 / 状态类文档必须带 §5 的证据四要素。
4. 历史结论不删除：在顶部加「已过时 → 指向新证据」，不静默改写。
5. 评审报告放 `docs/reviews/<date>-<scope>/`，每条结论带 `文件:行号`；汇总报告作 GitHub Issue 父项，分维度作 Sub-issues。
6. **本文件不按日期追加补充段**。规则变了就改规则本身。

---

## 9 · 已知偏差（依赖前必读）

以下是 2026-12-10 全平台评审（[#1185](https://github.com/isuyee88/keitaro-benchmark-cf/issues/1185)，基线 `3695ebd7`）核实过的「文档说 A、代码是 B」：

| 项 | 文档声称 | 代码事实 | 状态 |
|---|---|---|---|
| **CI 执行 e2e** | `ci.yml` 跑 Playwright | 三个 workflow 均无 `playwright test`；`e2e/` 111 spec / **719 断言零执行**；`delivery-gates.mjs:17` 却把 `e2e` 列为非阻塞 gate | 🔴 待修 [#1195](https://github.com/isuyee88/keitaro-benchmark-cf/issues/1195) |
| **自动部署门禁** | `deploy prod --yes` strict 通过 | `deploy.yml:163` 硬编码 `--bypass` | 🔴 待修 [#1196](https://github.com/isuyee88/keitaro-benchmark-cf/issues/1196) |
| **302 P95** | 隐含已达标 | 无达标证据（AE d7 p95 ≈ 403ms，冷击 ≈ 728ms） | 🟡 目标有效，见 [#1187](https://github.com/isuyee88/keitaro-benchmark-cf/issues/1187) |
| **Keitaro 语义差异表** | 视为事实 | 15 处已过时或说反（最严重：缺 `status` 实际被记成 `approved`+`sale`） | 🔴 见 [#1185](https://github.com/isuyee88/keitaro-benchmark-cf/issues/1185) §6 |
| **`docs/github-workflow.md`** | 被 README 与 `local-upload-confirmation-evidence.mjs:141` 引用 | 文件不存在 | 🟢 已修：README 移除、脚本清单移除该条（2026-12-10） |

> 纪律：任何机制性断言，依赖前**回代码核实**。发现文档与代码相反时，先改文档或开 Issue，再继续。

---

## 10 · 已废弃机制（不要复活）

这些机制曾经存在、现已废弃。若在 `docs/` 里看到它们，**按历史归档对待，不要据此重建**：

| 已废弃 | 为什么废弃 | 现行替代 |
|---|---|---|
| **三角色 A/B/C 分工制**（发现问题官 / 模块执行者 / 独立评审者）及其「派发—交接」流程 | 是针对当时分工混乱的**临时补救**，不是长期架构。角色制会导致代理互相等待、重复读同一份代码、把交接当验收 | 技能与工具路由 + §5 的**独立复核**要求（要求的是「非作者复核」这个结果，不是角色扮演）。三份 `docs/three-role-*.md` 已于 2026-12-10 删除；其**验收指标**迁入 [`docs/acceptance-contract.md`](docs/acceptance-contract.md) |
| **mem0 记忆类目约定** | 属个人客户端配置，不是仓库契约，却占用代理上下文 | 移出本文件；记忆策略由用户自己的工具配置决定 |
| **按日期追加的「YYYY-MM-DD 补充」段落** | 使契约变成流水账，读者无法判断哪条还有效 | 直接改规则本身；历史在 `git log` |
| **#453 reader-floor 一次性权威契约**（四段硬规则） | 一次性事故处理，已完成固化 | [`ops/runbook/local-release.md`](ops/runbook/local-release.md) §6 |
| **Landing QA 接收器细则** | 单用途隔离服务，与跟踪平台发布无关 | 同上 §7 |
| **Codex CLI MCP 具体清单与自检命令** | 工具配置细节，随工具版本漂移 | `.codex/config.toml`；需要时直接读该文件 |
| **`agent-inbox` 事件 schema v1 字段表** | 实现细节，代码即真源 | `ops/scripts/dev/agent-inbox.mjs` |

---

## 11 · 参考文档

| 主题 | 文档 |
|---|---|
| 项目定位、技术栈、快速开始 | [`README.md`](README.md) |
| 量化验收指标（302 P95 / 缓存一致性 / Flow / 归因 / CWV） | [`docs/acceptance-contract.md`](docs/acceptance-contract.md) |
| 发布与门禁实现 | [`ops/runbook/local-release.md`](ops/runbook/local-release.md) · `ops/run.mjs` |
| 本地 / 远端 / 分层验证 | [`docs/local-fixture-development.md`](docs/local-fixture-development.md) · [`docs/local-remote-development.md`](docs/local-remote-development.md) |
| 模块边界与交付粒度 | [`docs/module-delivery-plan.md`](docs/module-delivery-plan.md) |
| 行业对标 | [`docs/industry-benchmark.md`](docs/industry-benchmark.md) |
| 最近一次全平台评审 | [`docs/reviews/audit-2026-12-10/SUMMARY.md`](docs/reviews/audit-2026-12-10/SUMMARY.md) |
| 文档全量索引 | [`docs/README.md`](docs/README.md) |

**遇到规则冲突时**：本文件 > 其他仓库文档；用户当次明确指令 > 本文件。冲突未解决时**停下来报告**，不要自行选一个执行。
