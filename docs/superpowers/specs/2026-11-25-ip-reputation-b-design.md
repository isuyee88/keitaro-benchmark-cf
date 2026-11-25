# IP 信誉（B 阶段）设计：分类、标记、过滤与动作

日期：2026-11-25
状态：已确认产品口径，进入实施
关联：Geo & IP DBs（PR #564，migration 0062）、#304 影子 Bot 证据

## 1. 需求澄清（已确认）

| 决策点 | 结论 |
|---|---|
| `ip_proxy` 默认范围 | VPN、Tor、数据中心（hosting）算代理；滥用名单（FireHOL/Spamhaus）不算代理，只进分类/原因 |
| 上线模式 | 先 observe：只写标记，不改变放行、跳转、`isBot` |
| 动作入口 | Campaign 黑白名单（404 / block_redirect）+ Flow 过滤器（选路 / show_404） |
| 被拦截点击统计 | 计入 AE 并标 blocked；现有报表默认排除，可按标记查询 |

非目标（本阶段不做）：
- 不把 `ip_class` 并入 `isBot`（两条轴保持独立）。
- 不做 IP→ASN 解析；Click API asserted IP 无 ASN，ASN 类规则只对真实边缘点击生效。
- 不替换现有 `bot-evidence` 的 ASN/UA 证据链。

## 2. 字段与值

点击上下文（`requestContext` → AE `blob19`）新增：

| 字段 | 类型 | 取值 |
|---|---|---|
| `ip_class` | string | `clean \| hosting \| abuse \| vpn \| tor \| unclassified` |
| `ip_proxy` | boolean | 由设置决定（默认 `vpn/tor/hosting`） |
| `ip_score` | number | 0–100 |
| `ip_reason` | string[] | 有界 token，≤8 |
| `ip_src` | string[] | 命中源 id，≤4 |
| `ip_trust` | boolean | 命中信任名单时为 true；class 记 `clean`，score 0 |

原因 token：
`tor:exit`、`vpn:mullvad`、`vpn:asn`、`abuse:firehol`、`abuse:spamhaus`、
`dc:aws`、`dc:gcp`、`dc:cloudflare`、`dc:digitalocean`、`dc:oracle`、`dc:fastly`、
`trust:excluded`。

评分：`tor 95 / vpn 80 / abuse 70 / hosting 40 / clean 0`；多源命中每多一个 +5，封顶 100；
信任排除 0。优先级：`trust > tor > vpn > abuse > hosting > clean`；`ip_reason` 保留全部命中。

AE 布局：`d9 = ip_score`，`d10 = blocked`（0/1）；`CLICK_SCHEMA_VERSION` 5→6（append-only）。

设置键 `ip_reputation`（新）：

```
enabled: false
proxyClasses: ["vpn","tor","hosting"]
useTrustedLists: true        // 复用 bots.trustedIpList / trustedAsnList
observeOnly: true            // B1 固定 true；B2 由用户切换
```

## 3. 匹配索引

- 更新成功后编译 KV 分桶索引：
  - IPv4：`ipdb:idx:v4:<first-octet>`（256 桶）
  - IPv6：`ipdb:idx:v6:<first-32-bits>`（实测 AWS 242 桶，最大 1,229 条）
  - ASN：`ipdb:idx:asn:hosting` / `ipdb:idx:asn:vpn`
  - 元数据：`ipdb:idx:meta`（代际、更新时间、源覆盖数、记录数）
- 代际指针 `ipdb:idx:gen` 最后写入；旧代保留一轮。
- 点击读取：按 IP 只读 1 个桶，Cache API 300s；`Server-Timing: ph-ipdb`。
- 失败 fail-open：`ip_class=unclassified`，不写 `ip_proxy=true`，不阻断点击。
- 配额：一次全量重建约 500 个 key；增量 diff 只写变化桶；每日一次在 1,000 写/日以内。

## 4. 动作

### 4.1 Campaign 名单

- `ListRuleType` 增加 `ip_class`，合法值 `clean|hosting|abuse|vpn|tor`。
- `isBlocked` 的上下文增加 `ipClass`；功能关闭/索引不可用时 `ip_class` 规则视为不生效（fail-open）。
- 分类计算提前到名单判定之前；仅当 `ip_reputation.enabled` 时执行。
- 命中动作沿用 `block_redirect`：有 URL → 302，否则 404。
- 被拦截点击写 AE：`index1 = "<campaignId>:blocked"`、`d10=1`、`cost=0`、`isUnique=0`，
  上下文带 `blocked:true` 与 `blocked_reason`。独立 index 保证现有报表/rollup/限流零改动；
  需要时按 `index1 = "<campaignId>:blocked"` 精确查询。隐私关闭时不写。

### 4.2 Flow 过滤器

- `proxy` 从 `provider_required` 激活为可用（boolean；依赖新的 provider）。
- 新增 `ip_class` 过滤器（GEO 组，多值，IS/IS_NOT）。
- `unclassified` 不作为可选值；索引不可用时该过滤器行 `unavailable`，沿用三态 fail-closed。
- Flow action 复用现有 `show_404` / redirect。

### 4.3 Simulate traffic（管理端决策模拟，2026-11-25 并入）

- 端点 `POST /api/admin/simulate`：`{campaignId, ip, userAgent?, referrer?, language?}`。
- 复用 `executeClick` 完整决策链，`dryRun: true`：
  - 不写 AE、不占唯一性/Flow 名额、不落点击上下文、不写 blocked 行；
  - 返回 `httpStatus`、`destination`、`flowId/offerId`、`isBot/unique`、`ip_class/ip_proxy/ip_score/ip_reason`。
- 替代原占位弹窗（“Traffic simulation is not available”）；`maintenance/simulate`（仅写假 AE 行）标记 deprecated，后续清理。
- 用途：按 IP 类型逐条验证分类与 404/302 动作，不污染报表。

## 5. 验收与度量

### 5.1 回归矩阵（fixture）

tor 出口、非出口中继、Mullvad、VPN ASN、AWS v4/v6、GCP、Cloudflare、DigitalOcean、Oracle、
Fastly、FireHOL、Spamhaus、TEST-NET、真实住宅 IP、私网 IP、IPv4-mapped v6、非法 IP、
信任 IP 覆盖、tor 与 hosting 重叠优先级。每行断言 `ip_class/ip_proxy/ip_score/ip_reason`。

### 5.2 验证层级

1. 纯函数：`vitest` fixture 索引。
2. 应用级：`app.request` + `cf.asn`，覆盖 ASN 路径与 Campaign/Flow 动作。
3. 生产 Click API：真实样本 IP 提交点击，读回 AE 断言字段；Campaign 41 挂规则验证 404/302。
4. 性能：`Server-Timing ph-ipdb` 热路径 p95 增量 < 5ms；冷读 < 50ms。

### 5.3 命令与门槛

- `npx vitest run src/lib/ip-reputation*.test.ts src/routes/click*.test.ts`
- `npm run typecheck && npm run lint`
- `node ops/scripts/dev/ip-reputation-regression.mjs`（退出码 0 才算通过）

## 6. 任务分解

B1（observe）：
1. 设置 schema + runtime 快照。
2. 索引编译器 + 单测。
3. 分类器 + 单测。
4. 点击路径接入 + 上下文/AE 字段 + 单测。
5. 生产回归脚本 + 实跑证据。

B2（动作）：
6. Flow `proxy`/`ip_class` 过滤器 + 单测。
7. Campaign `ip_class` 规则 + blocked 点击落 AE + 单测。
8. 管理 UI（设置开关、名单类型、过滤器选项）。
9. 动作回归（404/302）实跑。

B3（运营）：点击明细列/筛选、Geo 页索引状态、文档。

## 7. 风险与回滚

- 误报：默认 observe，规则默认不启用；`proxyClasses` 可收窄。
- KV 读放大：单桶 + Cache API；`ph-ipdb` 监控；超标则退回 ASN-only 模式（开关）。
- 索引重建写配额：增量 diff + 每日一次；失败保留旧代。
- 报表口径：blocked 走独立 index，现有查询不变；回滚只需关闭 `ip_reputation.enabled`。
## 8. 实施记录

- 2026-11-25：B1/B2 + Simulate traffic 合并（PR #568，merge `3d46a09`）；独立复审 `VERDICT: APPROVED`。
- 本记录 PR 仅用于对齐 release 门禁的 merge/head tree：不改变功能代码。
- 上线后仍需：启用 `ip_reputation`（observe）→ 抓取 17 源 → 重建索引 → Simulate traffic 分类矩阵 → 再切换 enforce。
