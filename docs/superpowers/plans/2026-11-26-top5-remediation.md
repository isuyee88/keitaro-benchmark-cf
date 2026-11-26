# Top 5 紧要改善实施计划（2026-11-26）

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 按重大程度降序修复本项目 5 个最紧要障碍：workers.dev 网络链路、pre-push 随机误报、资金/数据正确性缺口、交付物入库、清理制度化。

**Architecture:** 五项相互独立，各自带验收判据。#1 是系统/网络层（依赖用户代理应用），#2/#4/#5 是仓内变更，#3 本会话只交付裁决与排期（多周期后端模块，遵守模块交付契约，不在本会话动业务代码）。

**Tech Stack:** Cloudflare Workers / wrangler dev:remote、Clash Verge (mihomo)、Node `--test`、git worktree、gh CLI。

**Spec:** 本文件自包含；来源 = 2026-11-26 brainstorming 会话的逐项核实（命令+输出见各节「已核实」）。

## Global Constraints

- 事实纪律：未验证标 `[未验证]`；验证贴命令+真实输出+退出码。
- 最小变更：只改相关文件，不顺便重构；跟现有风格，不引入新依赖。
- 破坏性操作（rm / git push / stash drop / 删 worktree）先核验证据再动；禁直推 main，走 PR + review-gate。
- 生产部署唯一入口 `ops/run.mjs deploy prod`；本计划不含生产部署。
- 外网命令走代理 `127.0.0.1:7897`（核心须在跑）；localhost 直连。
- 防重复：动手前对照 origin/main 与 Issue 最新状态，已修复项不动。

## Review Focus

- workers.dev 经代理可达但节点出口本身被墙/不可达 → 验收必须真实 302 + P95，不能只判端口监听。
- pre-push 降并发后仍偶发 timing 误报 → 验收=连续 10 次全绿，不是单次绿。
- 提交 parity 工具链时把已进 main 的 ip-reputation 内容重复提交 → 提交前 `git diff origin/main` 必须为空才算同步干净。
- 删 worktree/分支/stash 时误删含未提交工作的副本 → 删除前逐个 `git status` 核验干净或已合并。
- #3 把多周期后端模块塞进本会话草率实现 → 本会话只产出裁决/排期，业务代码留独立模块交付。

---

## Workstream 1（P0）：workers.dev 网络链路解锁（#443 / #453）

**已核实（2026-11-26，命令+输出）：**
- 真实 worker 域名 = `keitaro-benchmark-cf.suyee88.workers.dev`（`wrangler.jsonc:3` name + `ops/scripts/dev/admin-auth.mjs:8`）。此前测的 `suyeecftracking.isuyee88` 是错域名。
- DNS 污染：`nslookup … 1.1.1.1` 仍回 `31.13.83.2` + `face:b00c` 伪 IPv6。
- **SNI 层重置（关键）**：`openssl s_client -connect 104.16.123.96:443`，SNI=`www.cloudflare.com` → 握手成功；SNI=`*.workers.dev` → `Cipher is (NONE)` + `write:errno=10054`（RST）。
- **hosts 钉住方案已证伪**：`curl --resolve …:443:104.16.123.96` → `000`（0.33s 即 RST）。hosts 只解决 DNS，解决不了 SNI RST。**原 C 路径第一步作废。**
- **代理核心当前未运行**：`netstat` 7897/9097 无监听（exit 1）；进程仅 `clash-verge-service.exe`（后台服务），无 mihomo 核心。`curl -x 7897 https://api.github.com` → 000；直连 → 200。
- Clash 配置本身正确：`clash-verge.yaml` `mode: global` + `enhanced-mode: fake-ip`，workers.dev 不在 fake-ip-filter → 核心运行时会走海外节点远端解析。

**结论：** 唯一可行路径 = 海外代理出口。阻塞真因 = 代理核心没启动（不是规则错、不是 DNS 配置错）。hosts 钉住无效，不再采用。

**Files:**
- Modify（可能）：`docs/local-remote-development.md`（记录 SNI 封锁 + 代理依赖根因）
- 系统层：启动 Clash Verge 核心（用户 GUI 应用，非仓内文件）

**Tasks:**

- [ ] **Step 1：启动代理核心（用户动作 / 或经批准尝试启动）**
  用户启动 Clash Verge GUI（核心随之启动）。验证：`netstat -an | grep 7897` 出现 LISTENING。
  `[依赖用户]` 本会话非交互，不擅自启动用户 GUI 代理；请用户启动后告知。

- [ ] **Step 2：验证 workers.dev 经代理可达**
  Run: `curl -x http://127.0.0.1:7897 -s -o /dev/null -w "%{http_code} ip=%{remote_ip}\n" --max-time 20 https://keitaro-benchmark-cf.suyee88.workers.dev/`
  Expected: 非 000（200/302/404 均说明 TLS+路由通），remote_ip 为海外节点出口。
  若仍 000：查 Clash 当前选中节点健康（API `127.0.0.1:9097`，secret 见本机配置），必要时切换节点；workers.dev 在 global+fake-ip 下应自动远端解析。

- [ ] **Step 3：dev:remote 绑定链路验收（#443 判据 1）**
  Run: `npm run dev:remote`（后台），待 ready 后 `curl -s http://localhost:<port>/api/health`
  Expected: `status=ok` 且 `db=<真实 schema_version>`（非 degraded/unreachable）。

- [ ] **Step 4：点击 302 P95 真实边缘基线（#443 判据 2 / #453）**
  Run: `node ops/scripts/parity/click-302-perf.mjs <真实跟踪链接> 100`
  Expected: P95 < 300ms，留命令+输出+退出码。当前生产 P95 355ms 超标，需复测确认。

- [ ] **Step 5：根因入档 + 更新 Issue**
  把「DNS+SNI 双层封锁、hosts 无效、代理核心依赖」写入 `docs/local-remote-development.md`；评论 #443/#453 附验收证据。
  Commit: `docs(ops): record workers.dev SNI block and proxy-egress dependency`

---

## Workstream 2（P1）：pre-push 随机误报修复（#562）

**已核实（2026-11-26）：**
- `pre-push-fast.mjs:47` 单次 `node --test …45 文件` 默认并行（`os.availableParallelism()=22`）。
- 串行 `--test-concurrency=1` 实测 **3m4s exit 0** → 超秒级门禁预算，**否定全串行**。
- 并行默认实测 **1m26s exit 0**（本次绿，flake 间歇）。
- flaky 机制：`latency-probe.test.mjs:94` 探针用 2000ms 真实墙钟阈值；22 路并发 CPU 饥饿 → 本地响应超阈值 → `code=1` → `assert.equal(code,0)` 失败（#562 的 `1!==0`）。
- `landing-qa-release-adapter.test.mjs:62` 已用 `mkdtempSync` 自建隔离 `.git`，本身隔离良好。

**修法决策：** 降并发到实测稳定值（候选 4–6）+ 必要时把 timing 敏感文件（latency-probe）单独串行 pass；保留大部分并行以守住耗时预算。须实测确定稳定并发数，不拍脑袋。

**Files:**
- Modify: `ops/scripts/dev/pre-push-fast.mjs:47`（并发控制）
- Test: 复用现有 45 个 hermetic 测试作稳定性验证

**Tasks:**

- [ ] **Step 1：复现 flake（基线）**
  Run: 默认并行 hermetic 阶段连跑 5 次，记录失败文件与耗时。
  Expected: 至少观察到一次间歇失败或确认 22 路不稳定。

- [ ] **Step 2：测候选并发稳定性**
  Run: `node --test --test-concurrency=4 …`（及 6）各连跑 5 次，记录耗时+是否全绿。
  Expected: 选出「连续 5 次全绿且耗时 ≤ ~90s」的最小稳定并发。

- [ ] **Step 3：改 pre-push-fast.mjs**
  把 Step 2 选定的并发数写入第 47 行 `spawnSync` 参数（`--test-concurrency=N`）。若 timing 文件仍 flake，把 latency-probe 拆到单独串行 spawn。

- [ ] **Step 4：稳定性验收**
  Run: `node ops/scripts/dev/pre-push-fast.mjs` 连跑 10 次。
  Expected: 10 次全 exit 0，记录每次耗时。

- [ ] **Step 5：Commit + 关 #562**
  Commit: `fix(ops): stabilize hermetic pre-push concurrency (#562)`；PR 关联，验收证据附 Issue。

---

## Workstream 3（P1）：资金/数据正确性缺口——本会话仅裁决与排期

**已核实（2026-11-26 origin/main）：**
- `cost_pull` 仅 `entities.ts`（schema）+ `admin.test.ts`，click 路径无引用 → 成本回写/满额备选 Offer 无运行时（ops-blockers #10）。
- #545（7 天硬 TTL）、#546（AE 采样/14KiB 丢弃无披露）均 OPEN。
- K1 CAPI（#542）已有设计 PR #452 开着（未合并）。

**本会话交付物（不动业务代码）：**
- [ ] **Step 1：裁决文档** `docs/money-data-gaps-decision-2026-11-26.md`：cost_pull「未实现」定性 + 实施顺序（衔接 parity-todo C 组 K1→K5→K2/K4→K6，K1 复用 PR #452 设计）。
- [ ] **Step 2：Issue 评论** 在 #545/#546/#542 附最新核实状态与排期建议；cost_pull 缺口若无票则建票（先查重）。
- [ ] **Step 3：里程碑三要素** 每个缺口列：可验证交付物 / 继续·调整·终止判据 / 假设清单。业务代码实现留独立模块交付周期。

---

## Workstream 4（P2）：交付物入库 + 分支同步 + stash 卫生

**已核实（2026-11-26）：**
- 当前分支 `feat/geo-ip-dbs-relays` HEAD=29341a4，落后 origin/main（158e8ef）**12 个提交**。
- 工作树「修改」的 `ip-reputation-index.ts/.test.ts`：`git diff origin/main` = **空** → 内容已进 main（#570/#571），**不可重复提交**，同步 main 即消失。
- untracked：8 个 parity 脚本（`ops/scripts/dev/parity/*.mjs`）+ 4 文档（含**已合并** #567 的 plan/spec）。
- stash@{0} 自标 `superseded`（expand-only-guard 改动）；stash@{1}/{2} 含 pending verified work / i18n paused。

**Files:**
- Create: 新分支基于 origin/main，提交 `ops/scripts/dev/parity/*.mjs` + 4 文档
- 删除：核验后的 superseded stash

**Tasks:**

- [ ] **Step 1：同步 main，消除假修改**
  Run: `git stash push -u`（保护 untracked）→ `git checkout main && git pull`（或基于 origin/main 建新分支）→ `git stash pop`。
  验证：`git diff origin/main -- src/lib/ip-reputation-index.ts` 为空；untracked parity 文件仍在。
  `[防重复]` ip-reputation 内容已在 main，同步后不得再提交。

- [ ] **Step 2：核验 stash 再处置**
  Run: `git stash show -p stash@{0}` 对照 origin/main 的 expand-only-guard，确认已被覆盖。
  确认后 `git stash drop stash@{0}`；stash@{1}/{2} 含未交付工作 → 保留并登记归属（Issue/说明），不删。

- [ ] **Step 3：原子提交 parity 工具链 + 文档**
  新分支 `chore/parity-toolchain-intake`，提交 8 脚本 + 4 文档（含 #567 plan/spec 补档）。
  Commit: `chore(parity): intake benchmark crawl toolchain and docs`

- [ ] **Step 4：push（过 #562 修复后的门禁）+ PR**
  依赖 Workstream 2 完成。push 过 pre-push → 开 PR → review-gate。

---

## Workstream 5（P2）：清理制度化

**已核实（2026-11-26）：**
- `git worktree list` = 42；已合并 origin/main 的本地分支 = 170（一天前 164，持续增长）。
- 单份 `track/node_modules` = 769MB（实测）；32 份独立副本 ≈ 24GB `[估算]`。
- 11-12 首轮清理后两周复发 → 无周期机制。

**Files:**
- Create: `ops/scripts/dev/worktree-hygiene.mjs`（周检：列已合并 worktree/分支、超龄 stash、未提交副本）

**Tasks:**

- [ ] **Step 1：写周检脚本（只读报告，不自动删）**
  脚本输出：① PR 已合并/分支已合并的 worktree 清单 + 各自 `git status` 干净度；② 已合并本地分支清单；③ stash 超 30 天清单；④ node_modules 副本计数。
  Test: `ops/scripts/dev/worktree-hygiene.test.mjs` 覆盖「已合并判定」「脏副本标记」「不输出删除动作」。

- [ ] **Step 2：TDD 实现 + 验证**
  Run: `node --test ops/scripts/dev/worktree-hygiene.test.mjs` → exit 0；`node ops/scripts/dev/worktree-hygiene.mjs` 出报告。

- [ ] **Step 3：按报告执行安全清理（逐个核验）**
  仅删「已合并 + 工作树干净」的 worktree/分支；脏副本登记归属不删。删除前列清单留证。
  `[破坏性]` 每批删除前核验，交付说明附清理清单+判定证据。

- [ ] **Step 4：Commit + 文档**
  Commit: `feat(ops): weekly worktree/branch hygiene report`；在 AGENTS.md 或 runbook 注明周检入口。

---

## 执行顺序与依赖

1. **W2**（pre-push 修复）先行——解锁可靠 push。
2. **W4**（入库）依赖 W2 的门禁。
3. **W5**（清理）独立，可与 W4 并行。
4. **W1**（网络）依赖用户启动代理核心，全程并行等待；核心起来后跑验收。
5. **W3**（裁决文档）独立，随时可做。

## 已纠正 / 已剔除（防改错）

- ❌ 原 #7「Mantine 决策瓶颈」：PR #558 已 squash 合并（0fc81f5），剔除。
- ❌ 原 C 路径「hosts 钉住」：SNI RST 证伪，作废；改为代理出口路径。
- ⚠️ ip-reputation「未提交修改」实为分支落后 main 的假象，同步即消失，禁重复提交。
- ⚠️ 全串行 pre-push（3m4s）超预算，否定。