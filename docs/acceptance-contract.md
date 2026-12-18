# 验收契约（四项核心指标）

> 本文件定义**可测量的验收标准**。它是产品需求，不是角色分工；不含协作流程。
> 协作与完成定义见 [`AGENTS.md`](../AGENTS.md) §4 / §5。
>
> **基线**：`main` @ `5bd4cb8e` · **最后核对**：2026-12-17（仅 §2.1 与 §五 的 302 首跳行更新；其余指标沿用 2026-12-10 评审结论）
> **本文件是验收规划，不是达标报告。** 实时状态以 GitHub Issue 为准。

## 一、通用纪律

### 1.1 证据四要素

任何引用到验收、性能、质量结论的数字，**缺任一要素即不可引用**：

| 要素 | 说明 |
|---|---|
| 基线 | 精确 commit / 部署 version（不是分支名） |
| 核对日期 | 观测发生的日期，不是写文档的日期 |
| 观测口径 | 客户端首跳 / Worker 内部 / 实验室（lab）——三者不可互换 |
| 样本量与分组 | N、冷/热/未知缓存来源分组、并发数、地域/colo |

### 1.2 分层记账，互不冒充

| 层 | 能证明 | 不能证明 |
|---|---|---|
| 本地 fixture / workerd | 逻辑正确、往返契约、迁移可重建 | 真实边缘延迟、真实 D1 会话、DO 跨区 |
| 真实远端读写 | 数据链路通、字段落库 | 性能达标、生产版本正确 |
| CI 绿 | 回归未破 | 业务验收、性能 |
| 部署成功 + `/api/health` | 版本已上线 | 点击、转化、全流程 |

`health` 200 **不代表**业务正常（D1 不可达时仍返回 200，见 [#1196](https://github.com/isuyee88/keitaro-benchmark-cf/issues/1196) 相关发现）。

### 1.3 范围与复用

- **模块全检**：本轮模块的全部验收项 100% 有结果；必需项全通过。`skip` / `blocked` **不算通过**。
- **依赖抽检**：每个行为改变的直接共享依赖至少一个正例 + 一个边界/故障例；缓存与归因传递边追到最终消费者。
- **证据复用**：候选、脚本、环境/绑定、fixture、产物、口径与有效窗口全部一致才可复用。脚本 / fixture / 迁移链 / Git tree / 产物任一变化 → 对应证据失效。
- 不因单次修复扩大成无关的全量验收。

---

## 二、四项核心指标

### 2.1 首跳性能

**硬目标：客户端从发起请求到收到首跳响应头 `P95 < 200ms`，不跟随 302。**

- 每条样本还必须：返回 302、目标是预期 origin + path、归因参数正确。超时 / 非 302 / 错目标任一出现，该窗口**不通过**，且**不得剔除失败样本后计算达标**。
- Worker 内部耗时**单列报告**，不能替代客户端口径。
- 测量前固定：地区 / colo、代理与网络、连接复用、版本、fixture、请求形状、缓存状态、并发、写入预算。
- 每个声称达标的地区 / 业务 / 冷热场景至少 **200 个请求**，用 nearest-rank P95，同时报 P50 / P99 / 错误率 / 样本数。
- **冷、热、混合、未知缓存来源分开报告**；不得用热样本稀释冷击。预算不足时保留"缺验收"，不擅自加流量或 purge 凑冷击。

> **当前状态（2026-12-10 核对）**：**未取得达标证据**。线上 AE `d7` p95 ≈ 403ms、冷 isolate 首击 ≈ 728ms；客户端口径 944–1235ms。缺口跟踪：[#1187](https://github.com/isuyee88/keitaro-benchmark-cf/issues/1187)。
> 探针：`ops/scripts/dev/latency-probe.mjs`（严格模式）+ `latency-probe-evidence.mjs`（证据格式）。
>
> **2026-12-17 更新（单地域 400 样本）**：海外 US GitHub Actions runner 客户端首跳 **Warm n=400 P95 41.38ms**（Warm-Fresh 44.80ms / Warm-Returning 26.17ms，各 n=200；405/405 返回 302；热路径缓存 100%，Warm 0 D1 / 0 KV）→ **单地域（US 单探测点）warm 达标**。**未达标 / 未验证**：Cold n=5 P95 1232.88ms（样本量不足 200，仅参考、不构成冷启动达标）、Workers 配额 `quotaPassed=null`（Server-Timing 估算，未对账）、多地域未测；探针 `verdict.allPassed=false`（原因仅配额未核验），且 workflow 未加 `--strict`，run success 不等于验收通过。**多地域验收、冷启动达标与配额对账仍待完成**，缺口继续由 [#1187](https://github.com/isuyee88/keitaro-benchmark-cf/issues/1187) 跟踪。证据：[`docs/evidence/2026-12-17-overseas-perf-400.md`](evidence/2026-12-17-overseas-perf-400.md)。2026-12-10 的 403ms / 728ms / 944–1235ms 为历史口径，保留不改写。

### 2.2 缓存一致性与精确失效

先盘点**所有**实际存在的层（memo、Cache API、KV、容量/负缓存、运行快照、D1、前端 query cache），区分应用分层与 Cloudflare Tiered Cache；每层记录 key / scope / revision / TTL / 依赖 / 触发 / 降级 / 观测 / 成本。**D1 仍是配置事实源。**

- 预声明期望影响集合 `E`，实测被逻辑失效集合 `I`：正常路径 **遗漏 `|E−I| = 0`、误伤 `|I−E| = 0`**；`E` 为空时保持不变。
- 引用追到最终跳转：Offer 直接 / 池 / schema / default 引用，以及 Flow、Campaign、Landing、容量的实际消费者。
- **旧并发写入 / 填充不得覆盖新版本或复活旧值。**
- 全局 fallback 单列降级：记录扩大集合、原因、回源成本，**不算**精准失效通过。
- 必须冻结 `T_visible`（保存成功 → 声明读者可见的上界）：管理端同会话读己之写；普通路由跨位置短暂陈旧以 30s 为设计预算；停用 / 安全限制以 **0 次违规放行**为目标。这些是项目目标，**不是 Cloudflare SLA**。
- 逐层报 hit / lookup、流量占比、回源次数每点击、年龄、成本。不设脱离负载的 100% 命中率；完全预热且无编辑的基准下配置缓存读 D1 = 0。

Offer URL 更新矩阵至少覆盖：多引用全读新值、无关 Campaign 不受影响、多 isolate / colo、先读不存在再创建、连续编辑、依赖查询/写回失败与大扇出、旧并发填充、归档恢复、容量配置与回滚。

### 2.3 Flow 过滤与重新分配

- 已注册运算符覆盖率 **100%**；每种有命中 / 不命中 / 缺失 / 非法 / 边界五类用例。
- 三值逻辑（`match` / `no_match` / `unavailable`）：组级 AND / OR 覆盖全部组合；行级 `IS_NOT` 单独验证（缺失输入仍为 `unavailable`）；**不凭空增加组级 NOT**。
- UI → API → 持久化 → 消费者语义一致；未知**不得**被当作正常匹配。
- 权重归一和为 1；禁用 / 不合格 / 容量耗尽目标分配 = 0；无合格目标时走显式 fallback 且不死循环。
- 确定性随机种子覆盖全部目标与区间边界；随机统计只作补充，须预先冻结 n、二项置信区间 / 多重比较方法——**不得失败后换种子凑绿**。
- 并发容量、sticky、重新配置、跨 Campaign 逐项验证，最终分配与归因相符。

> `limit_clicks` 的 AE 采样与摄取延迟会导致**超投**，它**不能**当计费 / 容量账本。硬性容量以 DO 原子预留为准。

### 2.4 转化归因

在声明的归因窗口 / 保留期 / 故障边界内，同一受控 fixture 作用域中，已接受的合法唯一回调集合 `A` 与去重后的 D1 事实 `F`，到恢复期限后必须 **`|A−F| = 0` 且 `|F−A| = 0`**——既不漏记也不多记。

- 使用明确的 网络 / 作用域 / tid 身份键与最终状态；不混入窗口外既有数据或重复状态通知。
- 重复回调新增事实 = 0；错误 Campaign / Offer / clickId 关联 = 0；金额 / 币种 / 状态符合网络合同。
- **未收到的外部回调不能伪称已处理；未持久化的 ack 不得假成功。**
- 链路验证：真实点击 → Landing / CTA → 最终 Offer → 合法回传 → D1 / outbox → 重试 → 报表 / 导出。
- 必须覆盖：并发重复 tid、乱序状态、下游超时 / 进程中断、跨 Campaign 冒用、上下文 cache miss、窗口内 / 边界 / 窗口外、隐私关闭、历史数据。
- 结果必须是**持久化匹配**或**显式** `pending` / `unavailable` / `expired` / `rejected`；禁止静默丢弃。
- 恢复期限须在验收表写具体秒数并演练，不无限等待隐藏失败。
- **D1 事实 / outbox 才是精确对账范围**；AE 可能采样，须披露采样率、字节预算、延迟与缺失，**不能当无损事实证明**。

---

## 三、Web 外观、交互与规范

标准依据：[WCAG 2.2](https://www.w3.org/TR/WCAG22/) AA 适用条款、[WHATWG HTML](https://html.spec.whatwg.org/multipage/)、HTTP [RFC 9110](https://www.rfc-editor.org/rfc/rfc9110) / [RFC 9111](https://www.rfc-editor.org/rfc/rfc9111)。草案与建议不自动成为阻断项；证据须记录版本、适用条目与查询时间。

- 关键任务成功率 **100%**；严重 / 阻塞交互缺陷 = 0。
- 固定桌面与窄屏、中英与主题状态下：无控件遮挡、无非预期横滚、可键盘完成、焦点可见。
- 对比度按 WCAG 条目及例外实测；**自动扫描零 serious / critical 不能替代**人工键盘与语义验证。
- 外观以已确认基线 + 几何 / 功能规则判定，不用任意全屏像素阈值阻断动态数据。

### 3.1 Core Web Vitals

按设备类别真实用户 P75：**LCP ≤ 2.5s、INP ≤ 200ms、CLS ≤ 0.1**（阈值依据 [web.dev](https://web.dev/articles/defining-core-web-vitals-thresholds)）。

- 无 RUM 则标**未测**；实验室任务单列。
- **TBT / Lighthouse 分数不能冒充 INP。**
- 已登录管理台桌面与移动 Lighthouse 四类原始分 **> 90** 目标继续适用（须真实已登录任务页，不是匿名 `/login`）。
- SEO 与访问控制冲突时保留鉴权 / 索引策略，并逐条说明不适用项。

### 3.2 交互效率

与 Keitaro 在同条件（同语言、同视口、同起点、同输入）下测：成功率、完成时间、点击 / 触控次数、桌面指针路径长度（CSS px）、滚动次数。固定任务含：引用对象的内联创建、Flow 保存重开、报表筛选、转化追查。

> 没有可复现的行业样本时，**只报告与 Keitaro 的成对比较**，不推断行业平均，不虚构领先比例。

---

## 四、官方依据（不是无限期平台承诺）

开工时重新核验适用版本。

- [KV 一致性](https://developers.cloudflare.com/kv/concepts/how-kv-works/)：跨位置更新可能 60s 或更久，版本键同样受影响。
- [KV 读取](https://developers.cloudflare.com/kv/api/read-key-value-pairs/)：最小 `cacheTtl` 为 30s；[写入 expirationTtl](https://developers.cloudflare.com/kv/api/write-key-value-pairs/) 最小 60s。读取 TTL **不是**全球可见保证。
- [Cache API](https://developers.cloudflare.com/workers/reference/how-the-cache-works/)：仅当前数据中心，`delete` 不等于全球失效，不参与 Tiered Cache。
- [D1 读复制](https://developers.cloudflare.com/d1/best-practices/read-replication/)：Sessions 以 bookmark 提供会话顺序一致，**不能证明缓存已失效**。
- [DO SQLite 存储](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/)：可按对象串行 / 事务；跨对象或 D1/KV 不自动组成原子事务。
- [Web Vitals](https://web.dev/articles/vitals) · [WCAG 2.2](https://www.w3.org/TR/WCAG22/) · [HTML](https://html.spec.whatwg.org/multipage/) · [HTTP 语义](https://www.rfc-editor.org/rfc/rfc9110) · [HTTP 缓存](https://www.rfc-editor.org/rfc/rfc9111)

---

## 五、尚未达标的项目一览

| 指标 | 目标 | 状态（302 首跳行 2026-12-17 更新；其余为 2026-12-10 评审） |
|---|---|---|
| 客户端 302 首跳 | P95 < 200ms | ⚠️ **单地域 warm 通过**：US GitHub runner Warm n=400 P95 **41.38ms**（Warm-Fresh 44.80ms / Warm-Returning 26.17ms，各 n=200；405/405 302；缓存 100% memo）；**多地域未测、冷启动未达标**（Cold n=5 P95 1232.88ms，样本量不足）、**配额未核验**（`allPassed=false`）；见 [`2026-12-17-overseas-perf-400.md`](evidence/2026-12-17-overseas-perf-400.md) |
| 已登录 Lighthouse 四类 | > 90 | ❌ 无已登录测量（唯一自动化只测匿名 `/login` 且非阻塞） |
| CWV P75 | LCP ≤ 2.5s / INP ≤ 200ms / CLS ≤ 0.1 | ❌ 无 RUM，未测 |
| WCAG 2.2 AA | 适用条款通过 | ⚠️ 有 axe 用例但无 CI 执行 |
| 缓存精确失效 | `\|E−I\|=0` 且 `\|I−E\|=0` | ⚠️ 有实证路径（`docs/evidence/2026-12-07-capacity-propagation.md`），但容量层 TTL 与论证矛盾，见 [#1187](https://github.com/isuyee88/keitaro-benchmark-cf/issues/1187) |
| 转化对账 | `\|A−F\|=0` 且 `\|F−A\|=0` | ⚠️ 90 天后不可验（AE 保留期），且 I1 为同表自比 |

> 上表除「客户端 302 首跳」外的行均为 2026-12-10 评审结论，未在 2026-12-17 重新核验；302 首跳行只主张单地域 warm 达标，不主张多地域、冷启动或配额达标。

完整证据与缺口见 [`docs/reviews/audit-2026-12-10/SUMMARY.md`](reviews/audit-2026-12-10/SUMMARY.md) 与父 Issue [#1185](https://github.com/isuyee88/keitaro-benchmark-cf/issues/1185)。
