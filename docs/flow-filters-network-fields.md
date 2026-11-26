# Flow Filters：请求期网络/Bot 字段

> 对应实现：`shared/flow-filters.ts`（目录与校验）、`src/lib/request-filter-values.ts`（请求值注入）、`src/lib/flow-filter-runtime.ts`（数值比较）。

## 规则

- 只纳入**点击路由决策时已经存在**的字段；Flow/Offer/Landing 的最终选择、转化指标等“决策后”字段不在目录中。
- 数值字段支持 `=`、`≠`、`>`、`≥`、`<`、`≤`；文本字段支持 exact / contains / safe mask。
- 请求未携带或类型不符 → 该条件 `unavailable`，按三态语义跳过该 Flow（不会当成 0 或空串）。
- 目录、校验、运行时、UI 共用一份定义；新增字段只改目录与请求值映射。

## 字段

| 过滤器 | 来源 | 类型 | 说明 |
|---|---|---|---|
| `client_tcp_rtt` | `request.cf.clientTcpRtt` | number | 客户端 TCP RTT（ms） |
| `client_quic_rtt` | `request.cf.clientQuicRtt` | number | 客户端 QUIC RTT（ms） |
| `edge_delivery_rate` | `request.cf.edgeL4.deliveryRate` | number | 边缘投递速率 |
| `asn_number` | `request.cf.asn` | number | ASN（数值比较） |
| `as_organization` | `request.cf.asOrganization` | text (contains) | AS 组织名 |
| `colo` | `request.cf.colo` | text | Cloudflare 边缘机房 |
| `http_protocol` | `request.cf.httpProtocol` | text | HTTP 协议 |
| `tls_version` / `tls_cipher` | `request.cf.*` | text | TLS 版本/套件 |
| `ip_timezone` | `request.cf.timezone` | text | IP 时区 |
| `continent_code` | `request.cf.continent` | text | 大洲代码 |
| `postal_code` / `region_code` | `request.cf.*` | text | 邮编/地区码 |
| `is_eu_country` | `request.cf.isEUCountry` | boolean | 是否 EU 国家 |
| `request_priority` | `request.cf.requestPriority` | text | 请求优先级 |
| `client_accept_encoding` | `request.cf.clientAcceptEncoding` | text | Accept-Encoding |
| `bot_score` | 内部 Bot 证据风险分 | number | 0–100，高 = 更像 Bot；始终可用 |
| `bot_management_score` | `request.cf.botManagement.score` | number | Cloudflare 原始分 1–99，**低 = 更像 Bot**（套餐支持时） |
| `client_trust_score` | `request.cf.clientTrustScore` | number | 客户端信任分（套餐支持时） |
| `verified_bot_category` | `request.cf.verifiedBotCategory` | text | 已验证 Bot 类别 |
| `ja3_hash` / `ja4` | `request.cf.botManagement.*` | text | TLS 指纹 |
| `sec_ch_ua` / `sec_ch_ua_platform` / `sec_ch_ua_mobile` | 请求头 | text | Chromium Client Hints |

## 机器人判定示例

阈值需按真实流量校准，本文不预设准确率：

- `edge_delivery_rate < 5000` **AND** `client_tcp_rtt > 300` → 低质量链路/可疑 Bot；
- `verified_bot_category` contains `automated` **OR** `bot_score ≥ 90`；
- 使用 Cloudflare 原始分时注意反向：`bot_management_score < 10` 才是高可疑；不要与 `bot_score` 的高低方向混用；
- `as_organization` contains 机房/云厂商名 **AND** `client_quic_rtt < 20`；
- 与现有 `bot`、`proxy`、`ip_class`、`limit_clicks` 条件组合使用（外层 AND/OR + 行内 AND/OR）。

## 兼容

- 旧 v2 过滤器配置继续解析；新增 `match` 枚举不改变旧行语义。
- `asn` 保持文本精确匹配；数值比较请用 `asn_number`。
- `bot_management_score`/`client_trust_score` 在未启用的套餐中恒为缺失 → 相关条件 `unavailable`，Flow 会被跳过；请用 OR 分支或独立 Flow 兜底。`bot_score` 是内部计算的风险分，不依赖套餐。