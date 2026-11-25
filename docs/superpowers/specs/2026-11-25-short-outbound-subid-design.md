# 短出站 sub ID 设计（≤32 位）

- 日期：2026-11-25
- 状态：待用户批准（未实现）
- 分支上下文：`feat/geo-ip-dbs` 工作树
- 关联：`docs/cloudflare-integration-plan-2026-11-22.md` §5、§11 D1；`docs/parity/network-offer-contract.md`

## 1. 意图与问题

出站到联盟的 `subid` 现在是 ct3 签名令牌：base64url(全量 JSON 归因字段)。按典型字段实测约 **526 字符**，而联盟常见上限是 50 / 64 / 255 字符，超限会被截断，回传时无法归因。

目标：出站 `subid` **固定 ≤32 位、纯字母数字、与 click UUID 一一对应**，回传可无损还原 click UUID 并完成转化归因。

## 2. 已确认的约束（用户裁决）

1. 出站 sub ID **只承担 click ID 的职责**；转化归因通过 click UUID 关联。
2. campaign ID、offer ID、flow ID、landing ID、source ID **保持现状**（SQLite 整数自增 1、2、3…），不改生成方式、不塞进 sub ID。
3. 长度上限 **32 位**；设计值必须留余量，不允许贴边。
4. 不过度设计：不引入新依赖、不新增付费服务。

## 3. 目标 / 非目标

**目标**
- subid 固定 26 字符（≤32），字符集纯字母数字。
- subid ↔ click UUID 双向无损，无碰撞新增。
- 回传按 click UUID 取回归因字段，不依赖 URL 携带归因数据。
- 旧 ct3 令牌在过渡期仍可回传。

**非目标**
- 不改 campaign/offer/flow/landing/source 的 ID 方案。
- 不改落地页 CTA 的 ct3 令牌（那是站内跳转凭据，不是联盟 subid）。
- 不把归因字段、时间、Campaign/Offer 关联编码进 subid。
- 不做每次点击的 D1 写入（点击只进 AE 的既有铁律不变）。

**反目标**
- 变长 subid、含 `_` `-` `.` 等需要 URL 编码或可能被联盟拒绝的字符。
- 大小写敏感编码（联盟侧数据库可能大小写不敏感）。
- 回传时静默错归因。

## 4. 方案比较

| 方案 | 形态 | 结论 |
|---|---|---|
| A. click UUID 的 Crockford Base32 编码 | 26 字符固定，大小写不敏感 | **选用** |
| B. UUID 去横线十六进制 | 32 字符，零转换代码 | 可用，但正好贴 32 上限，无余量 |
| C. 时间 + 随机 + Campaign/Offer 位打包 | 约 20–30 字符 | 需要额外派生/打包，破坏“与 click UUID 直接对应”，否 |
| D. 不透明随机 ID + 查库 | 24 字符 | 与 click UUID 无直接对应，且同样要查库；否 |

选 A 的理由：
- 26 位给 32 位上限留 6 位余量。
- Crockford Base32 不含 `I/L/O/U`，大小写折叠、人工抄写都不易出错；联盟侧即便把值转成小写/大写也能解码。
- ULID 同款编码：若以后 clickId 切 UUIDv7，编码后天然按时间可排序，格式不变。
- 仅需一个约 40 行的编解码模块 + 单测，不引入依赖。

## 5. 选定设计

### 5.1 编码

- 字母表：`0123456789ABCDEFGHJKMNPQRSTVWXYZ`（Crockford Base32）。
- 编码：UUID 16 字节 → 前置 2 个 0 bit 补成 130 bit → 26 个 5-bit 字符。
- 解码：先做大小写归一（`O→0`、`I/L→1`），校验 26 位与首字符 ≤ `7`，还原 16 字节并格式化为 UUID。
- 固定长度 26；非法输入返回 `null`，不做模糊匹配。
- 示例：`019a3f2c-7d1e-7abc-8def-0123456789ab` → `01K8ZJRZ8YFAY8VVR14D2PF2DB`（26 位）。

### 5.2 生成与对应关系

- 点击仍按现有方式生成 `clickId`（UUID，内部格式不变，`shared/progression-contract.ts` 的 `z.uuid()` 继续成立）。
- 出站时 `subId = encode(clickId)`，**只此一个值**，不附加时间、Campaign、Offer、Flow、Source。
- 归因关联不放在字符串里，而是点击时写入服务端点击上下文（见 5.3）。
- 时间信息由上下文 `capturedAt` 承担；subid 不重复承载。以后 clickId 切 UUIDv7 时，编码格式与 26 位长度不变，且自然可按时间排序。

### 5.3 归因存储

复用现有 `ClickContextShard` 类与 `CLICK_CONTEXT_DO` binding，但归因记录使用**独立分片命名空间**，避免与点击上下文的隐私语义、`payloadHash`、容量计数互相干扰；不新增 D1 表、不新增 DO binding。

- 分片：`click-attr:v1:<sha256(clickId) 前 4 位十六进制>` → 65,536 个分片。
- 记录键：`attr:<clickId>`，内容：
  `{ v: 1, clickId, campaignId, offerId, flowId, landingId, sourceId, capturedAt, expiresAt }`
- 容量：每分片 4,096 条、7 天 TTL → 理论上限约 2.68 亿条/7 天（约 3,800 万/天），远高于点击上下文当前 26 万/7 天的安全线；打满返回 `capacity` 并打日志。
- 写入时机：每个点击在最终 offer/landing 决策后、返回 302 前只完成**分片定位**（SHA-256 分片名，微秒级），DO 写入本身通过 `executionCtx.waitUntil` 在响应之后执行，上限 **5s**。原因（#572）：65,536 分片下每个新 clickId 都命中冷 DO，实测 >150ms；原先 `await` + 150ms 上限会在响应前超时并丢弃记录，导致所有短串回传 422。CTA「点击后」阶段再次写入，用最终 `offerId` 覆盖同一 clickId 的记录，但**保留首次写入的 `capturedAt` / `expiresAt`**（归因窗口从首次点击起算）。
- **始终写入**，与 privacy / `collectClicks` 开关无关；记录只含配置维度，不含 IP/UA/指纹。
- 清除：`attr:` 分片自己的 `expiry:` 索引与 alarm 只清 `attr:` 键，`meta:count` 独立计数；现有 `context:` 分片的计数与清理逻辑不改。
- 新增 DO 方法：
  - `putAttribution(record)`：校验 clickId/字段长度/TTL；同 clickId 覆盖；DO 返回 `captured | expired | capacity | invalid`。
  - `getAttribution(clickId)`：DO 返回 `captured | pending | expired`；不要求 campaignId（clickId 为 128-bit 随机值，不可枚举）。
  - store 包装层（`putClickAttribution` / `getClickAttribution`）把异常/超时映射为 `unavailable`。

### 5.4 出站接入点（按实际代码路径）

**必须改的出站 subid 路径**（全部改为短串 `outboundSubId = encode(clickId)`）：

1. `src/routes/click.ts`：Direct URL 分支（约 `:1495`）与 legacy offer 302 分支（约 `:1686`）。
2. `src/lib/independent-runtime.ts`：`prepareRuntimeOfferResponse`（约 `:251-276`）——v2 flow-delivery 与 CTA 续跳的 offer 出站都走这里。
3. `prepareLandingEntry` 的 `entryToken`（约 `:415-426`）与 `landing-delivery-runtime.ts` 的 landing entry **不是联盟 subid 路径**，保持 ct3；CTA 最终 offer 由 `prepareDeliveryOfferResponse` 委托 `prepareRuntimeOfferResponse` 覆盖归因记录。
4. `campaignOutboundParams`（`runtime-outbound.ts:36-37`）与 `networkOfferOutboundParams`（`network-offer-parameters.ts:46`）：`subid` / `click_id` 宏输出短串；`{subid:_}` 对短串返回同值。

**不改的路径**：落地页 CTA 的站内 capability token（`ct3`，如 `independent-runtime.ts:413`）不是联盟 subid，继续用 ct3。

**实现方式**：新增 helper（建议 `src/lib/outbound-subid.ts`）：
`emitOutboundSubId(env, {clickId, campaignId, offerId, flowId, landingId, sourceId})`
→ 编码 26 位 + 写归因记录 + 返回短串。所有出站路径只调它，避免漏改。

**命名**：新增变量用 `outboundSubId`，不要复用现有 `subId`（后者是入站 Sub ID 1，`click.ts:585`）。

**其他影响**：`entryToken` / `reportDecision.token` / Click API `info.token` 保持 ct3 签名令牌不变（它们是内部/API 凭据，不是联盟 subid）；只替换出站 URL 上的 `subid` 值。`click-integrated.test.ts:198` 的 `info.token === subid` 断言改为“短 subid 解码后等于 `info.sub_id`”。

### 5.5 回传解析

`POST /api/postback` 的 `clickId` 字段（含 `subid` / `click_id` 别名）按以下顺序解析：

1. 形如 26 位 Crockford Base32 → 解码得到 click UUID。
2. 否则按旧 ct3 验签路径处理（过渡期兼容）。
3. 短串路径：
   - 用 click UUID 调 `getAttribution(clickId)`；
   - 校验 `expiresAt` 与 `runtime.main.attributionWindowMinutes`（取两者更严者）；
   - 用记录里的 campaign/offer/flow/landing/source 填 `ConversionRecord`；
   - postback body 显式字段与记录不一致 → 400（沿用“签名归因不可覆盖”语义）。
4. 错误语义（按 `getAttribution` 返回值区分，避免把写入失败误报成永久非法）：
   - `unavailable`（DO 调用异常/超时）→ `503`，可重试；
   - `invalid` / `pending` / 记录不存在 / `expired` → `422`；
   - 记录存在但 body 显式字段冲突 → `400`；
   - 点击侧写入失败会打 `attribution_capture_failed`；回传此时按 `422` 处理（无法区分“从未写入”与“伪造”）。
5. 转化幂等仍按 `conversion_id` 唯一键，不变。

### 5.6 兼容与回滚

- 旧 ct3 令牌：回传继续接受，最长 7 天后自然消失。
- 新点击只签发 26 位短串（默认 100% 切流，`OUTBOUND_SUBID_MODE=short`）。
- 回滚开关：环境变量 `OUTBOUND_SUBID_MODE=short|ct3`（默认 `short`）。回滚时把签发切回 ct3，回传仍同时接受两种格式，避免在途短串失效。
- **不能用“整包代码回退”代替环境开关**：回退代码会同时丢掉短串解析，在途短串在 7 天内全部无法归因。发布与回滚必须保证“回传双格式解析”始终在线。
- 无 D1 迁移；无 wrangler DO 迁移；只改 Worker 代码与 DO 方法。

## 6. 失败模式

| 场景 | 行为 |
|---|---|
| 归因记录写失败（异常/容量） | 302 照常返回，打 `attribution_capture_failed`；回传 422，不猜归因。写入在响应后经 waitUntil 完成（5s 上限），不占用点击延迟 |
| DO 调用异常/超时 | 302 照常返回；回传 503 可重试 |
| 归因分片容量打满 | 302 照常返回；写入返回 `capacity` 并打日志；回传 422 |
| 记录过期 | 422，与 ct3 超窗语义一致 |
| 联盟把值转小写/大写 | 解码大小写不敏感，仍可还原 |
| 联盟截断到 <26 位 | 无法解码，422；26 位已低于主流 50/64/255 上限 |
| 任意伪造 clickId | 128-bit 随机不可枚举；回传另有 `POSTBACK_KEY` 鉴权 |

## 7. 验收与度量

**单元**
- 编码/解码 round-trip：随机 1000 个 UUID，`decode(encode(x)) === x`。
- 长度断言：编码结果恒为 26，`<= 32`。
- 大小写与 `O/I/L` 归一：小写、混写输入均可解码。
- 非法输入：25/27 位、含 `U`、含 `-`/`_` → `null`。
- DO：`putAttribution` 覆盖同 clickId；`getAttribution` 过期/缺失/非法状态。
- postback：短串成功归因、超窗 422、DO 不可用 503、字段冲突 400、旧 ct3 仍成功。

**路由**
- Offer 302、Direct URL、v2 flow-delivery、CTA 续跳四条路径：出站 `subid` 长度 26、可解码回本次 clickId。
- `{subid}`、`{click_id}`、`{subid:_}` 宏与 `networkOfferOutboundParams` 映射均输出短串。

**需要更新既有测试与脚本**
- 仍用 `ct3.verify(subid)` 断言的测试：`click-integrated.test.ts:68,97`、`click-delivery.test.ts:360`、`click-transfer.test.ts:67`、`click-transfer-accounting.test.ts:67`、`click-transfer-cta-endtoend.test.ts:115`、`click-visitor.test.ts:86`、`tracking-links.test.ts:611,706,742,851,867`、`source-s2s-statuses.test.ts:86-89`、`cta.test.ts:64`、`cta-delivery.test.ts:125`、`offer-redirect.test.ts:91,117`、`independent-runtime.test.ts:138,259,283,429`、`landing-delivery-runtime.test.ts:252,502-503`、`e2e/landing-navigation-workerd.spec.ts:335`。
- `network-offer-runtime.test.ts:112` 的 `{subid:_}` 断言改为恒等。
- `click-integrated.test.ts:198` 的 `info.token === subid` 改为“短 subid 解码后等于 `info.sub_id`”；`info.token` 仍按 ct3 验签。
- `qa/landing-receiver/src/contract.ts:145-148` 与 `test/receiver.test.ts:59-69` 只接受 ct3 格式，需同时接受 26 位短串。
- `ops/scripts/dev/prod-smoke.mjs:218-228`、`prod-verify.mjs` 会解码 subid 载荷，需改为解码短串/或从 API 读 clickId。

**本地远程联调**
- 创建 campaign/flow/offer，真实点击一次，检查出站 URL 的 subid ≤32。
- 用该 subid 发 postback，断言 conversion 的 campaign/offer/flow/landing/source 与点击一致。

**命令**
- `npm run lint`
- `npm run typecheck`
- `npm run test`
- `node ops/scripts/dev/stage-verify.mjs --base http://127.0.0.1:8810 --check ops/scripts/dev/short-subid-stage.mjs`（检查脚本断言 26 位、解码回 clickId、postback 200）

**阈值**
- 出站 subid 长度：26（硬上限 32）。
- 短串解码成功率：100%（合法输入）。
- 短串回传归因成功率：100%（记录存在且未过期）。
- 监控指标：`attribution_capture_failed`、`attr_capacity`、短串回传 422 计数。联调窗口内前两项必须为 0；422 率在联调阶段先建基线，不以未建基线的数值作验收口径。

## 8. 文档与配套同步

- `docs/parity/network-offer-contract.md`：`{subid}` 语义从“完整签名 ct3”改为“26 位短 ID”；`{subid:_}` 对短串为同值。
- `docs/click-context-contract.md`：补充 `click-attr:v1` 分片、`attr:<clickId>` 记录及 7 天清理。
- `docs/cloudflare-integration-plan-2026-11-22.md` §5/§11 D1：标注出站 subid 采用短 click ID 编码，原 sid 方案不再作为出站编码。
- `qa/landing-receiver/src/contract.ts` 与其测试：接收 26 位短串。
- `ops/scripts/dev/prod-smoke.mjs`、`prod-verify.mjs`：subid 校验改为短串解码或从 API 读 clickId。
- `web/src/pages/EntityEditor.tsx:2257`：删除“subid 是签名归因凭据”的文案，改为“点击 ID”。

## 9. 用户已确认（2026-11-25）

1. **privacy 关闭时仍写归因记录**：只含 campaign/offer/flow/landing/source，不含 IP/UA/指纹，7 天 TTL。
2. **写入失败始终发 ≤32 短串**：不退回 ct3；点击侧打 `attribution_capture_failed`，该次回传 422。
3. **全部出站路径立即切换**：含 v2 flow-delivery 与 CTA 续跳；默认 `OUTBOUND_SUBID_MODE=short`，回滚用环境开关而非整包代码回退。

## 10. 批准状态

- 设计文档：**已批准（2026-11-25）**。
- 下一步：`superpowers:writing-plans` 生成的实施计划见 `docs/superpowers/plans/2026-11-25-short-outbound-subid.md`；实现需在独立 worktree/分支进行，不占用当前 `feat/geo-ip-dbs` 工作树。