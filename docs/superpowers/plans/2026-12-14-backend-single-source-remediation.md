# 后端单一事实源与业务规则去重实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans or superpowers:subagent-driven-development. 每个任务先写失败测试，再做最小实现；不得以“看起来重复”为由直接删除行为。

**Goal:** 消除后端同一业务规则的并行实现，把稳定规则收敛到有明确输入、输出、错误语义和所有者的模块，同时保留兼容入口、有意差异和真实请求独有的副作用。

**Architecture:** 采用 Ports & Adapters。纯业务规则放在 `src/lib` 或 `src/core` 的无副作用模块；路由、KV、D1、Durable Object、Analytics Engine 和外部连接器只做边界适配。迁移期允许旧入口存在，但旧入口只能转换输入并调用唯一规则，不能继续保存第二份算法。

**Tech Stack:** TypeScript、Cloudflare Workers、D1、KV、Analytics Engine、SQLite Durable Objects、Vitest、Node test runner。

**Spec:** [目标态蓝图](../specs/2026-12-12-next-gen-tracker-design.md) · [Strangler 决策](../specs/2026-12-12-tracker-v2-strangler-architecture.md) · [观测、身份与归因](../specs/2026-12-12-observability-identity-and-attribution-telemetry.md) · [全项目计划](2026-12-13-tracker-strangler-program.md)

## 全局硬约束

- 一个业务规则只有一个实现所有者；调用方可以有不同的适配器、策略和错误映射。
- 不新增 `_v2`、`_new`、`_legacy`、`_copy` 平行实现。兼容入口必须委托同一规则。
- 不因去重改变金额、状态、归因、容量、隐私、权限、错误码、URL、缓存键或历史数据语义。
- 写入保持原子性：转化、归因、容量计数、上下文任务和 outbox 的提交顺序及回滚边界不得改变。
- 真实点击独占预留、释放、访客绑定、转发和归因写入；纯决策、模拟和影子不得获得这些副作用。
- 清理前必须完成静态/动态引用、历史数据、配置、测试、文档和 Issue 依赖核查。
- 每个切片都要有 RED→GREEN、目标回归、类型检查、独立复核和可回退路径。

## 证据边界与扫描方法

- 核对日期：2026-12-14 Asia/Shanghai。
- 基线：`4958223dd0cf8c25964791527150d09ebd23e238`，Windows 隔离工作树 `refactor-tracker-strangler`，含未提交候选。
- 线上样本：`n=0`；本计划不包含性能、部署或生产数据验收。
- 扫描命令：在仓库根目录运行 `node ops/scripts/dev/review-backend-duplicates.mjs`。
- 扫描范围：Git 跟踪的 `src/**/*.ts` 与 `shared/**/*.ts`，排除 `.test.ts`、`.spec.ts`、`.d.ts`。
- 本次结果：315 个文件、2,317 个函数、80 组跨文件同名函数、31 组跨文件精确函数体、130 对相似形状候选。
- 语法树扫描只能发现名称、结构和精确文本线索，不能证明业务语义相同；每个候选都必须在下文归类为“合并”“保留适配”“保留策略差异”或“待验证”。

## 单一事实源判定规则

| 分类 | 判定条件 | 处理方式 |
| --- | --- | --- |
| 同一规则重复 | 输入语义、输出语义、错误语义和副作用相同，仅变量名或文件位置不同 | 提取一个原语或用例，旧调用方改为委托 |
| 同一规则的适配器 | 核心算法相同，但外层负责 URL、KV、DTO、权限、默认值或错误映射 | 保留薄适配器，核心只保留一份 |
| 有意策略差异 | 业务上必须不同，例如导入插入与回传更新、成功空结果与查询失败 | 共享事务/解析原语，策略显式命名并分别测试 |
| 迁移期双路径 | 新旧数据源或运行模式仍需兼容，尚无完整退役证据 | 用 port 隔离，先做等价性，再逐入口迁移 |
| 偶然相似 | 只有代码形状相似，输入、错误或副作用不同 | 不改；必要时加命名和边界测试 |

## 已确认问题与目标责任

| ID | 优先级 | 问题与证据 | 根因和影响 | 唯一责任模块 |
| --- | --- | --- | --- | --- |
| B01 | P0 | [常规轮换](../../../src/lib/click-flow-select.ts#L33-L65) 与 [内核轮换](../../../src/core/click-kernel/evaluator.ts#L49-L98) 分别实现排序、哈希、weighted/random/sequential | 纯核抽取时没有复用已有选择器；同一种子、权重、position 或零权边界可能产生不同结果 | `src/lib/click-flow-select.ts` |
| B02 | P0 | [导入写入](../../../src/lib/conversions.ts#L343-L370) 与 [回传写入](../../../src/lib/conversions.ts#L498-L540) 重复组装 outbox、容量、上下文、归因和读回 | 两个入口分别演进；语句顺序或结果索引改动容易只修一侧 | `src/lib/conversions.ts` 内共享事务组装器 |
| B03 | P0 | [点击 Landing 宏](../../../src/lib/landing-cta.ts#L3-L125) 与 [站点宏](../../../src/lib/landing-site/macros.ts#L15-L225) 重复宏正则、上下文映射、随机宏、阻断元素、惰性属性和转义 | DOM 路径与纯文本路径分别复制安全边界；一处修复可能遗漏另一处 | 新增 `src/lib/landing-macro-contract.ts` |
| B04 | P0 | `sha256Hex` 四份、恒定时间比较两份、Base64URL 编解码多份；部分实现会 trim/lowercase，部分抛错，部分返回 null | 安全原语缺少统一错误和规范化策略；直接合并会改变身份、签名或 Cookie 兼容性 | 新增 `src/lib/crypto-primitives.ts` |
| B05 | P1 | [runtime versions](../../../src/lib/runtime-versions.ts#L42-L67) 与 [delivery versions](../../../src/lib/runtime-delivery-versions.ts#L127-L156) 的 canonical、digest、严格解析重复 | 两个版本模型分别复制稳定序列化和摘要；序列化漂移会改变版本 ID | 新增 `src/lib/runtime-version-codec.ts` |
| B06 | P1 | progression 的 `record`/`numeric` 在 query、report、landing metrics、rollup 中重复 | 同一 AE 响应解析规则散落；畸形值可能被不同页面解释为 0 或 null | 新增 `src/lib/progression-values.ts` |
| B07 | P0 | HTML 属性和 JavaScript 字符串转义在 click-response、landing-alias、landing-preload、redirection 中重复 | 输出安全边界存在多份；新增字符或上下文容易漏转义 | 新增 `src/lib/output-escaping.ts` |
| B08 | P1 | source/network connector 重复 `readJson`、`preserveLastSync`，数字清洗和同步策略相似但返回语义不同 | 两个业务域复制通用边界；直接共用类型会混淆流量源与联盟网络策略 | 新增 `src/modules/connector-shared/` |
| B09 | P0 | 点击在有 D1 时读 [LiveConfig](../../../src/lib/live-click-config.ts#L293)，无 D1 时读 [KV 快照](../../../src/lib/click-legacy-snapshots.ts#L42)；入口同时维护两套装配 | Strangler 迁移期双数据源缺少显式 port；配置事实源和兼容快照边界容易混淆 | 新增 `RoutingConfigPort`，保留两个 adapter |
| B10 | P0 | [真实点击](../../../src/routes/click.ts#L1439)、灰度纯核、影子和模拟共享过滤器，但候选、绑定、容量和副作用编排仍分散 | 规则求值已部分共享，流程所有权未完全统一；已出现限量、绑定、IP 信誉和代次差异 | `FlowDecision` 用例 + 真实请求 effect adapter |
| B11 | P1 | `CachedReader`、`TieredCache`、live-config、bundle、capacity 各自管理读策略和刷新状态 | 读机制与领域一致性策略混在消费者中；不能把统一缓存类当作统一业务一致性 | 通用读端口 + 各领域 consistency policy |
| B12 | P2 | `GlobalUniqueShard` 与 `UniqueShard` 的 alarm 方法体精确相同，另有 `noStore`、`round2`、`toHex` 等精确重复 | 小型原语散落；重复本身风险较低，但会掩盖语义变化 | 各自领域内共享 helper，不建立万能 utils |

## 必须保留的适配器和策略差异

以下项目不是已确认冗余，不能在去重时误删：

- `click-route-helpers.resolveClickCost` 是路由参数装配器；`cost-model.resolveClickCost` 是唯一成本算法。保留包装关系。
- `click-route-helpers.flowMatches` 把旧维度转换为 `NormalizedClickInput`；内核 `flowMatches` 消费 bundle flow 和依赖。名称相同但输入端口不同。
- 导入使用 insert-on-conflict-do-nothing；回传使用同 tid 合法更新和状态迁移。共享事务组装，不共享状态策略。
- CAPI 的哈希会 trim/lowercase；API key、网络 key 和文件摘要不能自动套用同一规范化。
- JWT 解码失败应抛错；签名 Cookie 解码失败返回 null。共享 Base64URL 原语，保留错误包装。
- source 与 network connector 的配置、凭据、同步策略和业务字段不同；只共享 JSON、引用、时间和数值等边界原语。
- KV 旧快照与 D1 LiveConfig 在迁移期都可能是兼容输入；未证明生产入口和历史数据前不得删除任一 adapter。
- Flow 行内 Offer 抽样与 Flow 间轮换使用不同种子和标识，不强行共用同一业务选择器。

## 目标接口

### B01 常规 Flow 轮换

```ts
export type FlowRotation = "weighted" | "sequential" | "random";

export interface RotatableFlow {
  flowId: string;
  state: string;
  position: number;
  weight: number;
}

export function selectRegularFlow<T extends RotatableFlow>(
  candidates: readonly T[],
  rotation: FlowRotation,
  seed: string,
): T | null;
```

- 统一过滤 active、position 稳定排序和 `hash32`。
- weighted 只消费正权重；全零权重返回 null。
- random 忽略权重但保持 active 过滤。
- sequential 返回 position 最小者，相同 position 用 flowId 稳定排序。
- Offer 行抽样继续使用自己的种子，不调用该接口。

### B02 转化事务组装

```ts
interface ConversionCommitPlan {
  primary: D1PreparedStatement;
  outbox?: D1PreparedStatement;
  capacity: D1PreparedStatement[];
  contextJob: D1PreparedStatement;
  attribution?: D1PreparedStatement;
  persisted: D1PreparedStatement;
}

interface ConversionBatchPositions {
  primary: number;
  attribution: number | null;
  persisted: number;
}

async function executeConversionCommit(
  db: D1Database,
  plan: ConversionCommitPlan,
): Promise<{ batch: D1Result[]; positions: ConversionBatchPositions }>;
```

- 两种入口只负责生成不同 `primary` 和 attribution 策略。
- outbox、容量、上下文、归因、读回的顺序由组装器统一。
- 结果读取使用命名位置，不再依赖 `at(-1)`、`at(-2)` 的隐含约定。
- 任一语句失败仍整批回滚；不引入双写或补偿写。

### B03 Landing 宏契约

```ts
export const LANDING_MACRO_PATTERN: RegExp;
export const LANDING_BLOCKED_ELEMENTS: ReadonlySet<string>;
export const LANDING_INERT_ATTRIBUTES: ReadonlySet<string>;

export function generateLandingRandomMacro(): string;
export function resolveLandingContextMacro(
  context: LandingMacroContext | undefined,
  key: string,
): string | undefined;
export function escapeLandingHtmlText(value: string): string;
```

- 两个 HTML walker 保留，因为 DOM 重写与流式字符串扫描的边界不同。
- 宏语法、上下文键、随机生成、阻断元素、惰性属性和转义只定义一次。
- 未提供值继续保留原宏；不得把 undefined 转成空串或零。

> 进度（2026-12-14）：一阶段（PR #1486，排队）已把 token/正则/字母表/阻断/惰性/随机宏收编至 `src/lib/landing-macro-contract.ts`；
> 二阶段将把 Two 个 `resolve*ContextMacro`（landing-cta 的 `context?:` 版与 landing-site 的 `input` 版，除 `!context` 守卫外逐字节同构）
> 归并为计划签名 `resolveLandingContextMacro(context|undefined, key)`：内部共享 `DIRECT_MACRO_FIELDS` 映射 + sub_id 直读/子映射回退，
> `random → source.random ?? generateRandomMacro()`；`!context` 守卫保留在各 walker 调用点（不塞进共享体）。待 #1486 合流后实施。

### B04 安全原语

```ts
export async function sha256Bytes(bytes: Uint8Array): Promise<Uint8Array>;
export async function sha256HexBytes(bytes: Uint8Array): Promise<string>;
export async function sha256HexText(value: string): Promise<string>;
export function constantTimeEqualBytes(a: Uint8Array, b: Uint8Array): boolean;
export function base64UrlEncode(bytes: Uint8Array): string;
export function base64UrlDecode(value: string): Uint8Array;
export function tryBase64UrlDecode(value: string): Uint8Array | null;
```

- 原语不做业务规范化；CAPI trim/lowercase 由 CAPI wrapper 明确执行。
- 恒定时间比较统一长度处理和零长度行为；不得用 `===` 比较签名或密码摘要。
- 抛错版与 null 版分别保留，调用方不得把 null 静默转成空字节。

### B05–B08 其他原语

```ts
export function canonicalJson(value: unknown): string;
export async function runtimeVersionDigest(value: string): Promise<string>;
export function parseStrict<T>(schema: ZodType<T>, input: unknown, error: () => Error): T;

export function isRecord(value: unknown): value is Record<string, unknown>;
export function parseNonNegativeSafeNumber(value: unknown): number | null;

export function escapeHtmlAttribute(value: string): string;
export function escapeJavaScriptString(value: string): string;

export async function readJsonObject(request: { json(): Promise<unknown> }): Promise<Record<string, unknown>>;
export function parseNumericText(value: string): number | undefined;
export function preserveLastSync<T extends { lastSyncedAt?: string; lastSyncStatus?: string; lastSyncSummary?: unknown }>(
  previous: T | null | undefined,
): Partial<T>;
```

## 分批实施

### 批次 0：冻结基线与所有权

**文件：** `ops/scripts/dev/review-backend-duplicates.mjs`、本计划、全项目计划。

1. 保存扫描输出、Git HEAD、工作树差异和命令退出码。
2. 为 B01–B12 建立调用方清单：静态 import、动态 import、测试替身、配置键、历史 API、文档和 Issue。
3. 每个规则标记 owner、输入、输出、错误、副作用、兼容入口和可删除条件。
4. 对“精确重复”先确认领域相同；对“相似形状”必须写业务反例后再决定。
5. 验收：扫描可重跑；同一基线结果稳定；没有把同名适配器误标为待删除。

### 批次 1：低风险纯原语

**范围：** B04、B05、B06、B07。

1. 先为 SHA-256、恒定时间比较、Base64URL、canonical JSON、严格解析、数值解析和输出转义写表驱动测试。
2. 每个原语至少覆盖空输入、零长度、非 ASCII、非法编码、边界数值、重复键顺序、危险 HTML/JS 字符。
3. 新模块只接收值，不访问 D1/KV/AE/DO，不写日志，不改变业务默认值。
4. 逐文件替换调用方；保留 CAPI、Cookie、JWT 等 wrapper 的规范化和错误语义。
5. 每完成一个原语，运行直接测试和所有调用方测试；失败时只回退该原语，不回退其他已验证切片。

**验收命令：**

```text
node node_modules/vitest/vitest.mjs run <new-tests> <all-direct-callers> --silent
npm run typecheck
node node_modules/eslint/bin/eslint.js <changed-files>
git diff --check
```

### 批次 2：选流与 Landing 宏

**范围：** B01、B03。

1. 为 B01 写固定种子矩阵：weighted、random、sequential；相同 position；零权；inactive；单候选；空候选。
2. 让真实点击和纯核都调用 `selectRegularFlow`；保留真实请求的绑定、容量和回退 effect。
3. 为 B03 建立同一 HTML 语料，分别运行 DOM 路径和字符串路径，比较宏值、阻断元素、属性、注释、脚本和替换次数。
4. 共享宏契约后保留两个 walker；禁止为了“统一”引入第二套 HTML parser 或改变安全上下文。
5. 用现有点击、Landing、CTA、站点和浏览器用例验证，不以单测替代真实页面。

**停止条件：** 同种子结果变化、危险属性被展开、脚本内容变化、未提供宏被替换、真实点击预留次数变化。

### 批次 3：转化事务

**范围：** B02。

1. 建立导入/回传差异矩阵：首次、完全重放、同 tid 改状态、非法迁移、归因冲突、outbox、容量、上下文任务、失败回滚。
2. 提取共享 commit 组装器和命名结果位置；保留 insert 与 postback upsert 两个 primary 策略。
3. 先比较生成的 SQL、绑定参数和语句顺序，再验证真实 D1 batch；不得只比返回值。
4. 验证 `changes()`、outbound version、attribution conflict、transitionRejected 和 currentStatus 的现有语义。
5. 失败注入必须证明整批回滚，且重试不会重复入账或重复外发。

**验收：** `conversion-history`、`conversions-attribution`、`offer-capacity*`、`postback-outbox`、`import-conversions`、`postback.integration` 全部通过；`|A−F|=0` 的对账口径保持不变。

### 批次 4：连接器与配置端口

**范围：** B08、B09。

1. 提取 JSON 对象读取、secret ref、日期范围、数值文本和 last-sync 保留原语；source/network 策略继续分开。
2. 为 `RoutingConfigPort` 定义 `load(campaignId, readMode)`、错误分类和来源标记。
   - 已落地（PR #1492）：`RoutingConfigRead = {source:"d1-live-config", live} | {source:"kv-legacy-snapshot", campaignConfig, flows, runtimeSettings} | {source:"none", reason}`；
   - D1 adapter = `createD1RoutingConfigAdapter(env, readMode?)` 委托 `readLiveClickConfigCached`；KV legacy adapter = 快照三件套。
3. D1 LiveConfig adapter 与 KV legacy adapter 都实现 port；点击入口不再直接选择数据源。
   - 二阶段（待 #1492 合流）：click.ts 读点改经 port。**D1 adapter 需追加可选选项以保住热路径契约**：
     `opts: { onSource?(cfgSrc), cacheBase?(选择器缓存基), defer?(后台任务), observe?(配置读计数器) }`；
     错误映射保持现状：`none`+非 binding_missing → 503「Live routing configuration unavailable」，`d1-live-config,live=null` 且 DB 存在 → 404。
4. 记录每个生产入口实际使用的 adapter、配置代次、缓存来源和回退条件。
5. 只有在生产入口、历史快照、读回和回滚证据齐全后，才提出删除 legacy adapter。

**停止条件：** 旧 KV 快照仍有调用方、配置字段不等价、读模式改变、缓存代次丢失或回退不可验证。

### 批次 5：点击决策与缓存策略

**范围：** B10、B11。

1. 把选流拆成“候选决策”和“真实请求 effects”两个用例；模拟和影子只调用前者。
2. 为 unavailable、OR/IS_NOT、计数缺失、预留拒绝、访客绑定、跨 Campaign 和显式 Flow 建立决策详情。
3. 缓存端口只统一 fresh/stale/miss、singleflight、取消旧回填和定向失效；停用、同意、权限和硬容量仍由领域策略决定。
4. 逐消费者登记 key、TTL、owner、失效者、最大陈旧窗口和失败行为。
5. 迁移 live-config 和 bundle 后再评估 capacity；不把 Landing 的接入状态外推给全部消费者。

## 测试与验收矩阵

| 类别 | 必测内容 | 证据 |
| --- | --- | --- |
| 原语 | 边界、非法、编码、顺序、危险字符 | 表驱动单测和调用方回归 |
| 业务规则 | 同种子、状态转换、金额、归因、容量、权限 | 固定 fixture + 差异测试 |
| 数据访问 | SQL、绑定、batch 顺序、失败回滚 | 真实 SQLite/D1 fixture |
| 兼容 | 旧 API、别名、历史数据、旧快照 | 往返测试和负例 |
| 性能 | 点击首跳、缓存分层、查询次数 | 真实边缘分组；本地只作逻辑证据 |
| 发布 | exact-main、版本、迁移、回退 | 受控入口和部署读回 |

不得把语法相似、单测通过、类型通过或 dry-run 当作业务等价证明。

## Review Focus

1. 零长度字节、非法 Base64URL、非 UTF-8 输入不能导致签名或 Cookie 被错误接受。
2. canonical JSON 必须稳定处理对象键顺序，但数组顺序、undefined、NaN 和 BigInt 的策略必须明确。
3. 转化 batch 新增或删除语句后，命名位置和回滚结果必须仍可验证。
4. Landing 宏不得在 script/style/comment/event/href/src 中展开，缺失值不得变成空串。
5. RoutingConfigPort 切换 adapter 时，配置代次、缓存键和读模式必须一起验证。

## 回滚与停止条件

- 每个原语和规则独立 PR；回滚只恢复调用方，不删除已验证的新模块。
- 迁移期保留旧入口为委托 adapter，禁止双写。
- 任何金额、状态、归因、容量、权限、隐私或签名语义变化立即停止。
- 任何历史数据无法读回、迁移不可回滚或生产 adapter 不明确时，不删除旧实现。
- 受控发布、Cloudflare 写操作和跨服务升级不在本计划授权范围内。

## 当前 TODO

- [x] B00：冻结扫描输出、调用方和 owner；完成独立复核。
- [x] B04：统一安全原语并保留规范化/错误 wrapper。→ `src/lib/crypto-primitives.ts`（PR #1455 MERGED）
- [x] B05：统一 runtime version canonical、digest 和严格解析。→ `src/lib/runtime-version-codec.ts`（PR #1460 MERGED）
- [x] B06：统一 progression record/numeric 解析。→ `src/lib/progression-values.ts`（PR #1484 MERGED；`progression-report.ts` 两处待 #1477 合后补，见下）
- [ ] B07：统一 HTML/JS 输出转义。→ `src/lib/output-escaping.ts` 已建，PR #1461 OPEN（等待合流；合并前以实时 checks 为准）
- [x] B01：统一常规 Flow 轮换。→ `src/lib/click-flow-select.ts`（PR #1488 MERGED）
- [ ] B03：统一 Landing 宏契约，保留两个 walker。→ 一阶段 `src/lib/landing-macro-contract.ts` PR #1486 OPEN；二阶段待合流
- [ ] B02：统一转化事务组装，保留导入/回传策略。→ PR #1489 OPEN（合并前以实时 checks 为准）
- [x] B08：提取 connector 边界原语。→ PR #1490 MERGED（GitHub API 回读；本地基线 `5d07d6a3` 尚未 fetch 到该提交）
- [x] B09：建立 RoutingConfigPort 和 adapter 证据。→ PR #1492 + #1493 MERGED
- [ ] B10：拆分点击候选决策与真实 effects。
- [ ] B11：登记缓存消费者一致性策略。
- [ ] B12：处理低风险精确重复，不建立万能 utils。→ round2 PR #1491 MERGED；noStore PR #1487 OPEN；其余按 owner 推进

> 回写（2026-12-14，R15）：本轮实施前端 FE-P0a，未改后端。核对本地 main `5d07d6a3`（`git fetch` 两次网络重置，未能拉取新提交）与 GitHub API 远端 main `33d9ce55`：B01/B04/B05/B06/B08/B09 与 B12 round2 已合并，B02/B03一阶段/B07/B12-noStore 仍为 OPEN PR；OPEN PR 的合并状态与 checks 需以实际读取为准，不能据本文档代替。B04/B05/B06 已合入 main；B07 待 #1461 合流后半份即可闭环；
> B06 遗留 `progression-report.ts`regression 由排队中 #1477（decode 重构，同文件）完成后单独补——
> 刻意不同批，避免合并冲突。其余 B 项按队列推进。
