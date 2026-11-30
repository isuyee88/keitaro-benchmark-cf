# 统一点击 ID / Sub ID 设计（两段式，≤32 字符）

- 日期：2026-12-01
- 状态：待用户批准的最终定案（2026-12-01 用户在会话中两段化修订后批准继续实现）
- 分支：`feat/unified-click-id-20261201`
- 关联历史：`docs/superpowers/specs/2026-11-25-short-outbound-subid-design.md`（#567 短引用）、
  `tmp/issue-short-subid-p0.md`（#572 归因竞态）、2026-11-27 会话 `5c75aa4e`（统一 ID 设计口述）、
  本会话 `429c27d2`（2026-11-30 用户报告 422 + 要求实现）。

## 1. 意图与问题

1. **UUID 格式 ≠ SubID 格式**：2026-11-30 用户直接用 32 位 hex（形似 UUID 去横线）作回传 clickId（`uid`）→
   422 `invalid_click_token_or_outside_attribution_window`。现内部 clickId 是 UUID、出站 SubID 是 UUID 的
   26 位 Crockford 编码——两种「格式」对不上，联盟侧/人工排查极易混淆。
2. **历史定案未落地**：2026-11-27 用户已明确「内部 Click ID 和发给 Offer 的 Sub ID 使用完全相同的字符串，
   没有必要搞两套」，并把格式定成「≤32 字符、点号连接、2~4 段」。当时只做研究，未实现。
3. **2026-12-01 两段化修订**：用户进一步简化——**两段**：前半段放「不容易变化的网络信息」摘要（MD5 或类似处理），
   后半段由时间序列 + 随机码组成。「一看就明白：前半段不变、后半段变」，可作为人工判断依据。

## 2. 已确认的约束（用户裁决，跨会话累计）

1. **一套 ID**：点击 ID == 出站 SubID == 回传 clickId，同一字符串，不搞两套编码。
2. **两段、点号连接、≤32 字符**：前半稳定（cf.request 网络信息摘要），后半可变（时间 + 随机）。
3. 前半段用于**环境分组判断**（同 ASN/时区/TLS 跨 Offer 访问等机器人/采集识别线索）；不是身份、不可回推原始字段。
4. Campaign/Offer 等归因字段不进 ID（日志单独展示），维持 2026-11-25 已确认的全部出站路径语义（
   `click-attr:v1` 归因记录承载归因字段）。

## 3. 选定设计

### 3.1 格式

```
<stable>.<variable>
 stable    10 位小写 hex    = SHA-256(cf.request 稳定网络信号规范化串) 截断 40 位
 variable  19 位小写 base36 = 时间(9 位 ms) + 随机(10 位)
总数       30 字符（≤32，留 2 字符余量）
```

- 示例：`3f9c1a28b4.nh0r8kqltv0123456789`（前 10 位 hex 固定；点后前 9 位时间、后 10 位随机）。
- WebCrypto 无 MD5：用户「MD5 或其他处理」→ 用 SHA-256 截断（同预算、无依赖）。
- 解析大小写不敏感（联盟侧数据库可能折叠大小写，与 Crockford 解码同口径）。
- 稳定段信号白名单（`src/lib/click-id-signals.ts`）：`asn, country, timezone, colo, tlsVersion, tlsCipher,
  httpProtocol, ja3Hash, ja4`；固定键序、缺字段空串，确定性规范串。不含 IP/UA/Cookie/密钥。

### 3.2 生成与存储

- 生成点：`src/routes/click.ts` `executeClick` 的每击 clickId 处（`crypto.randomUUID()` →
  按 `CLICK_ID_FORMAT` 切换 `newUnifiedClickId(stableNetworkSignals(input.cf))`）。
- 开关：`CLICK_ID_FORMAT=unified|uuid`（env/wrangler var，默认 `uuid`＝现状；上线时一行切 `unified`，回滚同法）。
- 归因记录（`click-attr:v1`）：**键 = clickId 原串**（统一 ID 或历史 UUID 均可；分片仍 SHA-256(clickId) 前 4 hex）。
- 出站：`emitOutboundSubId` 在 unified 模式直接返回 clickId 原样（不再 Crockford 编码），归因写入仍 `waitUntil` 延迟（5s bound，保留 #572 语义）。
- 存储侧零迁移：conversions.click_id / AE blob1 / conversion_attribution 均为 TEXT。

### 3.3 回传解析（四格式阶梯，全在线）

`/api/postback` 的 clickId（含 `uid`/`subid`/`click_id` 别名）按序解析为**归因查询键**：

1. 统一 ID（点分两段）→ 键 = 原串；
2. 26 位 Crockford 短引用（#567-#574 历史）→ 解码 click UUID → 键；
3. UUID（32 hex / 36 带横线）→ 规范化 UUID → 键（**解决「直接用 UUID 回传」的现状问题**）；
4. 其余 → ct3 验签 → payload.clickId。

统一 `getClickAttribution(key)`：captured 归因；pending 走 #572 有界重读（超预算 →
`attribution_pending_after_recovery` 422）；unavailable → 503；缺失/过期/超窗 → 422；字段冲突 → 400。

### 3.4 校验放宽点

- `shared/click-attribution.ts`：clickId 允许 统一 ID ∪ UUID（旧 UUID 键记录共存）。
- `shared/progression-contract.ts`：progression 事件 clickId 同放宽（真实点击身份）。

## 4. 反目标 / 边界

- 不把归因字段/时间价值/访问次数编码进 ID（访问次数需状态维护，与最短路径目标冲突，留在报表）。
- 稳定段是粗粒度分组摘要，相同前缀不等同同一访客；机器人判定继续由 Bot/TLS/Geo 证据链共同决定。
- 被拒回传仍不落库（入站拒绝审计为独立后续模块，本设计不改）。

## 5. 兼容与回滚

- 旧点击（UUID 键）与新点击（统一 ID 键）归因记录共存；历史转化不受影响。
- 回滚：`CLICK_ID_FORMAT=uuid` 立即切回；回传四种格式始终在线，在途统一 ID 不失效。
- 不回退代码即丢解析（与 2026-11-25 同理由）：发布/回滚必须保证回传阶梯始终在线。

## 6. 验收与度量

- 单元：`shared/click-id.test.ts`（往返/长度=30/大小写/非法输入/时间随机上界/同毫秒 1000 击唯一/稳定段同信号一致、
  异信号不同）；`src/lib/click-id-signals.test.ts`（确定性/区分度/缺字段）；postback 阶梯 7 例；出站 unified 2 例；
  click 生成 e2e 1 例。
- 阈值：统一 ID 恒 30 字符（≤32）；同环境稳定段一致率 100%；稳定段对跨环境区分（测试断言不等）；
  同毫秒连续 1000 击 ID 无碰撞；回传四格式全部在线。
- 上线步骤：合并 PR → 干净 exact-main 部署（`CLICK_ID_FORMAT=uuid` 先上，回传阶梯立即生效）→
  观察后切 `CLICK_ID_FORMAT=unified` → 用真实点击的 subid 原样回传 200，报表归因一致。

## 7. 文档与配套同步

- `docs/parity/network-offer-contract.md`（出站 subid = 统一 ID，仍替换 `{subid}`/`{click_id}` 宏；`{subid:_}` 同值）。
- `docs/click-context-contract.md`（`click-attr:v1` 键可为统一 ID 或 UUID；7 天清理不变）。
- `docs/cloudflare-integration-plan-2026-11-22.md` §11 D1 标注（统一 ID 取代原 sid/短引用出站）。
- 实现计划见 `docs/superpowers/plans/2026-12-01-unified-click-id.md`。