# 点击与转化字段链路契约

2026-11-11；模块 M1 / #276 / #281。本文描述本分支实现，不代表已经通过 Preview 或生产验收。发布结果及未完成项以对应 Issue 为准。

## 1. 谁产生、谁写入、谁读取

| 信息 | 产生与可信度 | 点击保存 | 转化保存与读取 | UI / 查询 |
| --- | --- | --- | --- | --- |
| Click UUID | 点击入口服务端生成 `clickId`；标识一次点击 | AE b1；ClickContextShard 主键 | D1 conversions.click_id；按 Campaign + clickId 关联 | Clicks/Conversions 主身份列；不是访客或设备 ID |
| Event ID | 转化接收方校验联盟提供的 conversionId | 不属于点击字段 | D1 conversions.conversion_id，保留现有幂等 | 转化 Event ID |
| Sub ID 1–10 | inbound-parameters 统一解析 Campaign/Source/全局别名及请求参数；客户声明 | AE b14–b18 保存前五槽；b20 JSON 保存十槽和状态；DO 保存十槽 | 发生转化后 D1 conversion_click_context.sub_ids_json | 十槽列/CSV；前五槽分别过滤及组合；未知旧单值不推断编号 |
| IP | 正常入口 CF-Connecting-IP；Click API 可为调用方声明，保留 ipSource | AE b19；DO network | D1 network_json → requestContext | 完整文本，不以省略号替代值；IPv6 需独立真实样本验收 |
| ASN、AS organization、country/region/city、colo、IP timezone | 入口 request.cf；由 extractClickRequestContext 投影 | AE b6 country + b19 network；DO 原始 CF 与 network/dimensions | 发生转化后 D1 network_json/dimensions_json | 点击与转化同 reader；AS organization 不标为零售 ISP；colo 是实际边缘节点 |
| HTTP/TLS、RTT、CF Bot 字段 | request.cf 实际提供的值；缺失时不推导 JA3/JA4 或分数 | AE b19 有界投影；DO rawCf | D1 network_json 为投影，不含 rawCf 全文 | 已接列可显示；可筛选项以共享能力目录为准 |
| X-Requested-With | 请求头，属于客户端声明，可自然缺失 | AE b19；DO network；client 中保留兼容值 | D1 network_json；列 reader 兼容 client/network | 列/CSV 及 network 路径筛选；缺失不是 BOT 证据 |
| UA、语言、设备/系统/浏览器 | 请求头与现有解析器；可伪造且可能降精度 | UA 在 b20；语言在 b19；基础维度 b7–b9；DO client/network/dimensions | 转化物化对应 JSON | 共用点击 reader；设备内存、CPU、Canvas 等尚不是这批字段 |
| Referrer、Search engine、Keyword | Referrer/URL 与统一参数解析；保留搜索引擎来源标记 | Referrer b11；搜索信息 b20；DO dimensions/client | D1 dimensions_json/client_json | 搜索字段为空允许为正常请求；不从回调 User-Agent 或来源补值 |
| Campaign/Flow/Offer/Landing/Source | 现有路由与签名归因；CTA 可确定最终 Offer | AE 既有槽位 | D1 conversions 的最终归因；不被入口上下文覆盖 | 商业归因列维持转化事实 |
| UV/Unique | 既有 UniqueShard 判重，不由 request.cf 直接提供 | d1；判重 DO 保留原职责 | 转化自己的 is_unique 保留原契约 | 不把本次点击 UUID 当作稳定访客指纹 |
| 原始 request.cf | 真实入口提供的可序列化对象，保留未知键 | 独立 DO rawCf；不挤入 AE JSON | D1 只保存 raw_cf_status 与投影，未复制原文 | 不默认返回普通列表或 CSV；目前不是长期归档/全点击查询 |

写入入口为 `src/routes/click.ts`，字段投影为 `src/lib/click-request-context.ts`，AE 工厂为 `src/lib/ae.ts`，DO 封套为 `shared/click-context.ts` 与 `src/lib/click-context-store.ts`。转化写入方在原子 batch 内、S2S outbox 消费 changes() 之后登记任务；`src/lib/conversion-context.ts` 负责关联与物化，唯一 Cron 负责重试。`src/lib/conversion-log.ts` 先 JOIN/WHERE 再分页；前端 `web/src/lib/conversions.ts` 复用点击列 reader。

## 2. AE 物理槽位与 JSON 预算

业务字段数不等于物理槽数。本项目 schema v2 目前写 **20 blobs、8 doubles、1 index**：

| 槽位 | 实际内容 |
| --- | --- |
| index1 | Campaign ID |
| b1–b5 | clickId、Offer、Flow、Landing、Source |
| b6–b10 | country、device、OS、browser、isBot |
| b11–b13 | referrer、事件时间、旧单值 subId 兼容 |
| b14–b18 | Sub ID 1–5 的独立投影 |
| b19 | 网络 JSON，代码预算 5,120 UTF-8 bytes |
| b20 | 十槽 Sub ID/状态及客户端 JSON，代码预算 4,096 UTF-8 bytes |
| d1–d4 | Unique、Cost、Revenue 占位、历史常量 1 |
| d5–d7 | 预留数字 0 |
| d8 | schema version |

`shared/click-field-registry.ts` 定义 14 KiB 全部 blobs 合计的应用软门槛及 16 KiB 平台硬门槛。不是每个 JSON 都可以各用 16 KiB。b19/b20 的字段可能因预算被省略，返回 projectionOmissions/状态；超过整点预算则保留原跳转并记录投影失败。数字槽不存字符串标识。AE 采样、保存窗口与批量写入特性没有因增加 JSON 而消失。

## 3. 原点击上下文与转化一致性

ClickContextShard 与 UV DO 独立。clickId 的 SHA-256 前两位确定 256 个 shard；只接受原服务器确定的 Campaign 作用域。记录不可变、幂等，包含采集时间、版本、哈希和七天逻辑有效期。整个封套最多 64 KiB UTF-8；rawCf 超限/序列化失败有明确状态，不把部分投影称为完整原始记录。

转化接受与待关联任务在同一 D1 batch，保持原有 S2S `changes()` 的顺序。postback 路径立即有界尝试解析，失败由带租约的任务重试；批量导入路径登记任务，随后由 Cron 关联。只有真实发生转化的键才物化到 D1，不增加每次点击写 D1。列表不逐行请求 DO，也不在分页后过滤。

`context_snapshot_iso` 是查询会话的上下文快照时间。后续页复用，刷新或换查询条件重新开始；迟到的关联数据要到刷新后才进入同一筛选结果。回调服务器网络事实绝不替代原访客数据。未关联、过期、暂时不可用、历史未知分别表达；已关联记录内某字段缺失可能是源端未提供或投影省略，不能自动归类为机器人。

## 3.1 出站短 subid 归因记录（click-attr:v1）

2026-11-25 起出站 `subid` 是 26 位 Crockford Base32 点击引用（见 [短 outbound subid 设计](superpowers/specs/2026-11-25-short-outbound-subid-design.md)）；2026-12-01 起 `CLICK_ID_FORMAT=unified` 时出站 subid 与内部 clickId 是同一串点分两段统一 ID（见 [统一 ID 设计](superpowers/specs/2026-12-01-unified-click-id-design.md)），归因记录键 = clickId 原串。回传按归因键阶梯（统一 ID 原串 → 短引用解码 click UUID → UUID → ct3）读取独立归因记录。归因记录与入口点击上下文共用 `CLICK_CONTEXT_DO` 绑定，但分片前缀和记录键独立：

| 项 | 规则 |
| --- | --- |
| 分片名 | `click-attr:v1:` + SHA-256(clickId) 前 4 个十六进制字符（65,536 个分片） |
| 记录键 | `attr:<clickId>` |
| 记录字段 | `v`、`clickId`、`campaignId`、`offerId`、`flowId`、`landingId`、`sourceId`、`capturedAt`、`expiresAt`；单条上限 2,048 UTF-8 bytes |
| 有效期 | 7 天（`CLICK_ATTRIBUTION_TTL_MS`）；过期索引 `aexpiry:` 与清理 alarm 复用同一 DO 代码路径（上下文与归因实际落在不同分片），清理只删除本分片的 `attr:` 键 |
| 容量 | 每分片最多 4,096 条（`CLICK_ATTRIBUTION_MAX_PER_SHARD`）；到限返回 `capacity`，不覆盖未过期记录 |
| 写入时机 | 每次构造出站 URL（普通 Offer、Direct URL、v2 flow-delivery、CTA 续跳）写一次；同一 clickId 的 CTA 覆盖只更新归因字段，保留首次 `capturedAt` 与过期时间 |
| 隐私 | 记录只含配置 ID，不含 IP、UA、指纹或 request.cf 事实；`privacy.allowCollectingData=false` 时仍写入 |
| 失败 | 归因写入失败仍返回 26 位短引用（unified 模式返回统一 ID）并记录 `attribution_capture_failed`；该次回传按无效/过期引用返回 422，不回退 ct3。写入在 302 之后经 `executionCtx.waitUntil` 完成（5s 上限，冷分片不拖慢响应）；响应路径只做分片定位 |

回传对短引用返回 422（记录缺失、过期或超窗）或 503（存储不可用）；旧 ct3 回传在过渡期内继续验签。实现入口：`shared/click-attribution.ts`、`src/lib/click-context-store.ts`、`src/durable/ClickContextShard.ts`、`src/lib/outbound-subid.ts`、`src/routes/postback.ts`。

## 4. 有限上线容量与尚未完成的边界

- 新采集要求已确认的隐私设置允许采集、相关 Flow 允许采集。KV 配置缺失或损坏不授权新增原始上下文采集。
- 用户于 2026-11-11 明确批准开启新 ClickContextShard 的七天自动回收。`CLICK_CONTEXT_CLEANUP_ENABLED=true` 启用有界批次清除过期原始上下文及其索引；D1 转化快照与其他 namespace/现有业务数据不删除。七天是逻辑可读窗口，物理清除由 alarm 执行，失败可重试，不承诺精确到秒删除。验收脚本不主动删除远端测试数据。
- 默认每个 shard 最多 1,024 条，最多 262,144 条（分布不均时个别 shard 可更早到限）；每 shard payload 上界 64 MiB、全 namespace 16 GiB，均不含索引/平台开销。到限返回 capacity、记录采集失败状态并继续原跳转，不覆盖未过期记录。自动回收释放过期容量；若七天内流量超过容量，仍可能缺失，必须根据实测流量/费用校准上限，不能宣称无限容量。
- `rawCfStored` 指曾写入在线 DO；`rawCfArchived` 保持 false。D1 的 raw_cf_status 是采集时状态，不能证明原文在任意未来时间仍可读取。
- 本批不交付 R2 长期归档、完整逐点击明细查询、浏览器后到事件、硬件/软件 H/S/V 指纹、PX7 provider 或自动 BOT 拦截；它们仍属 M5/明细阶段，需各自验证。
- 真实云端的冷/热延迟、写入失败、重复回调、跨 Campaign、十槽/五筛选、CSV 和 IPv6 覆盖需逐项写入 Issue。单元测试或合成孤立转化不能替代真实点击到转化证据。

长期方案见 `traffic-intelligence-plan.md`；统一执行与原 Issue 归属见 `module-delivery-plan.md`。
