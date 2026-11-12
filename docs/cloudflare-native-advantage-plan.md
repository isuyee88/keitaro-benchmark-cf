# Cloudflare 原生优势计划：域名编排 + request.cf Bot 判定 + MCP 工具链（2026-11-12）

> 目标口径（用户 2026-11-12）：不止对齐 Keitaro，要在功能与性能上**完整替代**它。本文把 Keitaro 做不到或做得差、而 Cloudflare 平台原生就能做好的三件事定为方案，并给出替代判定（旧→新）、迁移/回滚与验收。属于"落后即先报后换"流程中的**报告**环节，实施前需用户批准标注 `[待批准]` 的决策。
> 官方依据均已用 Cloudflare API MCP `docs()`/`search()` 复核（2026-11-12），引用见各节。

## 1. 域名编排：用账户内 Zone 直接派生跟踪/落地页三级域

### 1.1 Keitaro 现状（对标）
Keitaro 的 Cloudflare 集成（docs.keitaro.io/en/third-party-integrations/cloudflare.html，expert/team/enterprise 版）：用户填 Zone-Edit token，Keitaro 在 CF 建子域 A 记录指向 Keitaro 服务器 IP，并在服务器换 IP 时重绑；SSL 由 Keitaro 自签或 CF 代理。本质是"把 DNS 指向一台机器"。

### 1.2 我方现状
- `domains` 表存 hostname/campaign/status/https_only/index_page/catch_not_found/default_campaign 等字段，`POST /:id/check` 仅做 favicon 可达探测（HTTPS 优先、失败回退 HTTP，`src/lib/domain-check.ts`）。
- 生产入口只有 wrangler.jsonc 写死的一个 Custom Domain `p.isuyee.com`。新增跟踪域 = 改配置 + 重新部署。
- #147 已裁决不做"服务器 IP/DNS 面板"，因为 Workers 架构无此层。这正是可以反超的点。

### 1.3 方案（旧→新）

| 项 | 旧 | 新 |
|---|---|---|
| 添加域名 | 手填 hostname，只存库 | Domains 页「从 Cloudflare 账户选择 Zone → 输入子域标签 → 一键挂到 Worker」 |
| 路由落地 | 改 wrangler.jsonc 重部署 | 运行时调 `PUT /accounts/{account_id}/workers/domains`（Attach Worker Domain，权限 Workers Scripts Write）即时生效，CF 自动建 DNS + 证书 |
| 可用性 | favicon 探测 | 读 Worker Domains 列表状态 + `GET /zones/{zone_id}/dns_records` 核对；证书由 CF 托管无需 SSL 日志页 |
| 删除 | 软归档 | 归档同时 `DELETE /accounts/{account_id}/workers/domains/{id}`（可逆：重新 attach） |
| 批量子域 | 无 | 批量输入标签 → 并行 attach；或走 `*.sub.zone/*` 路由 + 通配 DNS（见 1.5） |

数据模型增量（expand-only）：`domains` 增 `zone_id`、`zone_name`、`cf_domain_id`、`cf_status`、`routing_mode('custom_domain'|'wildcard_route'|'external')`。现有 `hostname` 行默认 `external`（用户在 CF 外自管，保留旧行为）。

### 1.4 官方约束（已复核）
- Custom Domain 不支持通配 DNS，必须精确主机名；每 Zone 上限 100 个 Custom Domain（Workers Limits）。超过走 1.5 的通配路由。
- Custom Domain 不能建在已有 CNAME 记录的主机名上。
- Universal SSL 覆盖一级子域；更深层（`a.sub.zone`）需 Total TLS 或 Advanced Certificate（$10/月）`[采购待批准]`，一级子域方案不需要。
- Attach Worker Domain 需 `service` = Worker 名 `keitaro-benchmark-cf`，`zone_id` 必填；staging/prod 同 Worker，attach 即生产（与现有部署语义一致）。

### 1.5 通配路由备选（>100 域或海量一次性子域）
在 Zone 建一条代理 `AAAA * 100::`（originless）+ Worker Route `*.zone/*`，所有子域即时命中同一 Worker，由代码按 hostname 查 D1 `domains` 决定 Campaign。优点：零 API 调用、无数量上限；缺点：Universal SSL 只保一级通配，且 Route 不自动管证书。建议：默认 Custom Domain，Zone 内域名 >80 时自动切通配模式。

### 1.6 凭据与安全 `[待批准]`
- Worker 需要一个**最小权限 API Token**作为 secret（`CF_DOMAIN_TOKEN`）：Zone Read + DNS Write + Workers Scripts Write，Zone Resources 限定为用户勾选的 Zone。不复用 CI 的宽 token。
- 所有写操作走 `requireAdmin` + 操作审计（`admin_logs`）；attach/detach 为生产级写，UI 二次确认。
- Account ID 已在 repo secrets（`CLOUDFLARE_ACCOUNT_ID`）。

### 1.7 验收
- 从 UI 选 Zone 输入 `t1` → 60 s 内 `https://t1.<zone>/c/<token>` 返回 302，DNS 记录可在 CF 列表看到。
- 归档后 detach 成功且重新 attach 可恢复。
- e2e：CF API 以 route mock 桩；真实验收在 Preview 对专用测试 Zone 执行。
- 失败路径：token 权限不足 → 明确 403 文案；主机名冲突 CNAME → 明确提示；Zone 达 100 上限 → 建议通配模式。

## 2. Bot 判定：以 request.cf 为第一证据源

### 2.1 现状
- `isLikelyBot(ua)` 正则 + 设置里 UA 签名/IP 名单/空 UA（`src/lib/runtime-settings.ts:257`）。
- `click-request-context.ts` 已投影 asn/colo/tls*/clientTcpRtt/botManagement/verifiedBotCategory 到 AE b19，但**判定链不读这些字段**。
- `enableSpambotList` 零数据源（#146）。Geo DBs 页列 Bot Management 为 "Not verified"（本轮已改为 "Not subscribed (Enterprise)"）。

### 2.2 request.cf 字段可用性（官方复核）

| 字段 | 所有计划 | 需 Bot Management（Enterprise） |
|---|---|---|
| asn / asOrganization / country / region / city / colo / continent / latitude / longitude / postalCode / timezone / isEUCountry | ✅ | |
| httpProtocol / tlsVersion / tlsCipher / tlsClientHelloLength / tlsClientRandom / tlsClientExtensionsSha1 / tlsClientCiphersSha1 / clientTcpRtt / clientQuicRtt / edgeL4.deliveryRate / clientAcceptEncoding | ✅ | |
| verifiedBotCategory | ✅（文档列于全计划） | |
| botManagement.{score, verifiedBot, staticResource, ja3Hash, ja4, detectionIds, jsDetection.passed, signedAgent, corporateProxy} | | ✅ 订阅后才非 null |

结论：**不买 Bot Management 也有一整组稳定信号**，Keitaro 自托管拿不到 TLS 指纹和边缘 RTT。

### 2.3 方案：可解释的证据组评分（影子运行优先）

```
evidence = {
  ua_signature      (现有正则/名单)                       weight 高
  verified_bot      (cf.verifiedBotCategory 非空)           → 直接标 bot:verified，不计 cost
  datacenter_asn    (asOrganization 命中云厂商/托管列表)    weight 中
  tls_anomaly       (tlsVersion<1.2 | ClientHello 长度异常 | 与 UA 声称浏览器不符的 ciphers sha1 组) weight 中
  rtt_anomaly       (clientTcpRtt < 2ms 且 colo 远离 country) weight 低
  headless_hints    (缺 Accept-Language / clientAcceptEncoding 空 / httpProtocol=HTTP/1.0) weight 低
  bm_score          (botManagement.score<30 且非 verifiedBot) 订阅后启用，weight 最高
}
```
- 输出 `bot_reason[]` + `bot_score` 写入 AE b20 JSON 与 ClickContextShard；`isBot` 仍为布尔，由阈值决定。
- **阶段 1 影子**：只记不拦，Traffic log（#298）展示每击命中的证据；两周后看误报分布再定阈值。
- **阶段 2 生效**：Flow Filters 的 `Bot` 维度改为三值 `human | suspected | verified_bot`，并新增 `ASN organization`、`TLS fingerprint` 过滤器（已在 61 类目录中标 provider-required 的 Proxy/运营商维度保持不可用，不假装）。
- Settings → Bot lists：删除 `enableSpambotList` 死开关（#146 处置 b），改为「数据中心 ASN 名单（内置 + 自定义）」与「信任 ASN/IP 排除名单」。
- Geo DBs 页：Bot Management 行改为「未订阅（Enterprise）」并给出订阅后自动启用说明；不再显示 "Not verified"。

### 2.3b PX7 公开代理库接入（用户 2026-11-12 提供 IP2PROXY-LITE-PX7.CSV.zip）

**数据实测（2026-11-12，文件日期 2026-11-06，隔离目录流式解析）**

| 项 | 值 |
|---|---|
| 行数 / 列数 | 3,034,325 行 / 12 列（ip_from, ip_to, proxy_type, country, country_name, region, city, isp, domain, usage_type, asn, as） |
| IP 版本 | 仅 IPv4；IPv6 是另一个下载件 `IP2PROXY-LITE-PX7.IPV6.CSV`，本次未提供 → IPv6 标 `not_covered` |
| proxy_type | 100% `PUB`（LITE 只含公开代理；VPN/TOR/RES/SES 等为商业版） |
| usage_type | DCH 97.7%，ISP 0.9%，EDU 0.9%，ISP/MOB 0.4%，其余 <0.1% |
| 覆盖地址数 | 3,393,476（≈ IPv4 空间 0.08%）；92% 行是单 IP，最大区间 2,816 |
| 分布 | 209 国 / 19,341 ASN；US 35%、RU 6%、DE 5%；Top ASN Amazon 16509 + 14618 占 18% |
| 体积 | CSV 474 MB，gzip 23.7 MB |
| 许可 | LITE：免费商用，**禁止再分发/转售**，站点与文档须加 IP2Location LITE 致谢语；LITE 更新频率双周/月初 |

**结论**：PX7 LITE = "已知公开代理 PUB 名单"，命中是强证据，**未命中不是干净证明**（覆盖 0.08%）。97.7% 标 DCH 与证据组的 `datacenter_asn` 高度重合，可互为校验；0.9% ISP/EDU 命中是 ASN 名单抓不到的增量。

**接入设计（不新增付费服务）**
- 离线构建（本机 `ops/scripts/dev/px7-build.mjs`，CSV 不入仓）：相邻同属性区间合并 → 按 /16 分片，每条 12 B（start u32, end u32, attrIdx u32），分片内有序 → 二分查表；属性表（proxy_type/country/usage_type/asn/isp 去重）单独 JSON；manifest 记版本、分片 n/bytes/sha256 前缀。
- 原型实测见下表；manifest 1.1 MB 偏大，实现时改为按 /8 聚合的二级 manifest（218 条）+ 分片内自描述，首屏只读 1 个小对象。
- 存储：新 KV namespace `PX7_DB`（KV 单值上限 25 MiB，分片远在其下；2.1 万 key 每月重写在付费档 100 万写入/月内）。不用 R2（点击路径多一跳 Gateway）；不用 D1（逐击查询违反"点击不写/不查 D1"）。
- 点击路径：与现有 KV 配置读并行 `Promise.all`，**25 ms 预算**，超时记 `px7_status=timeout` 继续 302；命中写 `open_proxy`（含 usage_type/asn/isp/db_version）到 AE b19 与 ClickContextShard；isolate 内 LRU 缓存热门分片。T02 TTFB<300 ms 不变，影子期用 `clientTcpRtt`/AE 核对增量延迟。
- 版本切换：先写新版本分片，再切 manifest；旧版本保留一轮。更新由用户每月手下载（LITE 账号不共享），脚本校验行数/边界/校验和后 `wrangler kv bulk put`。
- UI：Geo DBs 页增行「IP2Proxy LITE PX7 · PUB · IPv4 · 版本日期」，页脚致谢语；Flow Filters 的 `Proxy` 维度从 `provider_required` 变可用（三值 `pub | not_listed | unknown`）。
- 证据组新增 `open_proxy`（权重高，与 `verified_bot` 互斥：verified bot 优先）。

| 原型指标（2026-11-12） | 值 |
|---|---|
| 合并后行数 | 3,034,325 → 2,585,717（相邻同属性合并，-14.8%） |
| /16 分片数 / 总字节 / 最大分片 / gzip | 21,338 / 31.0 MB / 329 KB / 7.8 MB；属性表 47,689 条 2.0 MB；manifest 1.1 MB |
| 抽样命中 / 误报 / 查表耗时 | 60/60 区间中点命中；8.8.8.8、1.1.1.1、192.168.0.1、10.0.0.1 零误报；9.5 μs/次（Node 本机，含二分） |

### 2.4 替代判定
Keitaro 的 BotDB2 是离线 IP/UA 库；我方方案在**每一击**上用实时边缘信号，且可解释。两者功能逻辑完整覆盖（名单 + 启发），新方案多出 TLS/RTT/ASN 维度。属"落后即换"，`[待批准]` 项：是否购买 Bot Management（Enterprise，非本阶段）。

### 2.5 验收
- 单测：每条证据规则独立 fixture；verified bot 不计 cost。
- 影子期报表：Suspicious% 列（兑现 #65 的 Suspicious% 需求的数据源）。
- 真实样本：curl/HTTPie/Playwright headless 三类请求各 20 击，命中率与 reason 记录。

## 3. MCP 与工具链

### 3.1 已配置（本次）
- 项目级 `.mcp.json`（提交入库，OAuth 浏览器授权，不含 token）：`cloudflare-docs`、`cloudflare-observability`（Workers 日志/分析排障）、`cloudflare-browser`（Browser Rendering 截图/抓页，用于对标抓取替代本地 CDP 脚本）。
- Codex 侧 `.codex/config.toml`：2026-11-12 已将 `cloudflare_api` 纳入仓库白名单（`codex-preflight.mjs` EXPECTED_SERVERS，仅 `search`/`docs`，不放行 `execute`）；smoke 以 oauthOnly 规则判 unavailable。
- `cloudflare-api`（Code Mode，2,500+ 端点）**只保留在用户级配置**（bearer = `CLOUDFLARE_API_TOKEN`，由 `ops/scripts/dev/setup-mcp.mjs` 烘焙）。2026-11-12 实测：项目级 `.mcp.json` 若同名声明无 header 的 OAuth 版会**遮蔽**用户级条目，使工具要求 OAuth 授权而不可用；已从项目级移除。docs/observability/browser 三个无用户级条目，首次使用需在交互式会话 `/mcp` 批准。

### 3.2 Radar 数据源（用户 2026-11-12 批准接入）
- Cloudflare 官方已把 `radar.mcp.cloudflare.com` 标记 **Deprecated**，全部 279 个 Radar 端点（含 `/radar/bots/*`、`/radar/entities/asns/*`、`/radar/entities/asns/botnet_threat_feed`、`/radar/verified_bots/top/bots`）已由 `mcp.cloudflare.com/mcp` 的 `search()/execute()` 覆盖（github.com/cloudflare/mcp-server-cloudflare README，2026-11-12 复核）。
- 因此**不单独接 radar 服务器**，Radar 数据通过已接入的 `cloudflare-api` 取用；Bot 证据组的 ASN 名单基线用 `/radar/entities/asns/botnet_threat_feed` 与 `/radar/http/summary/bot_class` 建。
- `dns-analytics.mcp.cloudflare.com`：同理由 cloudflare-api 覆盖，不单独接。

### 3.3 不建议
- 第三方 "Cloudflare DNS MCP" 等社区服务器：官方 Code Mode 已全覆盖。
- 把宽权限 `CLOUDFLARE_API_TOKEN` 注入 MCP（AGENTS.md 已禁止）。

## 4. 排期建议
- 域名编排：独立 epic，放在波 C′ 之后（依赖 #280 门禁与 D1 迁移）；预计 1.5 周。
- Bot 证据组影子期：可与波 B′ 并行（只写不拦），1 周实现 + 2 周观察。
- MCP：已完成；Radar 经 cloudflare-api 取用（§3.2），不另接已废弃服务器。

## 5. 用户裁决（2026-11-12）
1. **域名 token**：用户授权用现有 token 自行处理。本机用户环境变量有**两组** Cloudflare token，2026-11-12 同一探针矩阵实测：
   | 探针 | `CLOUDFLARE_API_TOKEN`（"Cloudflare Agent Token - 2026-11-04"） | `CF_AIG_TOKEN`（平台仓 AI Gateway 计费凭证） |
   |---|---|---|
   | accounts / zones 列表 | OK / 12 zones | 空（无账户、无 zone 资源） |
   | DNS 读 / TXT 建删往返 | OK / OK | 10000 Authentication error |
   | Worker Domains 列表 / attach | OK / 到达业务校验 10092 | 10000 |
   | Worker scripts / settings / secrets 读 | OK | scripts 空，secrets 无权 |
   | D1 / KV 列表 | OK | 10000 |
   | AI Gateway / Radar | OK / OK | OK / OK |
   | Universal SSL 读 | 9109 | 9109 |
   | `/user/tokens`、permission_groups、account tokens（签发子 token） | 9109 | 9109 |
   结论：`CF_AIG_TOKEN` 只有 AI Gateway（+ 公开 Radar），与域名编排无关。**2026-11-12 晚更新**：用户为 `CLOUDFLARE_API_TOKEN` 补 API Tokens Write（用户级）后，已由它签发最小权限 token `keitaro-benchmark-cf CF_DOMAIN_TOKEN - 2026-11-12`（账户：Workers Scripts R/W；11 个 active Zone：Zone Read、DNS R/W、Workers Routes Write、SSL Read），正向（DNS 往返、Worker Domains、SSL 读）与负向（D1/KV/tokens 均拒）验证通过，并以 `wrangler secret put` 注入生产与 Preview base-config 的 `CF_DOMAIN_TOKEN`。新增 Zone 须在 Dashboard 为该 token 追加 Zone 资源；`CLOUDFLARE_ACCOUNT_ID` 实现时同样注入。
2. **域名模式**：Custom Domain 默认，Zone 内 >80 个时切 `*.sub.zone/*` 通配路由 + originless DNS（自动，UI 提示）。
3. **Bot 证据组**：批准进入影子期；删除 `enableSpambotList` 死开关。
4. **Radar**：批准接入；按 §3.2 经 cloudflare-api 取用，不单独接已废弃服务器。
5. **Bot Management 订阅**：不订阅。`botManagement` 分支保留为"订阅后自动启用"，Geo DBs 页文案改为「未订阅（Enterprise）」。
