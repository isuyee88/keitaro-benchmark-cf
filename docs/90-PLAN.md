# keitaro-benchmark-cf 项目规划（阶段 0 → 2）

> 2026-11-11 Sub ID 决策：仅保留十个独立业务字段，至少五个可服务端独立筛选；实施见 `docs/db-plan.md` §2.2 / Issue #276。AE 物理列边界不扩展，旧单值数据和新槽位须版本化兼容。

> 对表 Keitaro，部署在 Cloudflare 的流量跟踪 + 落地页平台。目标：**不以更大、而以更深**——复刻 Keitaro 的页面布局/功能/交互 + 在 CF 原子原语（AE/D1/DO/KV/Workers Safe Assets）上落地最快响应、最低成本、稳定安全。
> 关联：`docs/cloudflare-architecture-research.md`（架构研究）、`docs/keitaro-recon-settings.md`（recon 走查）、`docs/industry-benchmark.md`（行业对标）。
> 依赖：CF 各原语官方最佳实践（见各节「官方依据」）。
>
> **状态说明（2026-11-04 回填）**：M1–M4 是最初的阶段划分；实际执行链已扩展为 M1–M6.5，里程碑与工作项以 `docs/m6-ui-parity-brief.md` §12 和 GitHub **Milestones / Issues** 为准。本文保留架构决策、验收基线与风险预案，不再作为里程碑的唯一来源。

---

## 0. 决策与前提（已确 / 待确）

| 项 | 状态 | 值 |
|---|---|---|
| 平台计划 | ✅ 已确 | **Workers Paid $5/月**（免费档 DO/D1/KV 日限在 1k 点击/天以上即触顶，无免费路径）——2026-11-03 已购置 |
| 技术栈 | ✅ 已确 | 单 modular Worker (Hono) + `[assets]` 托管 SPA；D1 + migrations；AE；DO(SQLite)；KV；Queues(转化后处理)；cron |
| 数据流 | ✅ 已确 | 点击→AE；转化→D1 物化；报表=AE(SQL)+D1 rollup 双查询面；ct3 签名 token 无状态归属 |
| 生产域名 | ✅ 已确 2026-11-03 | **`p.isuyee.com`**，已绑定生产 Worker（`bac6ba4`）；staging/prod 为同一 Worker + `ENVIRONMENT` 变量，无独立资源 ID（`wrangler.jsonc`） |
| SPA 托管 | ✅ 已确 | Workers Static Assets（非 Pages） |
| 仓库 | ✅ 已确 | `isuyee88/keitaro-benchmark-cf`（私有） |
| 相对 cftracking | ✅ 已确 | **彻底独立**，不继承其代码/债务；其 PRAGMA 仅作官方依据印证 |
| MCP 登录 | ✅ 已修 | 烘焙字面 token 修好 cloudflare-api(401→ok) + cloudflare-docs；`whoami` 返回账户邮箱（已验证） |

---

## 1. 里程碑链（M1-M4，含判据与假设清单）

### M1 · 骨架 + 本地可跑（阶段 1）
**可验证交付物**：新 `src/` 工程，Hono + assets + D1 migrations 空库可本地 `wrangler dev` 起 SPA 壳 + 健康检查 `/api/health`；CI(git hook) 跑 typecheck + 单测。
**继续/调整/终止判据**：wrangler dev 起 200；typecheck 0 error；`wrangler d1 migrations apply` 空 run 通过。
**假设清单**：Hono 生态在目标 Workers 版本无破坏性变更；本机 dev 网络可达 CF 资源。

### M2 · 点击热路径 + 唯一性去重（阶段 2 首段，最高优先）
**可验证交付物**：点击端点 `GET /:token` 实现 配置读(KV)+唯一性判定(DO)+AE 写+302；ct3 签发/验签服务；转化 postback 端 + D1 `ON CONFLICT DO NOTHING` 幂等。**性能验收**：TTFB<300ms（2026-11-03 用户定标）；p95 记作趋势基线。
**继续/调整/终止判据**：本地联调 302 正确、AE datapoint 落到测试数组；并发去重脚本判重率正确；**TTFB 首测≥300ms→回规划重审数据流（不继续扩功能）**。
**假设清单**：AE 写不阻塞（架构研究已依官方）；KV 30-300s 短暂陈旧可容忍；DO RTT 亚太最坏 ~200ms（[未验证] 建基线后校正）。

### M3 · 配置/报表 + SPA（阶段 2 主段）
**可验证交付物**：campaigns/flows/offers/landings/sources/networks/domains CRUD 面板；Dashboard/Trends/Clck log/Create report（AE 双查询面路由）；认证 (JWT)+权限。
**继续/调整/终止判据**：CRUD 面板操作闭环 UI 测试脚本通过；报表 SQL API 与 rollup 路由切换正确；权限校验测试通过。
**假设清单**：AE SQL API 单语句限制与列布局合约满足报表需求；报表刷新频率在 AE 读配额内（见 §超限）。

### M4 · 集成 + 运维 + 硬化（阶段 2 尾段）
**可验证交付物**：广告平台成本同步 cron；conversions postback 后处理(Queues)；R2 长期归档导出 cron（按判据开关）；WAF+rate-limit 规则；监控/告警（AE 自身 + wrangler tail）；回滚演练留档。
**继续/调整/终止判据**：集成端到端测试通过；归档导出闭环可恢复；成本与延迟落到预算/目标。

> 全局假设（贯穿）：Workers Paid 已购置；CF 免费→付费资源额度按期分档；行业基准可作 KPI 锚点（见 §行业对标）；**跨里程碑评审时核对假设是否仍成立，偏离判据则调整或终止，禁止进度惯性推进**。

---

## 2. 测试脚本 / 执行步骤 / 任务清单 / 验收标准 / 评审依据

### 2.1 验收与度量（§12 落地）
**必须与功能一一对应的测试脚本**（验收口径 KPI 只引下表）：

| # | 功能/指标 | 测试脚本 | 测量方法 | 阈值 |
|---|---|---|---|---|
| T01 | 点击 302 | `ops/scripts/dev/hit-click.mjs`（发点击→断言 302 Location + set-cookie） | 断言 + 状态码 | 302 & 目标正确；错误率 0 |
| T02 | 点击 TTFB | 上述脚本压 N=1000 | req-audit 记时 | **TTFB<300ms**（2026-11-03 用户定标）；p95 记作趋势基线 |
| T03 | 唯一性去重 | `uniqueness-debug.mjs`（同 visitor 并发 2 点击） | 判 `isUnique` | 1 真 1 假 |
| T04 | 转化幂等 | 同 conversionId 发 2 次 postback | D1 `meta.changes` | 第 2 次 0 变更；行唯一 |
| T05 | ct3 验签 | token 篡改/过期用例 | HMAC 校验 | 非法签名 422；过期失效 |
| T06 | 报表 AE 路由 | report-builder 对 ≤3 月 query | AE SQL 返回 | 加权聚合正确；`_sample_interval` 计入 |
| T07 | 报表 D1 rollup | cron rollup 后读 >3 月 | rollup 表 | 精确汇总一致 |
| T08 | CRUD CRUD 闭环 | UI 冒烟矩阵（见 §2.2） | Playwright/脚本 | 每对象增删改查 pass |
| T09 | 集成成本同步 | 模拟同步 dry-run | 落库 cost | 与 mock 源一致 |
| T10 | 归档 R2 导出 | 导出→重新导入回放 | R2 对象 + 行数 | 行数一致可恢复 |

> KPI 基线前置：**TTFB + 控制台 error 清零 + warning 逐条处置留痕**（前端）；**p95 响应时间 + 错误率 + 稳定性**（后端/API）。无基线指标**先测基线再设阈值**，不硬阻断。`benchmark-targets.md` 为收录文件（§8），不在别处另造字典。

### 2.2 任务清单（Gantt 化，按 M 拆）
- **M1**：T01 健康端点/`wrangler dev`/migration 空跑 → typecheck+单测 hook
- **M2**：ct3 签发验签 → DO 唯一性(分片) → AE 写 → click 302 串联 → postback+D1 幂等 → 压测 T02/T03
- **M3**：entity 层+D1 migrations → CRUD API → KV 缓存 → report-builder 双路由 → SPA 面板 → permission
- **M4**：Queues 后处理 → 成本同步 cron → R2 cron → WAF/rate-limit → tail 监控 → rollback 演练

### 2.3 评审依据（review-gate，subagent 硬阻断）
- **rubric（5-7 项自评）**：
  1. 官方依据**可溯源**（每关键决策列 URL）不「凭经验」
  2. 验收指标**有脚本对应**（未/无法测试的不得声完成）
  3. **一致性**：所有写路径单写者（D1/DO）无跨区竞态
  4. **置顶风险已规避**：AE 3 月保留期 / AG 计费 / D1 硬失败
  5. **安全红线未越**：不均朝 `wrangler deploy`、无秘密入库、开放重定向受约束
  6. 成本**落在预算档**且超限降级路径明确
  7. 遗留债务**零继承**且产物非 @generated 手改
- 独立 reviewer（干净上下文、只读）出 `VERDICT: APPROVED | CHANGES_REQUIRED`；未 APPROVED 不得结束；最多 3 轮。

---

## 3. 异常处理 / 可能缺陷（前置预案）

### 3.1 数据层故障
| 故障 | 症状 | 影响面 | 预案 |
|---|---|---|---|
| D1 单写者写满 | `overloaded`/`D1_ERROR` | 点击/转化写失败 | 点击不进 D1（架构已规避）；转化失败**重试/丢弃闭环**：失败计数→Queues 补投 + 死信；写用 `batch()` 合并 |
| AE 未知计费 | pricing「即将开始」 | 成本失控 | 预留降采样（聚合 data point × `_sample_interval`）；建成本护栏监控 |
| AE 3 月保留期 | 明细丢失 | 报表 | `click_rollups` 是唯一幸存事实；判据触发 R2 归档 |
| KV 短暂陈旧 | 读旧配置 | 302 目标短暂旧 | 30-300s TTL 接受；不用热路径强一致判定 |
| DO 单点 RTT | 亚太最坏 ~200ms | p95 | campaign 分片收敛流量；[未验证] 基线校正 |

### 3.2 入参/安全异常
- open redirect：**只跳 `offers` 表登记 URL 与 `alias→offerId` DB 映射**；token 不带 destination → 杜绝 query 注入跳转
- 非法/篡改签名：422；过期拒；**防暴力**走 rate-limit binding
- 重复 postback：幂等 `ON CONFLICT DO NOTHING` + `meta.changes` 判重
- bot：黑/白名单表 + 启发 + WAF；不开付费 Bot Management

### 3.3 运维异常
- cron rollup 停摆（曾发生过）：**scheduled() 唯一可靠触发**，cron 段必须配；断补(backfill)由 pid/cursor 记账
- race（同 visitor 并发双击）：DO 单写者天然串行，第 2 个仍判重
- 部署守卫：staging/prod 共用同一 Worker，以 `ENVIRONMENT` 与路由确认区分；禁裸 `wrangler deploy`，统一走 ops/runbook 入口

---

## 4. Cloudflare 兼容性 / 缓存 / 读写超限（用户三次点名，全部落到案）

### 4.1 缓存策略（只对读密集、容忍陈旧款）
| 层 | 缓存 | TTL | 决策 |
|---|---|---|---|
| KV | 域名→campaign / LP HTML 预渲染 / geo 快照 | 30-300s | 命中边缘后 <10ms；miss 回源一次 |
| Cache API | LP 静态响应 | — | 仅响应 GET 静态（不缓存 302/postback/鉴权/点击） |
| DO 内存 | LRU 唯一性 (~5万键) | request 间保留 | 命中即返回，DB miss 再查 |

**红线**：不缓存**点击 302 / postback / 鉴权 API / 点击事件** —— 这些必须实时。

### 4.2 读写超限（免费档硬线 + 付费档成本护栏）
| 原语 | 免费档日限 | 付费档 | 规避/措施 |
|---|---|---|---|
| AE 写 | 10万/天 | 1000万/月+计费 | 点击只在 AE 写；不命中 D1；计费护栏监控 |
| AE 读 | 1万/天 | 付费 | 报表刷新合并查询；缓存报表聚合(ae-stats-cache) |
| DO 请求 | 10万/天 | $0.15/百万 | campaign 分片；**付费用下限=1k 点击/天档 OK，免费档 1k 以上触顶（已立项付费为前提）** |
| D1 写 | 10万/天(硬失败) | $1/百万行 | 点击不进 D1；转化+rollup 低频；`batch()` 合并 |
| D1 读 | 500万/天 | — | 缓存报表；索引命中 |
| KV 写 | 1000/天 | — | 写稀多读；去重不靠 KV（架构 §2.1） |
| Queues | — | 5000 msg/s | 仅转化后处理；满则限速/丢弃低优先 |
| **结论** | — | — | **免费档只 support ≤1k 点击/天；≥1k 必为 Workers Paid**；每档都建成本护栏告警 |

### 4.3 Cloudflare 兼容性清单
- **Worker 请求体/asset**：单 modular Worker 生产；DVH 一致
- **AE 列合约**：blob1-20/double1-20 **append-only**（追加不重排，读者容忍短行）——改布局=迁移
- **SQL API 单数据集断言**：ae-query 只 query 1 数据集、必须时间下界
- **DO 免费档 only SQLite 后端**：分片键 `campaignId`
- **Queues 属性**：≥1 投递 /128KB/≤100批/14天 —— postback 幂等兜底
- **`_sample_interval` 加权**：所有 AE 聚合 `SUM(_sample_interval * double)`，禁裸 SUM
- **migrations**：DO 类变更走 `[[migrations]]` new/deleted_classes；D1 走 schema/migrations
- ✅ **Cloudflare API MCP 401**：已修（烘焙字面 token，见 §7 与 `ops/scripts/dev/setup-mcp.mjs`）

---

## 5. 行业核心指标对标（已回填——2026-11-03）

详见 `docs/industry-benchmark.md`。

- **平台自定锚点**：点击 302 TTFB **<300ms**（用户定标，p95 仅作趋势基线）。
- **行业面结论**：RedTrack/Voluum/Binom/Keitaro 官网**均未公开点击延迟数字**（唯一数字是 Keitaro 客服"5-minute response"，非性能指标）→ **行业无公开可复用延迟锚点**。
- **已取证的平台基准**：Cloudflare 全球网络 **95% 人口距边缘 ≤50ms（多数 ≤20ms）**（cloudflare.com/network 官网已验证）；Web Vitals LCP good 2500ms(移动)/poor 4000ms、FCP 1800/3000ms（Lighthouse 官方源）。
- **平台预期**：热路径全在边缘（KV+DO+AE，不落 D1），CF 边缘 sub-50ms + 逻辑预算 → TTFB<300ms 留足余量；首测≥300ms 回 M2 判据重审。

## 6. 技术选型最佳实践（官方依据 + 已知坑，规划期已锚）

| 组件 | 选型 | 官方最佳实践/来源 | 已知坑/规避 |
|---|---|---|---|
| 点击热路径 | AE writeDataPoint | fire-and-forget 不阻塞（AE limits) | 不配角入 D1；30 写入上限 250 datapoint/invocation |
| 去重 | DO(campaign 分片)+SQLite | in-memory LRU 命中；强一致单写者 | 免费档 10万req/天；分片避免单点热 DO |
| 无状态归属 | ct3 HMAC token | 零存储验签 | token 不可撤销/不可放敏感；clickid 被平台截断=422 |
| 转化 | D1 `ON CONFLICT` | 幂等 idempotent | D1 $1/百万行；写用 batch |
| 报表 | AE SQL + D1 rollup | SUM(_sample_interval) 加权 | 单数据集；AE 只留 3 月；rollup 精确永久 |
| 托管 | Workers `[assets]` | 官方迁移指南指向 Workers 非 Pages | 同源 SPA 消 CORS |
| 后处理 | Queues | ≥1 投递/588KB/≤100批 | producer 无 consumer 是债务(旧仓教训) |
| 安全 | WAF+rate-limit+HMAC | 免费档自带 L3/L4+WAF | 不限暴露重定向=造假 |

---

## 7. 风险 / 债务 / 待确清单

- **已确**: Workers Paid 已购置（2026-11-03，无免费路径）
- **已确**: 生产域名 `p.isuyee.com` 已绑定；staging/prod 同一 Worker + `ENVIRONMENT`
- **已修**: Cloudflare API MCP 401（`ops/scripts/dev/setup-mcp.mjs` 烘焙 token）
- **Open**: M6.5 验收（PA-3 / PA-7 / PA-10 / PA-11）——见 Issue #13
- **Debt**: AE 3 月保留期→R2 导出（判据未触发不开）
- **Debt**: 未知成本（AE/DO 计费"即将开始"）——护栏建在计费开始前
- 安全红线：不写本地绝对路径/secret/真 token；不手改 @generated；禁裸 `wrangler deploy`；D1 写/rm/git push 先问询