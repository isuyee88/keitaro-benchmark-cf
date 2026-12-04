# 项目革新评审与分类推进计划（2026-12-04）

> 评审团：资深 AI 开发工程师 · Cloudflare 平台架构师 · 联盟营销业务专家
> 裁决基线（最新优先）：**#753**(2026-12-03) > **#720**(12-02) > **#719**(12-02) —— 与「最新 3 条为最终依据」一致。
> 现状快照：开放 issue **38** 条（原 54）；main `2890f1d6`；已合入 17 个模块 PR（#754–#780）。

---

## 一、三视角评审结论

### A. Cloudflare 平台架构师视角

**底座已经很强，短板在「数据进入侧的自动化」与「可观测闭环」。**

已验证的强项：302 热路径分级缓存 + DO 判重 + AE 投影 + D1 事实 + outbox 原子写 + 对账不变量（`reconciliation.ts`）+ 站点托管（#773）。这套组合在性能与正确性上已超过 Keitaro 的公开能力。

三个结构性缺口：

1. **额度经济性未被度量闭环**。#753 定了 DO↓90% / KV↓85% / D1↓75% 的目标，但**没有前置的用量基线采集与回归门禁**。没有基线就无法证明达标，也无法防止回退。→ 需要把「额度基线 → 优化 → 回归对比」做成可重复脚本（见 §四）。
2. **DO SQLite 迁移路径是半开环**。`seen_keys` 已能自建（#768），但 `migrations/*.sql` 属 D1，DO 实例级 DDL 无迁移体系；跨版本 DO 演进目前只能靠「幂等 DDL + 探测回退」。→ 需要一份 ADR 明确 DO schema 演进契约，否则后续每次加列都会踩。
3. **边缘传播证据缺失**。#622/#630 的根因是「定向失效在跨 colo / 旧并发填充下没有行为合同」。代码可以 locally 绿，但**边缘传播的正确性无法用本地时间轴证明**。→ 需受控多 colo 采样脚本作为独立证据层，不能混进 302 P95 结论。

### B. 资深 AI 开发工程师视角

**工程规范已经建立（#761 门禁：≤400 行/≤80 行函数/复杂度≤15 + 存量棘轮），但「重复劳动」仍是最大成本。**

现状痛点（我这 8 个轮次的实际体验）：每推进一个模块，都要重复执行
`建 worktree → junction node_modules → 实现 → prettier → tsc(双 config) → 单测 → commit → push → 开 PR → 轮询 CI → 甄别「阻塞门禁 vs e2e flake」→ merge → 关 issue → 更新账本`。
这套流程重复了 **17 次**，每次 6–12 次工具调用，且踩过 4 类重复坑：
- 只跑 root `tsc` 不跑 `tsconfig.web.json` → CI 才暴露 `number|undefined` 索引错误（#778）
- 只跑 `eslint <file>` 不跑全仓 → `prettier --check` 才暴露格式问题（#755/#757/#758）
- `switch case` 内 `const` 未加花括号 → `no-case-declarations` error（#778）
- worktree 基线落后 origin → diff 里出现无关文件的「假删除」（#772/#776 等多次）

**结论：这套循环必须脚本化**，否则剩余 38 条 issue 的推进仍会被同样的坑反复摩擦。已落地脚本见 §四。

### C. 联盟营销业务专家视角（最重要）

**当前产品解决了「怎么追踪」，还没解决「怎么少干活」。**

一个联盟营销人员的真实日常有 6 个高频动作，当前产品的支持度：

| 业务动作 | 频率 | 当前支持 | 差距 |
|---|---|---|---|
| 在联盟后台建 offer → 同步进 tracker | 每天多次 | **手工逐条录入 / CSV 手工导出导入** | 全手动，易错、不可复用 |
| 核对「联盟后台转化数 vs tracker 转化数」 | 每天 | 有对账不变量，但**只对内部一致性**，无外部对照 | 无法发现漏回传/多算 |
| 看账户余额 / 待收款 | 每周 | **无** | 完全无此能力 |
| 换 LP / 停差 flow | 每天 | 有 Flow/批量动作 | 可用 |
| 加白名单 / 排除垃圾源 | 每天 | 有 Bot UA / IP 名单 | 可用 |
| 找「哪个 source/LP 赚钱」 | 每天 | 报表齐全（#465/#491 刚补齐维度） | 可用，但缺「一键下钻到可执行动作」 |

**核心判断：真正的效率杠杆是「(1) 联盟 API 自动同步 + (2) 外部对账 + (3) 余额可见」，这三项目前全部为零。**
这也是 Keitaro 做不到的部分（Keitaro 的 Affiliate Network 集成只到 postback 宏模板层）。把这三项做出来，是「完整替代 Keitaro 而非对齐」的最短路径。

---

## 二、深度功能拓展设计（对应要求 a）—— Network Connector 联盟 API 集成层

### 2.1 现状证据（空白证明）

```
networks 表字段: name, status, notes, group_name, template, offer_parameters, postback_url
```
- `template: "affise"` **只是 postback 宏模板标识**（`admin.test.ts:928`），不是 API 客户端。
- 全仓搜索 `affise|hasoffers|cake|everflow|binom` 仅命中该测试字符串 —— **零 API 集成代码**。
- Offer 唯一入口：手工 CRUD + CSV 导入（#544，本季刚建）。

### 2.2 设计：Connector 抽象 + 适配器

```
src/modules/networks/
  connector/
    types.ts          # NetworkConnector 接口（能力声明 + 统一 DTO）
    registry.ts       # 按 networks.connector_id 选择适配器
    secrets.ts        # 凭据加密存取（复用 infra/crypto，绝不明文落 D1）
    adapters/
      affise.ts       # Affise API v3
      tune.ts         # HasOffers/TUNE
      everflow.ts     # Everflow
      cake.ts         # CAKE
      generic-csv.ts  # 兜底：远端 CSV/URL 拉取（无 API 的联盟）
```

统一接口（能力声明式，不同联盟支持度不同 → 明确降级）：

```ts
export interface NetworkConnector {
  id: string;
  capabilities: ReadonlySet<"offers" | "conversions" | "balance" | "stats">;
  listOffers(ctx): Promise<ConnectorOffer[]>;        // id/name/url/payout/currency/status/caps
  listConversions(ctx, range): Promise<ConnectorConversion[]>; // id/clickId/status/revenue/ts
  getBalance(ctx): Promise<{ balance; pending; currency; asOf }>;
}
```

### 2.3 四个端点（直接对应业务动作）

| 端点 | 业务价值 | 复用现有底座 |
|---|---|---|
| `POST /api/admin/networks/:id/sync-offers` | 联盟建完 offer，一点即同步 | 复用 #544 upsert（幂等键 name+network_id）+ partial-update |
| `POST /api/admin/networks/:id/sync-conversions` | 补漏回传（postback 丢失时兜底拉取） | 复用 conversion ledger + 入账幂等 |
| `GET /api/admin/networks/:id/balance` | 待收款可见 | 新表/新列（lead 走 d1-migrations） |
| `GET /api/admin/networks/:id/reconcile` | **外部对账**：联盟上报 vs tracker 实收 | 扩展 `reconciliation.ts` 为双源对照 |

### 2.4 为什么这是「深度」而非「宽度」

- **不是加一个页面**，而是把「数据从联盟流进来」这条链路打通：offer 供给侧自动化 → 转化供给侧兜底 → 资金侧可见 → 差异可解释。
- 与 #753 的额度目标**同向**：`sync-conversions` 只在差异窗口按需拉取（不是轮询全量），并用 KV 缓存 `balance`（TTL 5–15 min），避免新增高频外呼。
- 与 #662 报表口径**互补**：外部对账差异表成为「口径是否可信」的独立证据，而不是靠内部自证。

### 2.5 分期（先做最痛的）

- **P1（下批就做）**：`connector/types + registry + secrets` + **generic-csv 适配器**（零外部依赖，立刻可用）+ `sync-offers` + `sync-conversions`。用 generic-csv 先把「同步」这条链路跑通并测透。
- **P2**：首个真实联盟适配器（建议 Affise，API 文档公开、返回结构稳定）+ `balance` + `reconcile`。
- **P3**：多适配器（TUNE/Everflow/CAKE）+ 定时自动同步（复用 #663 cron 隔离）。

> ⚠️ 需你确认：真实联盟适配器需要 API 凭据。没有凭据时我会先交付 generic-csv + 接口层与测试，并声明凭据依赖。

---

## 三、交互效率优化（对应要求 b）—— 最少点击

按「每天最多次数的动作」排序，给出可执行的最小点击改造：

| # | 现状点击路径 | 目标 | 落地项 |
|---|---|---|---|
| 1 | 列表 → 看 source/LP → 点进详情 → 找 flow → 改 | **0 次跳转** | #677 EntityRefLink：表格内实体名可点直达（已就绪、11 处纯文本待接） |
| 2 | 想改某行某字段 → 进编辑器 → 找字段 → 保存 | **行内编辑** | 表格行内 quick-edit（复用既有 PATCH），只开 3 个高频字段（status/cap/payout） |
| 3 | 切页面靠导航菜单层层点 | **Cmd/Ctrl+K 直达** | Spotlight 命令面板（`@mantine/spotlight` 已在依赖），索引实体/页面/动作 |
| 4 | 批量停用要逐行进编辑器 | **已解决** | #767 批量 Enable/Disable/Clone/Delete |
| 5 | 找「哪个差」要自己翻报表 | **一键定位异常** | 列表行内红/绿信号 + 「异常项」快捷筛选（低 CTR/0 转化/回传差异） |
| 6 | 每次建 Flow 重复填一堆相同配置 | **模板一键套用** | Flow/Schema 模板库（复用 #146 附近已有模板概念） |

优先级：**#677（零风险、立刻见效）> 行内编辑 > Spotlight > 异常信号 > 模板库**。

---

## 四、工具与技能化（对应要求 c）—— 已落地

**交付循环脚本**（解决 §一 B 的四类重复坑）：

`ops/scripts/dev/module-deliver.mjs` —— 一条命令跑完「建 worktree → junction → 全量校验 → 提交 → PR → 等 CI → 判定阻塞/非阻塞 → 合并 → 关 issue」。

关键内置（每一条都对应一次真实踩坑）：
- 校验一律跑 **`tsc` 根 + `tsconfig.web.json` 双配置** + `eslint .` + `prettier --check .`（不再只查单文件）
- CI 判定区分 **4 个阻塞门禁**（quality/unit/qa/cloudflare）与**非阻塞**（e2e flake / perf / codex）
- 自动 rebase 到最新 origin 并报告「基线是否落后」

另配：
- `ops/scripts/dev/issue-triage.mjs` —— 按最新时间拉开放 issue 并输出分类表（本次分类即由它生成）
- 技能卡：仓库已有 `track-delivery` / `track-quality` / `d1-migrations`；本计划补充「DO schema 演进 ADR」待写

---

## 五、38 条开放 issue 重新分类（按业务流）

### C1 核心链路：点击 → 归因 → 转化 → 对账（11 条｜最高价值）
`#664` 302 冷击链路｜`#622` 依赖查询三态（P1）｜`#630` 定向失效 vs 热 Cache 旧填回｜`#623` 巡检复用 D1 投影｜`#628` S2S 翻页有界复用｜`#640` 转化导入越界领取｜`#545` 点击上下文 7d TTL｜`#584` Sub ID 30 槽 parity｜`#108` Offer 类型/Landing preload 残留｜`#720` 三条性能门禁｜`#443` 边缘基线缺失

### C2 数据可信：报表与对账口径（7 条）
`#662` 报表口径与对账可信度｜`#492` Create 报表构建器｜`#494` Clicks 异步大数据导出｜`#537` 对标 sweep 归并（epic）｜`#555` 表格体验（epic）｜`#554` 表格 sticky/滚动复核｜`#677` EntityRefLink 内联直达

### C3 运营工作台：对象与页面效率（10 条）
`#538` 批量动作补 Report｜`#543` Landing ZIP（已交付核心，余 bound-domain 映射）｜`#614` Offer 工作台权限呈现｜`#616` 分片导入断点续｜`#617` Domains 手动复检｜`#530` Simulate/DeleteStats 裁决｜`#500` Settings·Bots｜`#676` DataTable 全局化｜`#668` 旧列表下线/EntityEditor 拆分｜`#681` 图标体积

### C4 安全与合规（3 条）
`#666` 回传密钥/会话鉴权（timing-safe/吊销/限流）｜`#683` 未授权图片与付费数据底座｜`#682` 公网入口收敛/Cron 上限（亦属 C5）

### C5 平台额度与运维（4 条）
`#665` CF 原生能力（Placement/bookmark/限流/采样）｜`#663` 定时任务隔离/保留/rollup｜`#670` 发布工具链精简｜`#605` T3 provider 路由

### C6 架构治理与瘦身（3 条）
`#753` V2 极限优化（权威）｜`#719` 架构规范（权威）｜`#669` 死代码/skills 漂移清理

### C7 新增（本次评审产出，待建票）
**Network Connector 联盟 API 集成层**（§二）—— 对应你的深度拓展要求 (a)

---

## 六、推进批次（写集互斥 ≤2 并发）

| 批次 | 内容 | 理由 |
|---|---|---|
| **B10** | `#677` EntityRefLink + `#622` 依赖查询三态 | 前者零风险高感知；后者 P1 正确性，写集不冲突 |
| **B11** | **Network Connector P1**（types/registry/secrets + generic-csv + sync-offers/conversions） | 你的核心诉求，价值最高 |
| **B12** | `#630` 定向失效传播 + `#623` 巡检复用 | 同属缓存家族，与 #622 一脉 |
| **B13** | `#492` Create 报表构建器 + `#494` 异步导出 | 报表家族 |
| **B14** | `#666` 安全加固 + `#682` 公网收敛 | 安全批次（需 QA 把关） |
| **B15** | 行内编辑 + Spotlight（交互效率） | 依赖 #676/#668 前端收敛 |

> 每批走 `module-deliver.mjs` 全自动闭环；合并后关票并更新账本 `docs/sdd-session-ledger.md`。
