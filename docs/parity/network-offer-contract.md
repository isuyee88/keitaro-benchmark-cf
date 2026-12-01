# Network 回调与 Offer 参数契约

本契约对应 #301 的实现，描述代码行为，不代表 Preview 或生产验收通过。验证记录见 [图库实施清单](../evidence-gallery-implementation-2026-11-13.md)。

## 方向与消费者

| 配置 | 消费者与作用 |
| --- | --- |
| Network `postback_url` | 联盟向本跟踪器回传的配置参考；保存、复制该值不会安排向联盟外发请求 |
| Network `offer_parameters` | 展开后附加到实际交付的 Offer URL；不附加到入站或出站回传地址 |
| Campaign `s2s_postbacks` | 显式出站目标，优先于 Traffic Source；非空时仅按其状态条件处理，不回退 Source |
| Traffic Source `s2s_postback` | Campaign 未配置有效出站条目时使用的显式出站目标 |

`buildPostbackRequests` 不再使用 Network 兜底。已有 `entity_type=network_id` 的 outbox 记录被领取后标为失败，原因是 `callback_reference_not_outbound`，不会执行 HTTP 请求；人工重试同样受此检查。保留记录，不自动删除历史数据。

## 参数展开与归因

参数保存为 `{name, value}` 行。普通宏从点击执行器提供的规范化参数与实际 Campaign、Flow、Landing、Offer 标识读取；未知宏保留字面值，不猜测替代值。完整可用参数以 [入站参数定义](../../shared/inbound-parameters.ts) 和两个 [点击](../../src/routes/click.ts) / [独立池](../../src/lib/independent-runtime.ts) 调用方为准。

- `{subid}`、`{click_id}`：`CLICK_ID_FORMAT=unified` 时展开为本次统一 Click ID（点分两段 ≤32，见 [统一 ID 设计](../superpowers/specs/2026-12-01-unified-click-id-design.md)），与内部 clickId 同一串；否则展开为 26 位 Crockford Base32 点击引用（可解码回本次点击 UUID）。`{subid:_}`、`{click_id:_}` 两种形态均为同值（统一 ID 无分隔点改写）。ct3 签名令牌仍用于 CTA 能力令牌与内部 API token，不再作为出站 subid。
- 出站 subid 不携带 campaign/offer/flow/landing/source 字段；回传按归因键阶梯（统一 ID 原串 → 短引用解码 → UUID → ct3）读取 `click-attr:v1` 归因记录（7 天 TTL）。旧 ct3 回传在同一过渡期继续执行 HMAC、当前/前一密钥、7 天 TTL 与未来时间检查。
- Offer 原 URL 的签名宏字段、Campaign 参数中承载点击引用的字段受保护；普通同名字段由 Network 覆盖 Campaign。Network 重复参数名取最后一条有效值。
- Network 不能写 `subid`、`token`、`__proto__`、`constructor`、`prototype`。`click_id` 仅接受上述短点击引用宏模板，不能映射任意外部标识。
- URL builder 保留其他 query 与 fragment，按查询参数规则编码一次。原 URL 没有签名宏时继续追加 `subid`。空字符串行不覆盖现有 URL 值。
- JSON 字符串上限 20,000 字符、最多 50 行、参数名最多 100 字符、模板及展开值最多 2,048 字符。无效行跳过；超长展开整行跳过，不能截断展开值。

实现入口：[参数解析](../../src/lib/network-offer-parameters.ts)、[唯一 URL builder](../../src/lib/click-url.ts)、[Crockford 编解码](../../src/lib/crockford-base32.ts)、[出站 subid 发射](../../src/lib/outbound-subid.ts)、[短引用回传解析](../../src/routes/postback.ts)、[ct3 能力令牌](../../src/lib/ct3.ts)。本契约不宣称覆盖 Keitaro 的全部宏或任何联盟真实账户的验收。

## 关联与配置传播

legacy/paired、独立池 Before/After Click、CTA 续跳和容量 fallback 均读取实际交付 Offer 的 Network 参数。Offer 换绑、Network 暂停/归档/恢复及旧快照修复使用同一投影；只有 active 且未归档的 Network 提供参数。

D1 是关系与配置真源；Offer KV 快照包含 `networkOfferParameters`。Network 更新立即尝试发布前 10 个未归档关联 Offer，其余由既有有界 Cron 扫描收敛，发布失败也可由该机制恢复。因此不能承诺全部关联 KV 快照立即一致。容量检查在已有 SQL 中关联 Network，没有新增单独逐点击 Network 查询。

实现入口：[Offer 发布](../../src/lib/offer-config.ts)、[容量查询与替代](../../src/lib/offer-capacity.ts)、[有界修复](../../src/lib/runtime-snapshot-repair.ts)。本次不新增表或迁移。

## 可重复验证

- `src/lib/network-offer-parameters.test.ts`、`src/lib/click-url.test.ts`、`src/lib/ct3.test.ts`：宏、编码、冲突、长度边界与签名/TTL。
- `src/lib/crockford-base32.test.ts`、`src/lib/outbound-subid.test.ts`、`src/lib/click-attribution.test.ts`：短引用往返、26 位长度、归因记录构建与回滚开关。
- `src/routes/network-offer-runtime.test.ts`、`src/lib/independent-runtime.test.ts`：真实 SQLite 下点击、CTA、容量替代及回传链路。
- `src/lib/postback-outbound.test.ts`、`src/lib/postback-outbox.test.ts`、`src/lib/import-conversions.test.ts`：出站方向和历史任务阻断。
- `src/routes/admin.test.ts`、`src/lib/runtime-snapshot-repair.test.ts`、`src/lib/runtime-snapshot-reconciliation.test.ts`：换绑、状态、超过 10 个关联对象、发布失败与修复。
- `src/lib/offer-capacity-d1.test.ts`：本地 workerd/D1 查询；夹具包含 Network 关系表，不等同远端 D1 验收。

浏览器表单的 mock 保存/回读仅验证前端契约。真实联盟回调、远端 Preview、生产与传播时延仍需各自证据，不能由本地测试代替。
