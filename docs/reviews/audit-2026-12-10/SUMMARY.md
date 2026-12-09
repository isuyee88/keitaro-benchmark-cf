# 跟踪平台全面评审总报告

> 基线：`main` @ `3695ebd7f`（2026-12-10）
> 方法：12 维度只读分域审计 + 对抗式复核；每条结论带 `文件:行号` 硬锚点
> 分维度详报：[D1](D1.md) · [D2](D2.md) · [D3](D3.md) · [D4](D4.md) · [D5](D5.md) · [D6](D6.md) · [D7](D7.md) · [D8](D8.md) · [D9](D9.md) · [D10](D10.md) · [D11](D11.md) · [D12](D12.md)
> 本文件是**规划与诊断**，不是达标报告。

---

## 一、总判断（三视角）

**AI 开发工程师视角**：这是一个**工程完成度显著高于同阶段项目**的代码库——点击热路径已做到稳态零 D1 读、写全部 `waitUntil` 异步化、302 构造最小化、容量计数用 DO 事务保证并发正确、Flow 发布有租约与幂等收据、ct3/cta2 学者级签名分层、ZIP 解压有真实预算而非信任 header。问题不在"写得糙"，而在**契约分裂**：同一事实存在两份白名单/两套解释器/两个时间基准，代码各自正确、合起来错。这类缺陷不会被类型检查和单测抓住，只会以"报表数字不对"的形式暴露。

**Cloudflare 架构师视角**：选型是对的（Workers + D1 + AE + DO + KV + Cron，边缘就近 + 读副本 + 事件投影），但有**四处违反平台约束的用法**：① 把 Analytics SQL（最终一致、可采样、有超时的分析服务）当成限流计数器放进 302 同步路径；② 把 D1 **主库**读（`first-primary`）放进 1/3 Flow 的点击路径；③ 用"整小时 DELETE + 全量 INSERT"做 rollup，把 D1 最贵的写资源放大 6 倍；④ 把最多 5000 条 corrections 塞进 D1 单行。加上 `retention.ts` 是零调用方的死代码，而 **D1 10 GB 是官方明示不可提高的硬顶**，容量拐点已经算得出来。

**联盟营销团队 CEO 视角**：产品在"能不能跑"上已经过关，在"能不能卖"上有三道硬伤：

1. **钱的数字不可信**：缺 `status` 的回传被记成已确认销售（收入虚增）；`rebill` 续费收入在所有报表里恒为 0（收入漏计）；多币种原币相加（ROI 跨币种相除）；媒体成本自动同步"成功"但对报表零作用（ROI 里没有真实成本）。**四个方向同时偏，且没有一个指标能指出来。**
2. **迁移即掉单**：只有 3 个流量源适配器、2 个通用联盟适配器；Taboola/Outbrain/MGID/Google Ads/Meta/TikTok 成本零原生支持；"模板库"是 22/23 条未入版本库的私有派生数据（还带个人账号邮箱）。竞品是 70–190+ 模板开箱可用。
3. **交付不是 SaaS**：无多租户/团队/代理商模型、无对外 REST API + API Token、无定时报表与邮件投递、无 RUM 与 SLO、自动化部署恒走 `--bypass`、`e2e/` 下 719 条 UI 断言在任何环境都不执行。

**一句话**：**内核已达/超同类水准，但"资金口径正确性"、"集成广度"、"可售性"三层还是半成品。** 建议按本报告第四节分四波推进：先止血资金口径与合规，再补性能与可观测，再做集成广度，最后做 SaaS 化。

---

## 二、与同类软件的功能指标对标矩阵

> 判定口径：✅ 达到或超同类；⚠️ 弱于同类；❌ 缺失/不可用。
> 外部竞品行为来自仓库已归档对标文档（`docs/keitaro-semantic-diff-2026-11-15.md` 等）与 D2 本次对 Keitaro 官方页的实抓（2026-12-10）。**Voluum / RedTrack / PeerClick / Post Affiliate Pro 的对应单元格本轮无法联网核实（`web_search` 返回 HTTP 402、`web_fetch` 网络不通），统一标 `[待核]`**，不作为对外承诺依据。

### 2.1 点击与重定向（D1）

| 指标 | 本平台 | Keitaro | Voluum/RedTrack | 判定 |
|---|---|---|---|---|
| 稳态热点击 D1 读次数 | 0（L1→memo→Cache API→KV→D1 分级） | 内存/DB 缓存 | 推送式缓存 | ✅ |
| 302 响应构造 | `new Response(null)`，无 body、无重写 | 同 | 同 | ✅ |
| 点击路径同步写 | 全部 `waitUntil`/`defer` | — | — | ✅ |
| 冷 isolate 首击跨区往返 | 6–8 次 KV | — | — | ⚠️ |
| 真实客户端 302 P95 | **无达标证据**：AE `d7` p95 403ms、冷击 728ms、客户端口径 944–1235ms | 未公开 | 未公开 | ❌ 未达成 200ms |
| v2/independent 分支 | D1 **主库** 2–3 次同步读，deadline 1000ms | 无此类路径 | 无 | ⚠️ |
| `limit_clicks` 实现 | 每击一次 AE Analytics SQL（`bypassCache`，deadline 1500ms） | DB 计数器 | 有状态计数器 | ⚠️（严重） |
| 容量/停用 Offer 失效上界 | **3600s**（文档仍写 2s） | 达到上限即停投 | 强一致 | ❌ 与商务口径冲突 |
| 重定向类型 | 301/302/meta/js；`curl`/`remote` 无 body 上限与超时 | 8 类含 CURL/FormSubmit/iframe/REMOTE | 多类 | ⚠️ |

### 2.2 转化与归因（D2）

| 指标 | 本平台 | Keitaro（实抓 2026-12-10） | 判定 |
|---|---|---|---|
| 必填参数 | `subid` + `status` + **`conversionId`（额外强制）** | `subid` + `status` | ⚠️ |
| 缺 `status` 处理 | **记 `approved` + `sale`**（收入入账） | 忽略并记日志 | ❌ P0 |
| 未训练 `status` | 记 `approved` + `custom`（报表不可见但发 CAPI） | 忽略并记日志 | ❌ |
| `tid` 语义 | 必填 + **全库唯一**（跨 Network 同号 409） | 可选；同 subid 覆写 | ⚠️ |
| 负值 payout（拒绝对冲） | ✅ 已支持并有测试 | ✅ | ✅ |
| 多币种 | **原币相加，报表混算**；成本无币种 | 账户币种 + 每日两次汇率 | ❌ |
| `rebill` 续费 | 有枚举，**无转化类型、无指标、收入恒 0** | 独立类型 + `rebills` 指标 | ❌ |
| `{status:mapping}` / 时间宏 | ✅ 已实现 | ✅ | ✅ |
| `{revenue:currency,percent}` | **百分比当小数位、不换汇** | 币种 + 百分比（`{revenue:USD,70}`） | ❌ |
| `{tid}` / `{_raw}` 原样前缀 | **缺失，字面量外发** | 内建 + `_` 前缀 | ❌ |
| S2S 队列/退避/目标内顺序/幂等 | ✅ 租约+退避+顺序守卫+`Idempotency-Key` | 队列+去重 | ✅ 领先 |
| S2S 终态失败人工重发 | **无入口** | 有 | ⚠️ |
| CAPI 事件身份字段 | **`user_data:{}` / `user:{}` 空**，无 `client_user_agent`/`event_source_url`/`fbc`/`ttclid` | 有 FB 集成 | ❌ |
| CAPI 投递方式 | **仅手工按钮**，游标 `created_at >` 永久漏发迟到/同时间戳转化 | 自动 | ❌ |
| Postback 鉴权 | 共享密钥 + per-Network 摘要 + IP 限流；**无 IP 白名单/签名/时间窗**；保留 `?key=` | URL 内 tracker key | ⚠️ |

### 2.3 报表（D3）

| 指标 | 本平台 | Keitaro/Voluum | 判定 |
|---|---|---|---|
| 派生指标口径（CR/EPC/ROI/Profit） | ✅ 单函数推导，Σ 尾行按 Σ分子/Σ分母 重算 | — | ✅ |
| 指标数量 | 30 个目录项，**缺 Voids/Refunds/Rebills** | 含作废/退款/续费 | ⚠️ |
| 维度覆盖 | 15 实体维 + 6 时间维 | Keitaro 20+ / Voluum 30+ | ⚠️ |
| 报表过滤算子 | **4 个**（eq/neq/in/not_in），字段 10 个 | 等值/不等/包含/区间/指标侧条件 | ❌ |
| 报表时区 | 账户级 IANA（已支持），**无 per-request** | per-request `timezone` | ⚠️ |
| 时间桶基准 | **桶按 UTC 切、日界按 reportTimezone**（两套日历并存） | 单一基准 | ❌ |
| Trends 维度趋势 | `country/device/os/browser/subId1-5` **谎报转化可用，收入恒 0** | 能力矩阵统一 | ❌ |
| 历史回溯 | `click_stats_hourly`+`/api/report/range` 已实现，**前端从未接线**（"All time" 实际 90 天） | 自托管不限历史 | ❌ |
| 定时报表/邮件投递 | **无** | Keitaro/Voluum 有 | ❌ |
| 大导出 | 点击日志服务端流式 10 万行 ✅；**报表仅浏览器端 5000 行/2 MiB** | 异步队列 | ⚠️ |

### 2.4 Flow 与优化（D4）

| 指标 | 本平台 | 同类 | 判定 |
|---|---|---|---|
| 三值过滤（match/no_match/unavailable） | ✅ 严格，`IS_NOT` 下不反转 | — | ✅ |
| 过滤算子目录 | ~70 个单一事实源（GEO/网络/设备/Sub ID 1–30/CH/TLS/JA3/JA4/RTT） | Keitaro 相近 | ✅ |
| 唯一性分层 | campaign/flow/global 三层，**默认 24h 已对齐 Keitaro** | 24h | ✅ |
| Default/Forced/Regular 顺序 | ✅ 与 Keitaro 语义一致，负向分支有测试 | ✅ | ✅ |
| 共享 Flow 每 Campaign 权重覆盖 | ✅ 读取正确 | — | ✅ |
| 容量并发 | ✅ DO 事务，N 并发对 cap K 恰好 K | — | ✅ |
| 正则过滤 | **显式拒绝**（Keitaro 有 Regexp） | ✅ | ❌ |
| **阈值自动切流/自动停投** | **无**：`optimization_proposals` 只出提案，`executed` 无写入方，无执行器、无 cron | Voluum Automizer / RedTrack Auto-Rules | ❌ |
| 基于转化的自动规则 | 无（只有 URL 可用性监控） | ✅ | ❌ |
| 风控规则不可用可见性 | **仅一条 `console.warn`**，无指标/告警/UI | 保存期即标灰 | ❌ |
| CF 原生 Bot（差异化卖点） | 默认 **shadow 不拦截**，阈值未校准，无能力探测 | — | ⚠️ |
| 告警体系 | `capHit` **可配但永不触发**；规则无作用域；每小时一次；只通知不动作 | 按 Campaign/Path 作用域、分钟级、可绑定动作 | ❌ |

### 2.5 集成与生态（D7）

| 指标 | 本平台 | Voluum | RedTrack | Keitaro | 判定 |
|---|---|---|---|---|---|
| 流量源原生适配器 | **3**（trillion / activerevenue / propellerads） | 70+ 模板 | 100+ 集成 | 模板库 | ❌ |
| 联盟网络适配器 | **2**（generic_csv / generic_json） | 多 | 多 | 模板库 | ❌ |
| Taboola/Outbrain/MGID/ZeroPark | **0 命中** | 有 | 有 | 有 | ❌ |
| Google Ads / Meta / TikTok **成本**拉取 | **无** | 有 | 有 | 有 | ❌ |
| 转化事件回传（CAPI） | 有（但半成品，见 2.2） | 有 | 有 | 有 | ⚠️ |
| 成本同步 → ROI 可下钻 | **静默空转**（键不匹配 + 金额自相矛盾） | 生效 | 生效 | 生效 | ❌ P0 |
| 模板库 | 22/23 条，未入库，含个人邮箱，有重复 | 70+ | 100+ | 190+ | ❌ |
| 客户可配 Webhook / Zapier | **无** | 有 | 有 | 有 | ❌ |
| 定时转化拉取（非 postback） | 仅手动端点 | 有 | 有 | 有 | ⚠️ |
| 凭据加密存储 | ✅ AES-256-GCM + HKDF | — | — | — | ✅ |

### 2.6 落地页（D8）

| 指标 | 本平台 | 同类 | 判定 |
|---|---|---|---|
| Campaign 点击交付链（受控 CTA + cta2/cte2 能力） | ✅ 不可变版本 + 读时全量哈希复核 + CAS 发布守卫 | — | ✅ 领先 |
| **LP 直访 Access URL 的 CTA** | **不重写、`{offer}` 字面量返回**，无法产生转化 | 可产生可点击 offer 链接 | ❌ P0 |
| LP 宏数量 | **3 个**（`{offer_name}`/`{offer_value:key}`/`{offer}`） | ~60 个（含 `{random}`/`{sample}`/`{visitor_code}`/`{date:fmt,tz}`） | ❌ |
| LP A/B 与 Flow 规则 | **只作用于别名直访**，campaign 主线不读 `routing_rules` | 同一链路生效 | ❌ |
| 可视化 LP Builder / 模板 | **无**（原生 HTML textarea + ZIP 上传） | Voluum/RedTrack/Keitaro 均有 | ❌ |
| LP 存储 | 仅 KV，5/25 MiB 上限，无 R2、无版本回滚、无边缘缓存层 | R2/对象存储 | ⚠️ |
| 自定义域名 | 仅 Worker Custom Domains（Zone 须在运营方账号内），**无 Cloudflare for SaaS** | for SaaS / 自有 DNS | ⚠️ |
| 直访流量写 AE | 硬编码 `isUnique=1`/`isBot="0"`，**绕过隐私与 Bot 判定** | — | ❌ |

### 2.7 管理端与体验（D9）

| 指标 | 本平台 | Keitaro | 判定 |
|---|---|---|---|
| 一级导航/页面 | 14 个入口、32 页面、84 组件 | 13 个 | ✅ |
| 冲突：日志列可配置/拖拽/分页 | ✅ 统一 ColumnPicker 单一状态源 | ✅ | ✅ |
| Dashboard 可定制 / 深链状态 / 批量 / 通知中心 | ✅ | 部分 | ✅ |
| **UI 验收执行** | `e2e/` 111 spec / **719 test 在任何环境都不跑**；vitest 只收纯函数 | — | ❌ |
| CWV / Lighthouse | 唯一自动测量只测匿名 `/login` 且**非阻塞**；`--skip-lighthouse`；无 RUM；LCP/CLS/INP 从未采集 | — | ❌ |
| i18n | 框架到位，2 locale 各 660 键对齐；**400+ 处未抽取**，17 处 aria-label 硬编码中文；日期固定 en | 多语言 | ⚠️ |
| 首屏包体预算 | 120 kB → **三次放宽到 200 kB**，无回归门禁 | — | ⚠️ |
| 大表 | 全仓无虚拟化；报表 20k 行硬截断 + 客户端内存分页 | 服务端分页 | ⚠️ |
| 实时能力 | **无 SSE/WebSocket**，Dashboard 不自动刷新，无实时访客 | 实时访客视图 | ❌ |
| WCAG 2.2 AA | 有 axe 用例但**不执行**；`aria-sort` 缺失等 | — | ⚠️ |

### 2.8 运维、SLO、成本、合规（D5/D10/D11/D12）

| 指标 | 本平台 | 行业 | 判定 |
|---|---|---|---|
| 可对外承诺的 SLO | **无**（仅 rollup 新鲜度 3h 机器可判） | Voluum/RedTrack 有 SLA | ❌ |
| 合成拨测 | **无**；`/api/health` 在 D1 不可达时仍返回 200（假绿） | 多地区拨测 | ❌ |
| 告警默认可用性 | 规则表无 seed（默认 0 条）；飞书投递失败被吞且冷却已写 | 有投递状态与重试 | ❌ |
| 发布门禁 | **自动部署恒走 `--bypass`**（`deploy.yml:163`）；按任务名子串判阻塞 | — | ❌ P0 |
| 发布证据 | 写在本机 `<git-common-dir>/local-releases/`，GHA 部署后销毁，无 artifact | 归档可追溯 | ⚠️ |
| 保留策略 | `retention.ts` **零调用方**；高增长表只增不减 | 有 TTL | ❌ |
| 容量拐点 | ~214 万笔转化（开上下文）撞 D1 10 GB 硬顶 | — | ❌ |
| 灾备 | 仅 D1 Time Travel 30 天；AE 90 天后不可恢复；无 R2 备份 | 备份+异地 | ❌ |
| 单位经济性 | 无 1M/10M/100M 三档曲线；无预算护栏 | — | ⚠️ |
| 原始 PII | **全量明文 IP/指纹落 AE/DO/D1 三份，无匿名化** | 哈希/匿名化 | ❌ P0 |
| DSAR（访问/删除/可携带） | **无任何端点**；AE 无逐行删除；破坏性统计删除被禁用 | GDPR 必备 | ❌ P0 |
| 同意管理 | 仅 1 个全局布尔；不处理 GPC/DNT；Cookie 365 天无同意门 | CMP/TCF | ❌ |
| 多租户/团队/代理商 | **无**（`users` 表无 tenant 列，全部对象单一全局命名空间） | 行业必备 | ❌ |
| 对外 REST API + API Token | **死路**（`user_api_keys` 无迁移、端点恒 503、无鉴权消费者） | Voluum/RedTrack 一等公民 | ❌ |
| 权限模型 | 21 路径段/11 对象 vs 实际 30+ 段 → `member` 核心读端点**恒 403**；只读 `settings` 可拿到全局 `POSTBACK_KEY`（可写转化） | — | ❌ |
| 敏感操作审计 | 认证/用户/角色/归档/永久删除**全无留痕** | SOC 2 必备 | ❌ |

---

## 三、差异点汇总（按严重度）

### P0 · 必须立即修（7 项）

| # | 维度 | 差异点 | 为什么必须先修 | 实施步骤（原子） | 回滚 | 量 |
|---|---|---|---|---|---|---|
| **P0-1** | D2 | **缺 `status` 的回传被记为已确认销售**：`normalizePostbackStatus` 对缺 `status` 返回 `ok:true`（`src/lib/postback-status.ts:30`），`normalizeStatus(undefined)` 得 `approved`+`sale`（`src/lib/conversion.ts:27`），且被测试固定（`conversion-type-outbound.test.ts:151-156`）；Offer 配 fixed payout 时直接按结算价入账（`offer-config.ts:119-130`）。Keitaro 语义是"忽略并记日志"。 | 不合法输入被升级成收入事实，污染 Revenue/CR/ROI 与 Meta CAPI Purchase；D1 无撤销路径，只能人工删数并破坏 `\|A−F\|=0` 对账。 | 1. 缺 `status` → `{ok:false,error:"missing_status"}`；未训练且不命中任何 type values → `unsupported_status`。<br>2. 路由返回 202 + `admin_logs(category=postback,action=ignored)`，新增 `warn` 模式灰度。<br>3. 保留显式训练映射路径（`postback-status.ts:52-61` 不动）。<br>4. 回归：缺 status / 未知 status / 训练后映射 / fixed payout 四场景。<br>5. 修正 `docs/keitaro-semantic-diff` #17（现与代码方向相反）。 | 模式常量切换（`ignore` ⇄ `warn`），无数据迁移。 | S |
| **P0-2** | D3/D2 | **`rebill` 续费收入在所有报表恒为 0**：`TYPE_RULES` 无 rebill 规则（`conversion.ts:10-18`）→ 落 `conversion_type='custom'`；默认 conversion types 只有 6 项、**不含 `custom`/`rebill`**（`settings.ts:332-386`）；报表 CASE 用 `conversion_type IN (<启用类型>)`（`report.ts:213-219`）→ 该行既不进 conversions 也不进 revenue。 | 订阅/续费类 offer 的现金流在 Dashboard/Trends/报表全部消失，高 LTV 渠道被系统性误砍；且"写宽松、读严格"正违反 AGENTS.md 的回传契约原则。 | 1. 默认 types 加 `rebill`（`values:["rebill","recurring","renewal"]`，含 `includeInConversions/includeInRevenue`）；`custom` 保留但显式 `includeIn*:false`。<br>2. `TYPE_RULES` 加 rebill 规则（置于 sale 之前、rejected 之后，避免 `refund rebill` 误判）。<br>3. 报表三维 SQL（dimension/bucket/grouped）各加 `rebills` 与 `revenueRebill`；`report-catalog.ts` 注册指标。<br>4. 存量修复：先只读 `SELECT COUNT(*) WHERE conversion_type='custom' AND lower(status_raw) LIKE '%rebill%'` 留档，再走审批的数据迁移。<br>5. 验收：rebill postback → `sales=0` 且 `revenue>0` 且 `rebills=1`。 | 口径开关可即时把 `rebill.includeInRevenue` 置 false 回到旧行为；数据迁移不可逆，须先备份计数。 | M |
| **P0-3** | D7 | **流量源成本自动同步对报表零作用，且账本金额自相矛盾**：连接器用平台**外部 campaign id** 作 overlay 键（`sources/connector/routes.ts:126-131`），报表 overlay 只接受**内部维度值**（`report-object.ts:174-179`），唯一可映射的 `campaignMap` 全仓只在类型里声明、无消费（`sources/connector/types.ts:42-43`）；同时 `total_corrected` 写真实总花费、`aggregated_json` 是 `avgCPC×报表行数`，而 overlay 读后者（`cost-ledger.ts:188-204`）。UI 仍显示 `Last sync: ok`。 | "成本自动同步 → ROI 可下钻"是本次战略转向的核心卖点，现在**静默空转**；且已持久化一份自相矛盾的资金记录，任何"修好键"的改动都会立刻把错误成本灌进报表。 | 1. 新增"外部 campaign id → 内部 campaignId"持久映射（复用 `traffic_source_campaigns` 或新表），提供 UI 绑定 + 按 name 建议。<br>2. `persistSyncedCosts` 改为按内部 `campaignId` 聚合，`totalCorrected` 与 `aggregated` **由同一算法推导**，禁止事后覆写。<br>3. 未映射行进"未映射花费"报表并返回 `unmappedSpend`，不静默丢弃。<br>4. 补端到端测试：mock 报表 → 同步 → overlay 命中 → `cost == 平台 spend` 且二次同步不累加。<br>5. 历史账本一次性 reconcile 或作废（先备份）。 | 映射表为空时行为等价现状；revert 代码并保留表；历史作废前须备份。 | M |
| **P0-4** | D8 | **LP 编辑器给出的 "Access URL" 无法产生任何转化**：`deliverLandingByAlias()` 对 `local` 类型直接 `return new Response(effective.html)`，**从不调用 `rewriteLandingCta()`**（`landing-alias.ts:279-293`）；`/lp` 路由的 `resolveOffer` 被硬编码为 `null`（`app.ts:195`）；而发布契约**强制** local LP 必须含 `<a href="{offer}">`（`runtime-versions.ts:186-190`），所以 CTA 必然是字面占位符。前端却标为 "Access URL" 并一键复制（`LandingDomainUrlPreview.tsx:30-36`）。 | 运营拿这个地址投放 → 访客点击跳 `/当前路径/{offer}` → **零转化、零归因，成本照付**。这是最典型的"看起来上线了、实际在烧钱"，同时废掉"自定义域名/三级域名"卖点的商业价值。 | 1. 定语义（建议 A）：直访也走交付器，签发 `purpose:"landing-direct"` 的匿名能力（无 clickId，TTL 短），CTA 指向 `/cta/<token>`，并打 `noAttribution` 标记（不写 `CLICK_AE`/不计 unique）。备选 B：直访 302 到 `/c/<campaignId>`。<br>2. 抽单一渲染函数 `renderLandingResponse(html, ctaUrl, offer)`，`landing-alias.ts`/`site-routes.ts`/`landing-delivery-runtime.ts` 三处统一调用。<br>3. `app.ts:195` 与 `site-routes.ts` 接真实 `resolveOffer`（按 `landings.campaign_id → default_offer_id`）。<br>4. 前端文案按类型区分，禁止把无 CTA 地址标成 "Access URL"。<br>5. 验收：Playwright 打开 `/lp/<alias>`、`https://<domain>/<alias>`、`/lp/site/<id>` 三例，断言 `a[href]` 不含 `{offer}` 且点击落到 Offer。 | 方案 A 由 CTL 版本号 + env 开关控制，关闭后回落 302 到 `/c/<campaignId>`；方案 B 无状态。 | M |
| **P0-5** | D10 | **生产自动部署恒走 `--bypass`**：`.github/workflows/deploy.yml:163` 硬编码 `node ops/run.mjs deploy prod --yes --bypass`，第 7–8 行注释声称"使 strict 模式合法通过，而不是靠 --bypass 蒙过门禁"，与实现相反。reader-floor 权威链因此被永久打断。 | 门禁形同虚设：证据缺失、preflight 失败、reader-floor 不成立时仍照常上线，且 `release.json` 记为 bypass 后不得再作为后续 strict 的 reader floor。这是"质量体系"层面的根因，会让本报告其余所有验收结论失去强制力。 | 1. 自动部署改回 strict（`deploy prod --yes`），仅 `workflow_dispatch` + 显式输入允许 bypass。<br>2. bypass 必须在 `release.json` 记 `evidenceMode=bypass` **且**写 `admin_logs` 审计（谁、何时、原因）。<br>3. `deploy-gate` 增加"同一 SHA 连续两次 bypass"告警。<br>4. 补一个负向测试：preflight 缺失时 strict 必须非零退出。<br>5. 修正 `deploy.yml:7-8` 注释与 `docs` 相关描述。 | 恢复 `--bypass` 需人工改回（属预期收紧）；不影响已发布版本。 | S |
| **P0-6** | D12 | **原始 IP 与设备/网络指纹全量明文落库（AE / DO / D1 三份），全仓无匿名化或哈希能力**，且 AE 份物理不可逐行删除（AE 投影经 `serializeClickRequestContext`，`src/lib/ae.ts:8,155`）。 | GDPR/CCPA 下的"数据最小化"与"可删除"双重违规；AE 不可删意味着一旦客户要求删除，技术上无法履行；也直接影响企业安全问卷（SOC 2 / DPA）。 | 1. 在 `click-request-context.ts` 引入可配置 PII 策略：默认存 **IP 哈希（带盐、可轮换）+ IP 段/国家**，不存原始 IP；UA 存规范化后的族/版本而非全串。<br>2. 原始 IP 仅在明确开启的调试窗口存 DO，且 TTL ≤ 7 天（已有 `ClickContextShard` 7 天回收）。<br>3. 给 `conversion_click_context` 加 `ip_hash` 列并双写，逐步停写明文列（expand-only）。<br>4. 设置页暴露"数据最小化模式"开关，默认开。<br>5. 验收：新点击的 AE/D1 中无原始 IP；旧数据按保留策略清理。 | 策略开关可回退到明文（不建议）；哈希列双写期间可回滚读路径。 | M |
| **P0-7** | D12 | **数据主体权利无落地路径**：无 DSAR / 删除 / 可携带端点；破坏性统计删除被显式禁用（`maintenance.ts` 的 `D1_CLEARABLE=[]`）；AE 无逐行删除；LP 快照表连管理员都删不掉；`retention.ts` 零调用方。 | 客户提出"删除我的数据"时无法履行 → 合规事故；也无法承诺数据保留期限。 | 1. 新增 `POST /api/admin/privacy/erasure`（按 `clickId` / `visitorId` / IP 哈希 / 时间窗），流程：定位 → 软删/匿名化 D1 → 写 AE 删除标记（AE 不能删，改为"标记失效 + 报表排除"）→ 返回可审计回执。<br>2. 新增 `GET /api/admin/privacy/export`（按主体导出 JSON/CSV）。<br>3. 接通保留策略：`retention.ts` 接入 `src/cron.ts`，先 dry-run 一周再实跑；表清单与天数落设置项。<br>4. 解除 `D1_CLEARABLE` 空数组，改为按保留策略显式可删列表 + 审计。<br>5. 验收：构造一个 subject 的点击+转化 → 执行 erasure → 三处均不可再读，回执含各表影响行数。 | erasure 不可逆，必须先落回执与备份；保留策略可先 dry-run 关闭。 | L |

### P1 · 显著弱于同类或直接影响投放决策（摘要，详见分维度报告）

**性能与一致（D1/D4）**
- **P1-a** v2/independent 分支把 D1 **主库**读放进 302 路径（2–3 次 `first-primary`，deadline 1000ms；约 1/3 Flow 走此路径）→ 改副本读 + `captureGeneration` 版本化短 TTL 边缘缓存（`progression-capture.ts:39-43,258-274`）。回滚：env 切回 `first-primary`。
- **P1-b** `limit_clicks` 每击一次 AE Analytics SQL（`bypassCache:true`，deadline 1500ms）+ wnam 跨洋 DO RPC；失败即该 Flow 静默断流（`click.ts:1467-1483`、`flow-click-counts.ts:61,90`）→ 打开 5s 缓存 + deadline ≤60ms + 计数不可用按"沿用上次已知/放行"而非 fail-closed + 指标落 AE。回滚：还原 `bypassCache`。
- **P1-c** 容量缓存有效陈旧上限从"2s/封顶 60s"放大到 **3600s**，但失效论证仍按 2s 写，且 `bumpEntityEpoch` 静默 best-effort（`live-config-cache.ts:1180-1183,761-776`）→ 修口径 + 失效失败走全局 bump + 容量快照补 `status` 字段。最坏现状：停用/已触顶 Offer 继续放行 1 小时（100 击/秒 = 36 万次超发）。
- **P1-d** 过滤器/风控数据不可用时**静默 fail-closed 且零可观测性**（唯一副作用一条 `console.warn`，`click-legacy-snapshots.ts:86-92`）；Bot Management / IP 信誉等套餐依赖字段无能力探测 → 加能力矩阵（部署期探测写入 `app_settings`）+ `unavailable` 计数落 AE + 保存期对不可执行行拒绝。

**报表正确性（D3）**
- **P1-e** Trends 对 `country/device/os/browser/subId1-5` 谎报"转化可用"、收入恒 0（`TREND_CONV_DIM_COL` 只有 5 个 key vs `CONVERSION_DIM_COL` 15 个，`report-object.ts:480-486,877-880`）→ 收敛为单一导出源 + 构建期断言 + UI 兜底渲染 `—`。**这是"看着像真数据的零值"，比报错危险十倍。**
- **P1-f** 时间桶按 UTC 切、日界按 `reportTimezone`，两套日历并存 → 默认 UTC+8 下每个"日"行实际覆盖本地 08:00→次日 08:00（`report.ts:156-161`、`report-metrics.ts:116-122`）→ 参数化 `shiftedBucketExpr(bucket, tz)`，收三处镜像为一份，bump 缓存键版本。
- **P1-g** D1 永久历史 `click_stats_hourly` + `/api/report/range` 已实现但**前端零接线**，"All time" 实际 90 天（`web/src/**` 对 `/api/report/range` 零命中）→ 前端 `fetchRangeReport` + 跨 AE 保留期分支 + 明确两段来源标注。**投入产出比全仓最高一档。**

**归因语义（D2）**
- **P1-h** `tid` 必填 + 全库唯一（`migrations/0002:21`），缺 tid 400、跨 Network 同号 409 → 缺省派生稳定键 + 作用域化唯一键（`UNIQUE(scope, conversion_id)`，expand-only 双写）。
- **P1-i** 多币种原币相加（`report-metrics.ts:440-446` 自认），成本无币种 → 新增 `fx_rates` 表 + 写入时物化换算金额（双写），报表默认按换算值聚合、保留分币种核对口径。
- **P1-j** `{revenue:currency,percent}` 把百分比当小数位（`postback-outbound.ts:183-199`）→ 按 Keitaro 语义改为 `revenue × percent/100` + 联动汇率；旧语法给显式兼容开关。
- **P1-k** CAPI 事件体 `user_data:{}` / `user:{}` 空，无 `client_user_agent`/`event_source_url`/`fbc`/`ttclid`（`capi.ts:220-262`）→ 从 `conversion_click_context` 取身份字段，上下文未就绪则挂起不硬发。
- **P1-l** CAPI 仅手工触发 + 游标 `created_at >` 无 tiebreak 永久漏发（`capi.ts:414-424`）→ 复合游标 `(created_at, conversion_id)` + 入队式投递（复用 outbox 语义）。

**优化闭环（D4）**
- **P1-m** 智能优化只到提案：`executed` 状态全仓无写入方、无执行器、无 cron（`optimizer-engine.ts:45`、`routes/proposals.ts:44`）→ 新增 `optimization_rules` 表 + cron 执行器（复用 `flow_runtime_mutations` 的租约/幂等/乐观锁）+ 默认 `dry_run` + 可回滚上一 revision。

**集成广度（D7）**
- **P1-n** 3 源 + 2 通用网络适配器；Taboola/Outbrain/MGID/ZeroPark/Google Ads/Meta 成本零原生支持 → 按 ROI 排序补齐：① Google Ads 成本拉取 ② Meta/TikTok 成本 ③ Taboola/Outbrain/MGID 适配器（Report API 结构相似可共用归一器）④ 模板库去敏入库 seed 迁移 ⑤ 客户可配出站 Webhook。
- **P1-o** 定时 offer 同步**无条件覆盖本地状态**，手动暂停的 offer 会被联盟 `active` 复活（`offer-sync.ts:73-82`）→ 加 `offers.status_source`，同步 UPDATE 加 `AND status_source='synced'`，跳过数写进回执。**一条被复活的亏损 offer 一晚能吃掉月利润。**
- **P1-p** 批量同步无游标 + 20s 全局超时形成活锁（`connector-scheduler.ts:62-68,136-147`）→ 分页游标 + D1 `batch()` 合并写 + 超时也落 `last_status` 防霸占。
- **P1-q** 无 payout 列的联盟 CSV 让新建 offer 全部撞 `NOT NULL`（`offer-sync.ts:71,84-89` vs `migrations/0020:28`）→ 归一化层统一剥 `[$,\s]` + 仅在有值时写该列。

**落地页（D8）**
- **P1-r** LP 可用宏只有 3 个，点击上下文 16 个字段一个都没暴露（`landing-cta.ts:3`）→ 补齐 `{random}`/`{sample}`/`{visitor_code}`/`{date:fmt,tz}`/`{click_id}`/`{sub_id_N}` 等高频宏。
- **P1-s** LP A/B 与 Flow 规则只作用于别名直访，campaign 主线不读 `routing_rules`，但编辑器与 Simulator 都按别名语义展示（`landing-alias.ts` 是唯一消费点；delivery v2 payload 无 variants 字段）→ 把 variants 编入不可变 delivery payload、按 `seed(clickId)` 确定性选择。
- **P1-t** 直访流量写 AE 硬编码 `isUnique=1`/`isBot="0"`，绕过隐私开关与 `collect_clicks`（`landing-alias.ts:197-233`）→ 走与主链同一门控与 Bot 判定。
- **P1-u** 无可视化 LP Builder / 模板库（仅 textarea + ZIP 上传）→ 属产品级投入，建议单独立项评估。

**验收与可观测（D9/D10）**
- **P1-v** `e2e/` 111 spec / **719 断言在任何环境都不执行**：`ci.yml` 无 e2e job，本地按 AGENTS.md 也不跑，vitest 只收纯函数 → 在 `ci.yml` 加阻塞 e2e job（hermetic workerd+fixture），或至少加非阻塞 + 每日定时。**这是"Lighthouse/WCAG/CWV 三个对外承诺没有任何拦截器"的根因。**
- **P1-w** CWV 证据链不成立：唯一自动 Lighthouse 只测匿名 `/login` 且非阻塞，`--skip-lighthouse`；`web-vitals` 挂了依赖但全仓 0 引用；无 RUM → 加已登录固定任务页的四类 Lighthouse 阻塞门禁 + 真实 RUM（P75 LCP/INP/CLS）。
- **P1-x** 无 SLO 与错误预算；`/api/health` 在 D1 不可达时仍 200（假绿）；无合成拨测 → 定义四项核心指标 SLO + 多地区拨测 + health 深检。
- **P1-y** 告警体系默认不可用：规则表无 seed（默认 0 条）、飞书投递失败被吞且冷却已写、`capHit` 恒 `null`、每小时才评估一次 → seed 默认规则 + `send` 返回投递结果且只在成功时写冷却 + 失败落审计 + 改 5 分钟到期扫描。
- **P1-z** 86 个 ops 自测中 59 个不在任何 CI runner（含 expand-only 守卫、preflight 证据、reader-floor 恢复与回滚演练判据）→ 归入 `test:ops` 并在 `ci.yml` 执行。

**存储与容量（D5）**
- **P1-aa** `retention.ts` 是零调用方死代码，高增长表只增不减；**~214 万笔转化（开上下文）/ 393 万笔（未开）撞 D1 10 GB 硬顶**（官方明示不可提高），撞顶后 D1 直接拒写 → 接通保留策略（见 P0-7）。
- **P1-ab** `rollupHour` 整小时 DELETE + 全量 INSERT、cron 回看 3 小时 ⇒ **6 行写/点击**（DELETE 计作 rows written），Free 档 1.67 万点击/日、Paid 档 27.8 万点击/日持续即超额 → 改为增量 upsert（仅写变化行）+ 回看窗口按需缩到 1 小时。
- **P1-ac** 灾备单点：仅 D1 Time Travel 30 天；`d1-export.mjs` 无调度、输出到系统临时目录；AE 90 天后不可恢复；无 R2 binding → 加 R2 归档 + 调度化导出 + 恢复演练。
- **P1-ad** `|A−F|=0` 在 90 天后不可验：I1 是"同一张表比同一张表"、I3 只覆盖 1 天且超期 `skipped`；且代码断言 AE 无 `_sample_interval` 列（与官方文档不符）→ 修正采样口径 + 加跨表独立信源 + 超期不记 pass。

**权限与密钥（D6）**
- **P1-ae** 权限映射表 21 段/11 对象 vs 实际 30+ 段 → `member` 在 `/api/stats/summary`、`bootstrap`、`custom-metrics`、`notifications` 等核心读端点**恒 403**（`auth.ts:43-72`）→ 映射表与路由面同源生成 + 覆盖测试。
- **P1-af** 只读 `settings` 权限可取得全局 `POSTBACK_KEY`（`settings.ts:57-58`），只读账号因此可写转化与金额 → 该 key 从 GET 响应移除，改为独立"回传配置"权限。
- **P1-ag** 敏感操作审计缺失：认证、用户/角色/权限变更、归档、永久删除全无留痕（非测试 `INSERT INTO admin_logs` 仅 4 处）→ 统一审计中间件覆盖所有写端点。
- **P1-ah** 凭据保险库用 `ADMIN_JWT_SECRET` 兜底派生加密钥且密文无 key id → 轮换 JWT 密钥会**静默摧毁全部第三方集成凭据** → 强制独立 `CREDENTIALS_ENC_KEY` + 密文带 key id + 轮换流程。
- **P1-ai** 无多租户/团队/代理商模型（`users` 表无 tenant 列，全部对象单一全局命名空间）→ 见第四节第四波（SaaS 化）。
- **P1-aj** 对外 REST API 是死路：`user_api_keys` 无迁移、端点恒 503、无任何鉴权消费者 → 见第四节第四波。

**合规（D12）**
- **P1-ak** 无同意管理：隐私只有一个全局布尔，无每访客同意/拒绝记录，不处理 GPC/DNT，跟踪 Cookie 默认 365 天无同意门 → 引入 CMP 集成 + 同意记录表 + 门控。
- **P1-al** 权限只到"对象类型"级：无字段级脱敏、无按 Campaign/客户隔离、无 PII 读取与导出审计 → 同一账号内多客户数据互见。

### P2/P3 · 归并清单

D1：landing epoch 选择器无边缘缓存且丢 `defer`（S）· Cron 预热 `ORDER BY id LIMIT 50` 恒取前 50（S）· `singleflight` 的 `.finally()` 派生 Promise 无捕获（S）· `curl` 重定向无 body 上限/无超时（S）
D3：报表过滤仅 4 算子/10 字段（M）· 无定时报表与邮件投递、报表导出仅浏览器端 5000 行（L）· Voids/Refunds 无独立指标、名单拦截点击全报表不可见（M~L）· 旧存量 `conversion_type='approved'` 不在任何口径内（S）· `/api/report/over` 无 `until` 时静默丢 `time_basis`（S）
D4：正则过滤显式拒绝（Keitaro 有）（M）· MAB 写 Flow 级 `flow_offer_pool.weight` 会跨 Campaign 污染且无审计（M）· `alarm_rules` 无作用域（M）· CF Bot 默认 shadow 不拦截（M）
D5：expand-only 守卫只拦 4 类 DDL、只查 pending（M）· `exported_reports` 把 ≤1.9 MB CSV 存 D1（M）· 两张物化表生产无写入者（S）· D1 读放大 2634 行/点击无门禁（M）
D6：无账号级锁定、未知用户名跳过 PBKDF2 造成可枚举时序差（S）· 生产保留 `workers.dev` 入口 + Host 策略只对已登记域生效（S）· JWT 存 localStorage 无服务端登出/会话列表（M）· 无 MFA（M）
D7：模板库非产品资产且含个人邮箱（M）· offer 幂等键只有 name、`networkOfferId` 未持久化、plan/apply 大小写口径不一致（M）· 成本账本无界增长（M）· 告警投递失败不可观测（S）· 连接器 URL 可含明文 token 且未复用 `outbound-url.ts` 的 SSRF 守卫（M）· `cpv` 与 0054 CHECK 冲突致回写 500 半写（S）
D8：LP 只在 KV 无 R2、无版本回滚、无边缘缓存层（M）· 无 Cloudflare for SaaS custom hostname（M）· 四个"有开关无实现"字段（`crawlers` 无消费者/`ignorePrefetch`/`landingPath`/`phpLandings`）（S）
D9：包体预算 120→200 kB 失守（S）· 无虚拟化 + 20k 截断（M）· 无实时能力（M）· "Delete statistics" 伪入口（S）· 3.7k/2.8k 行单体组件 + 原生 `window.confirm`（L）· `aria-sort` 等 a11y 打磨（S）
D10：发布证据不落盘（M）· 事实存在第二发布主机但无跨机租约（M）· 回滚只回 Worker 版本不回 D1 schema（M）· superseded 自愈路径 `exit 0` 跳过后续步骤（S）
D11：降本优先级按"行数"而非"钱"排序、KV 写占 46.6% 无人认领（M）· 单位经济性口径不成立（M）· 无预算/花费护栏（M）· 成本基线已过时（M）· 命中率归因只覆盖 1/5 缓存层（M）· cron 固定开销（S）· 无 1M/10M/100M 成本曲线与竞品对照（S）
D12：LP 发布快照表物理不可删、单行 ≤1 MiB、永久累积（M）· IP 情报库 19 个源无许可全文与集中 NOTICE（M）· 数据驻留/DPA/子处理者清单/隐私政策缺失（M）· 导出物与审计日志无归属无保留期（M）

---

## 四、优化改善的实施路线图

排序原则：**先让数字可信（资金/合规）→ 再让性能与质量可证 → 再补广度 → 最后做 SaaS 化**。
每一波都必须能独立回滚，且必须满足仓库既有交付契约（模块 PR + 独立审查 + `node ops/run.mjs deploy prod --yes`；**不允许再用裸 `--bypass`**）。

### 第一波 · 止血：资金口径与合规（2 周）

**目标**：报表上的收入、成本、ROI 在单币种窗口内可信；不因缺字段伪造事实；可履行删除义务。

| 项 | 内容 | 验收判据 |
|---|---|---|
| 1 | P0-1 缺 `status` 拒绝入账（先 `warn` 灰度 1 周） | 缺 status 回传 → 202 + 审计；`conversions` 不新增行 |
| 2 | P0-2 `rebill` 独立类型 + 指标 + 存量修复 | rebill postback → `sales=0`、`revenue>0`、`rebills=1` |
| 3 | P0-3 成本同步键对齐 + 账本口径统一 | 同步后 `cost == 平台 spend`；二次同步不累加 |
| 4 | P1-e Trends 维度白名单收敛 | 同窗口 Trends 收入合计 == `/api/report/group` |
| 5 | P1-i 多币种换汇（先做汇率表 + 双写） | EUR+USD 窗口 ROI 与人工换算一致；无汇率显式标记 |
| 6 | P0-6 原始 IP 哈希化 + P0-7 erasure/export 端点 | 新点击无明文 IP；erasure 回执含各表影响行数 |
| 7 | P1-o offer 同步不复活本地暂停 | 本地 paused + 联盟 active → 不复活，回执含 `statusSkippedLocal` |

**门禁**：本波每项必须有往返测试（写入端接受 → 读取端能解析），因为 P0-1/P0-2 正是"写宽松、读严格"的历史事故模式。

### 第二波 · 可证：性能、验收与可观测（3 周）

**目标**：200ms 有真实证据；UI 与 CWV 有拦截器；故障可见。

| 项 | 内容 | 验收判据 |
|---|---|---|
| 1 | P0-5 部署改回 strict，bypass 需显式授权并审计 | strict 在 preflight 缺失时非零退出 |
| 2 | P1-v `ci.yml` 增加 e2e job（先非阻塞 → 稳定后阻塞） | 719 断言有执行记录；PR 状态可见 |
| 3 | P1-b / P1-a 点击路径去同步分析与主库读 | v2 路径 `first-primary` 调用数 = 0；限流 Campaign workerMs P95 不高于主链 |
| 4 | P1-c 容量失效口径修正 + 失效失败全局 bump | 停用 Offer 的放行上界 ≤ 设计值；口径文档与配置一致 |
| 5 | 冷击优化（landing epoch 边缘缓存 + 预热游标轮转） | 冷击 P95 明显下降；active > 50 时全部被预热 |
| 6 | P1-w 已登录固定任务页 Lighthouse 阻塞门禁 + RUM | 四类原始分 > 90；RUM 采到 P75 LCP/INP/CLS |
| 7 | P1-x / P1-y SLO 定义 + 多地区拨测 + 告警 seed 与投递状态 | 定义四项 SLO；拨测能发现"health 假绿"；告警投递失败可查 |

**说明**：本波不承诺"200ms 已达标"——必须按 `docs/acceptance-contract.md`「首跳性能」在 ≥2 受控地域各 ≥200 样本、分冷热报告后才有资格声明。

### 第三波 · 补广：集成、报表能力与优化闭环（4 周）

**目标**：迁移不掉单；报表能支撑日常分析动作；优化能自动止损。

| 项 | 内容 | 验收判据 |
|---|---|---|
| 1 | P1-n 适配器补齐（Google Ads → Meta/TikTok 成本 → Taboola/Outbrain/MGID） | 每家拉取花费与后台误差 < 2%，可下钻到 zone |
| 2 | P1-n 模板库去敏入库 seed 迁移 | 新部署开箱有 ≥60 条模板；CI 守卫禁模板名含 email |
| 3 | P1-g `/api/report/range` 前端接线（真"All time"） | 去年同月窗口返回 `source="d1"`、`coverage.complete=true` |
| 4 | P1-f 时间桶按报表时区参数化 | `dim=day` 桶键 == 各本地 00:00 的 UTC 瞬时；切时区后桶与标签随之变化 |
| 5 | P1-h `tid` 可选化 + 作用域化去重 | 无 tid 回传 200；跨 Network 同号不 409 |
| 6 | P1-k / P1-l CAPI 身份字段 + 复合游标 + 自动投递 | Meta Test Events 匹配成功；迟到转化不漏发 |
| 7 | P1-m 优化规则表 + cron 执行器（默认 dry_run） | 达到阈值自动出提案并可一键 apply/revert，全程审计 |
| 8 | P1-r/P1-s/P1-t LP 宏补齐 + variants 进交付 + 直访走门控 | `/lp/<alias>` 的 `a[href]` 不含 `{offer}` 且可归因 |

### 第四波 · 可售：SaaS 化（4 周+，需产品决策）

**目标**：能把平台交付给代理商/多客户团队，并对外提供 API。

| 项 | 内容 | 前置决策 |
|---|---|---|
| 1 | P1-ai 多租户/团队/代理商模型（`tenant_id` 贯穿所有对象 + 查询强制隔离） | 定"一个部署服务多客户"还是"一客户一部署" |
| 2 | P1-aj 对外 REST API + API Token（scope、配额、审计） | 定 API 版本与计费口径 |
| 3 | 定时报表 + 邮件/Webhook 投递（复用 cron + outbox） | 定邮件通道（Cloudflare Email Service 或第三方） |
| 4 | P1-u 可视化 LP Builder / 模板库 | 自研 vs 集成（成本差一个数量级） |
| 5 | P1-ae/af/ag/ah 权限映射同源 + 回传 key 移出 GET + 审计中间件 + 独立加密 key | 无 |
| 6 | P1-ak 同意管理与字段级脱敏（多客户隔离前提） | 定目标市场（EU/US） |

---

## 五、已核实达标项（不必再投入）

以下为**实读代码确认**已达或超同类水准，避免重复工程：

**点击热路径**
1. 302 构造最小化：`new Response(null, {status, headers:{Location, "Cache-Control":"no-store"}})`，无 body、无文本重写（`click-response.ts:87-91`），响应体直通不缓冲（`click.ts:2663,2678`）。
2. `passThroughOnException` 未使用、`ctx` 未提前解构（全仓仅测试桩出现）。
3. 非必要写全部异步化：click-context DO、归因 DO、`GLOBAL_UNIQUE`、`markFlowSeen`、缓存回填全部 `defer`/`waitUntil`（约 50 处 `waitUntil`）。
4. 稳态热点击零 D1 读：L1 快照 → memo → Cache API → KV → D1 分级；线上 `cfg-src`/`cap-src` 100% memo/cache。
5. 容量计数并发正确：`UniqueShard.reserveFlowClick` 用 `withKeyQueue` + `storage.transaction`，N 并发对 cap K 恰好 K；退还对称覆盖转走/失败分支。
6. 版本化键 + 定向 epoch 失效，不依赖 purge；管理端传播实测 353–464ms。
7. SSRF 守卫存在：`ipaddr.js` 拒绝回环/私网/链路本地/ULA/CGNAT，`remote` 下一跳同样过守卫。

**转化与归因**
8. 转化 + 归因 + outbox **同批 D1 原子提交**，写失败整批回滚。
9. 全等重放 `changes=0` 且不重发 S2S，已被测试固定。
10. outbox 租约 / 指数退避 / `MAX_ATTEMPTS=8` / `Idempotency-Key=conversion_id:target_index` / **目标内顺序守卫**。
11. 负值 revenue/payout（rejected 扣回）端到端可用并有测试。
12. 状态机有向流转 + 不可变审计历史表。
13. 每 Network 回传密钥只存 SHA-256 摘要 + 常量时间比较 + 按 key/IP 限流。
14. S2S 出站安全：URL 模板与最终 fetch 双重校验、不跟随 3xx、只重试 408/425/429/5xx、日志只落 origin、不落响应体。
15. 归因防冒用：签名归因不可被回传体覆盖、`conversion_attribution` 以 `click_id` 为主键 + 同批冲突检测、Network 密钥只能回传本 Network 的 offer。
16. 归因缺失错误语义分级：pending 有界重读 / unavailable→503 / 过期走 D1 派生兜底 / 窗口外 422。

**报表**
17. 派生指标口径正确且集中在单一函数：`profit=revenue−cost`、`cr=conversions/clicks`、`epc=revenue/clicks`、`roi=profit/cost`。
18. Σ 尾行比率按 Σ分子/Σ分母 重算，空结果返回 `null` 而非 0。
19. 多币种混算与 AE 采样、AE 保留期截断**均已显式披露**（这本身是对的；问题只是"披露"不能替代"换算"）。
20. >20,000 分组显式报错而非静默截断；仅转化存在的分组行不被丢弃。
21. 点击明细服务端游标流式导出 10 万行（`clicks-export.ts`），复合游标无 offset 漂移。
22. CSV 公式注入防护 + BOM/CRLF 统一（`shared/export-format.ts`）。

**Flow**
23. 三值过滤求值严格（`IS_NOT` 与 OR 下不把 `unavailable` 反转）；~70 算子单一事实源。
24. Default/Forced/Regular 顺序与 Keitaro 一致；"无 Default 且无匹配"负向分支有测试固定。
25. 共享 Flow 的每 Campaign 路由覆盖读取正确（显式列名规避 SQLite 重名取首列）。
26. **唯一性默认窗口 24h 已对齐 Keitaro `cookies_ttl`**（旧差异表 #5 已失效）。
27. Offer 容量读路径是 O(1) 物化计数器 + `EXPLAIN QUERY PLAN` 守卫 + 对账兜底。
28. 粘性用第一方 `__Host-` 签名 Cookie + HMAC 双密钥轮换。
29. Flow 发布版本化 + 60s 租约 + generation 递增防迟到 ACK + 幂等收据。

**LP**
30. 不可变交付版本 + 读时**全量哈希复核**；发布期 CAS 原子守卫（并发写 409）。
31. CTA 令牌密码学分层：cta1/cta2 分离签名域、cte2 用 HKDF 派生 AES-256-GCM 且 AAD 绑定 audience、双密钥轮换、TTL≤24h、跨格式永不回退。
32. HTMLRewriter 上下文分级正确（script/style/textarea/title/xmp/iframe 等全阻断；跨文本节点宏切分；只转义插入值）。
33. Preload SSRF 边界（跟随重定向后再次校验 + 5s 超时 + header/实体双 1 MiB 上限）。
34. ZIP 解包真实解压预算（不信任 `uncompressedSize`，流式累计真实字节中止）。
35. 多 LP 轮换按 `seed(clickId)` 确定性加权，`fromLanding` 判定保证直跳 Offer 不计 LP 点击。

**安全**
36. ct3 128-bit 截断 HMAC + 恒定时间比较 + 双密钥验签 + 过期与未来时间双向上界 + 失败统一 null 防 oracle。
37. JWT 校验健壮（显式拒 `alg=none`、b64url 字符集白名单、`exp/iat` 有限数校验）。
38. 会话吊销 **fail-closed**：带 `token_version` 的 token 每请求点查 D1 当前版本，DB 不可达返回 503 而非放行。
39. PBKDF2-SHA256 + 每口令 16 字节随机盐 + 迭代数上下界防降级。
40. 管理端 CSP 用**内联脚本内容哈希**而非 `unsafe-inline`，`frame-ancestors 'none'`，且只对 SPA 外壳生效不污染落地页。
41. 飞书回调密钥分离执行正确（挂在 `/api/admin/*` 之外、独立 HMAC + 时间戳），可作为凭据密钥治理的范式。

**数据**
42. 99-bind 参数上限守卫与 `IN` 自动分块（对齐官方 100 参数上限）。
43. 迁移链可从零完整重建（本机顺序执行 80 条迁移全部成功、63 张表）。
44. `expand-only` 守卫**真实存在**并被发布链路调用（F5 说的是覆盖不足而非不存在）。
45. `ClickContextShard` 有 7 天过期自动回收且开关关闭时不续期 alarm。
46. `settings_audit` 是唯一有真实保留执行的表（写时按配置天数内联 DELETE）。

**运维与经济**
47. 连接器 Cron 零闲时：先 `SELECT 1` 探活，未启用时 0 KV / 0 外发。
48. 凭据加密真实实现：HKDF-SHA256 → AES-256-GCM、96-bit 随机 IV、`v1:` 密文、GET 只回掩码 hint。
49. `postback_outbox` 幂等键与状态机 CHECK 在 schema 层硬化；僵死租约由 reconciliation 机检。
50. 前端功能面（14 入口 / 32 页面 / 84 组件、日志列可配置、Dashboard 定制、深链状态、批量、通知中心、主题首帧防闪、真实 CSS 对比度单测）已达到甚至局部超过 Keitaro 基线。

---

## 六、文档与历史结论纠错（旧对标文档已过时）

**这些旧结论会误导下一轮优化，必须同步修正**（`docs/keitaro-semantic-diff-2026-11-15.md` 等）：

| 旧结论 | 现状（代码锚点） |
|---|---|
| #5 唯一性默认 30min，远短于 Keitaro 24h | **已修**：`uniqueness.ts:10` `DEFAULT_UNIQUE_KEY_TTL_MS = 24h` |
| #17 「必填校验一致、未知 status → 400」 | **方向相反**：缺 status 记 `approved`+`sale`（这是 P0-1 的成因），未知 status 记 `approved`+`custom` |
| #19 「payload 全同不重发 S2S」标 `[unverified]` | **已被测试固定**：`postback-outbox.test.ts:278-307` 等三处 |
| #21 枚举只有 7 项 | 已含 `rebill`（但只有枚举、没有类型与指标 → P0-2） |
| #22 负值 payout 被 400 拒 | **已放开**并有测试：`shared/conversion-input.ts:10-20` |
| #26 缺 status 映射/币种百分比/时间宏 | `{status:mapping}`/`{conversion_time}`/`{unix_timestamp}`/`{revenue:70%}` **已实现**；但 `{revenue:currency,percent}` 语义仍错（P1-j） |
| #28 仅实现 4/8 成本模型 | 现为 5 个（含 `cpv`），仍缺 CPUC/CPS/CPUV/RevShare |
| #29 报表时区固定 UTC+8，用户无法切换 | **已支持账户级 IANA**；仍缺 per-request（P1 级）与桶口径统一（P1-f） |
| `m6.2-reports.md` 称"报表时区固定 UTC+8""维度白名单 10 个""保存报表禁用" | 三处**均已过时** |
| `click-hot-path-latency-2026-11-16.md` 称"点击路径至少 1 次 D1 写" | **主路径已无任何 D1 写**，只有 AE |
| `click-302-p95-2026-11-26.md` 称"无 singleflight""`CLICK_CAP_CACHE_TTL_MS=2000`/封顶 60s" | singleflight 已实现；该开关已不存在，改为共用 `CLICK_CONFIG_CACHE_TTL=3600`、上限 86400（→ P1-c 的口径矛盾） |
| `fb-tiktok-capi-integration-plan` 称 Integrations 6 卡全静态、成本与转化同步未实现 | **已过时**：三张卡已是真实 CAPI 配置（保存/测试/同步） |
| `api-plan.md` 称"未实现 role/requireRole、当前单管理员" | **已过时**：roles + 对象 ACL 已实现（但映射不全 → P1-ae） |
| `api-plan.md` 称"Admin API 已采纳、Api-Key 头、`/api/batch/*`" | **与代码不符**：全仓零命中（对外 API 是死路 → P1-aj） |
| `docs/` 多处称 e2e 由 `ci.yml` 承担 | **`ci.yml` 无 e2e job**（P1-v） |
| `deploy.yml:7-8` 注释称"strict 合法通过，不靠 bypass" | 实现是恒走 `--bypass`（P0-5） |

---

## 七、未验证项与取证路径（本轮无法下结论的）

> 纪律：以下**不得**当作已达标或已知缺陷写入对外承诺。

1. **真实边缘客户端 302 P95**：需 ≥2 受控地域各 ≥200 样本（`ops/scripts/dev/latency-probe.mjs` 严格模式），同时读 AE `d7` 分 hot/cold/按 colo。本机在中国大陆直连，数据不可用。
2. **Voluum / RedTrack / PeerClick / Post Affiliate Pro 的逐项行为**：本轮 `web_search` 返回 HTTP 402（余额不足）、`web_fetch` 网络不通，差异表对应单元格标 `[待核]`。补齐方式：官方文档 + demo 账号逐项核对，标注抓取日期。
3. **Keitaro OpenAPI 是否含 `rebills` metric**：需下载 `admin-api.docs.keitaro.io/openapi.json` 检索。
4. **Keitaro 对"缺 payout 的重复回传"是否清零金额**：需 demo 实测以给 D2-F9 定级。
5. **生产 `POSTBACK_GLOBAL_KEY_MODE` 是否已被 secret 覆盖为 `deny`**（仓库缺省 = `allow`）：只读查线上 secret + 401 探针。
6. **生产是否注入 `CREDENTIALS_ENC_KEY`**：若不存在，则"凭据保险库默认复用 `ADMIN_JWT_SECRET`"在生产实际生效（P1-ah）。
7. **`cf.botManagement` 在目标账户套餐下是否可用**：决定一批过滤器是否全不可用；需 `wrangler tail` 或一次性探针日志。
8. **AE Analytics SQL 是否真按 `_sample_interval` 加权**：代码断言"无该列"与官方文档冲突（P1-ad）；需实测。
9. **`read_replication` 真实状态**（副本是否活跃）：`auto` 已开但副本不活跃会回落主库。
10. **D1 真实行数与容量**：`SELECT conversion_type, COUNT(*) ...`、`COUNT(conversion_click_context)/COUNT(conversions)`、`click_stats_hourly` 行数——决定 P0-2 存量修复量与 P1-aa 拐点距离。
11. **`zone_conv_hourly` / `progression_rollup_*` 在生产是否真为空**：静态证据是无写入调用方，需运行 `COUNT(*)`。
12. **Time Travel 是否真能恢复**：需在独立库做 restore 演练（本轮只读，未执行）。
13. **生产 `/lp/site/*` 是否被 CDN 缓存**、**是否真有直访投放**（F1/F4 暴露面）：需 `curl -sI` 两连 + D1 查 `landings.alias` 非空行 + AE 查 path 占比。
14. **ActiveRevenue / PropellerAds / Trillion 官方端点形态**：三个适配器均无仓库内官方文档引用，需官方文档 + 测试账号只读复核。
15. **MaxConv 派生模板的数据许可**：需法务确认后仅保留"公开 token 参数结构"。

---

## 八、附：本轮评审的方法与可信度说明

- 12 个只读代理按 `BRIEF.md` 分域审计，每域独立读 12+ 文件、核对 ≥6 处行号锚点，并把完整报告落盘为 D1–D12。
- 随后安排 3 个独立复核代理做对抗式证伪（要求打开引用行号、grep 反证、警惕"把 docs 当事实/把测试文件名当实现/把开关当实现/把已修好的旧结论当现状"）。**复核代理的逐条裁决文本在结果传输中被截断，未完整留存**；因此本报告的 P0 结论由主评审人**逐条亲自回代码复核**（P0-1 至 P0-7 全部实测锚点），其余 P1/P2 保留分维度报告中的原始锚点供复核。
- 所有涉及 Cloudflare 平台限制的陈述（D1 10 GB、Time Travel 30 天、AE 采样语义、AE 90 天保留）已在 D5/D11 中引用官方文档抓取日期 2026-12-10。
- **本报告不是达标声明**。凡标注"已达成"的项仅限于代码层面可核实的实现；性能、CWV、WCAG、SLO 的实际达标仍需按第七节取证。
