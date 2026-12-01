# API 接口规划（keitaro-benchmark-cf）

> 用途：补足 90-PLAN / m2/m3-plan 里缺失的 **接口层设计**——盘点已上线公网端点、规划管理侧（admin/CRUD）预留端点、统一错误/鉴权/限流语义，并对标 Keitaro 的 Click API / Admin API / postback 语义，产出「采纳 / 豁免」清单。
> Sub ID 现行契约（2026-11-11）：10 个独立值、至少 5 个独立筛选；当前仅单值实现，见 [db-plan §2.2](db-plan.md#22-sub-id-业务契约2026-11-11-修订待实现) 与 [Issue #276](https://github.com/isuyee88/keitaro-benchmark-cf/issues/276)。

> 状态：**规划文档**。本轮只做规划，不建/不改任何云资源（不 deploy、不建 KV/D1/AE、不写 D1）。落地以各 M 里程碑为准。
> **#272 S2S 日志读取契约**：新增任务队列和尝试历史两个管理员读取接口；参数、UTC 时间口径、分页/汇总及脱敏规则见 [S2S 日志契约](parity/s2s-log-contract.md)。
> **2026-11-13，#301 实现契约**：Network 回调参考不再作为出站兜底；Offer 参数进入实际跳转 URL。方向、签名宏、合并优先级与有界快照传播见 [Network / Offer 契约](parity/network-offer-contract.md)，环境验收状态另见图库实施记录。
> **2026-11-13，#290 前置修复**：GET、表单及 JSON 的金额字段读取已统一；现行 Postback 契约见 §1.1。本次只修输入丢失，不实现 Offer CPA/CPC、固定金额、追加转化或汇率政策。下文 M2/M4 的占位响应、`DO NOTHING` 与拟议 `payout→revenue` 映射属于历史规划，不可作为当前接口用法。
> **2026-11-13，#295 / #300 本地实现**：Source 新增 `s2s_statuses`，普通回传与批量导入在入队前共用状态过滤；Geo profiles 将已知国家名规范为代码。现行契约见本节国家组说明和 §1.3 Source 小节；0047 尚未应用远端，本地实现不代表生产已上线。
> **2026-11-09，#230 访问契约更新**：报表、统计、归因、自定义指标公式改为管理员 Bearer 读取，HTTP 一律 `no-store`；内部 KV 聚合缓存保留。下列现行契约覆盖原规划中的匿名公开读取与 HTTP 短缓存策略。
> **2026-11-10，Flow/Offer 输出契约更新**：Schema 三种模式互斥；Flow 自有 Offer 可在 Campaign 无默认 Offer 时签发链接。Offer 点击响应支持 301/302/Meta/JavaScript，细节与旧 KV 升级边界见 [现行契约](parity/flow-schema-contract.md)。
> **2026-11-10，#242 独立池草稿契约**：0033 扩展 `landing_offer_mode`、服务端 `schema_revision` 与两个池表；默认 paired，independent 只允许 inactive 草稿，尚不执行流量。PUT 的省略/清空、CAS、JSON v2、显式缺失 Flow 的 404 与回滚底线均以同一份 [现行契约](parity/flow-schema-contract.md#independent-pool-drafts) 为准。
> 生成方式：fork subagent 自我迭代 ≥3 轮（rubric 自评，记录见文末「迭代日志」）。

---

## 0. 对标基准与来源说明

| 源 | 类型 | 可用性 |
|---|---|---|
| `docs/keitaro-recon-settings.md` | Keitaro 11.1-beta.5 demo 后台 CDP 实测 | ✅ 已读 |
| `docs/90-PLAN.md` §2.2 / §M3 | M3 CRUD 面板 + report-builder 双路由 + JWT 认证范围 | ✅ 已读 |
| `docs/m2-plan.md` §2/§5 | AE 40 列布局、ct3 载荷、postback 幂等 `ON CONFLICT(conversion_id)` | ✅ 已读 |
| `docs/industry-benchmark.md` / `cloudflare-architecture-research.md` | 行业/架构对标 | ✅ 存量 |
| Keitaro 官方 Click API / Admin API / Postback 文档（docs.keitaro.io / admin-api.docs.keitaro.io） | 实时文档 | ✅ **2026-11-04 经本地代理 `127.0.0.1:7897` 实测可达**（大陆直连被拦、走代理即通）—— Click API / Admin API / Postback / 转化类型 / Campaign Report 六页已抓取核证。**此前标 [未验证] 的端点路径/鉴权头/参数现已落地核证**（见 §5） |

> ✅ **2026-11-04 更新**：Keitaro 官方文档已通过本地代理实测可达，`[未验证]` 局限已解除。本节开头保留「不可达」历史标注仅作来源说明；真正官方的**端点路径 / 鉴权头 / 请求参数 / 转化类型枚举**均以 §5 实测内容为准（不再用本地 recon 语义兜底）。
> 仍保留的权衡位：sub_id 目标为**仅 10 槽，至少 5 槽独立筛选**（2026-11-11；实施见 Issue #276）；postback 对齐/别名决定见 §5.3。

---

## 1. 接口全景

### 1.0 命名空间划分

| 路径前缀 | 域 | 鉴权 | 缓存红线 | 已实现 |
|---|---|---|---|---|
| `/c/:token` | 点击热路径（公网） | ct3 验签（无状态） | **不缓存** | ✅ M2 |
| `/api/postback` | 转化回传（联盟/调用方→跟踪平台） | 每 Network 密钥（`npk_`）或灰度期全局 `POSTBACK_KEY` | **不缓存** | GET / POST 真写 D1；现行契约见 §1.1 |
| `/api/health` | 健康探针（公网只读） | 无 | **不缓存**（探针需反映实时 DB 状态） | ✅ M1 |
| `/api/report` 及全部子路径 | 报表读查询（管理员只读） | 管理员 JWT；先鉴权再访问 KV/AE/D1 | HTTP `no-store`；内部 KV 沿用既有 TTL（普通 120s，range 300s/历史 3600s） | ✅ M3.3/3.5、#230 |
| `/api/attribution` | 归因读回查（管理员只读） | 管理员 JWT | `no-store` | ✅ M3.4、#230 |
| `/api/stats/summary` | 点击+转化/收入汇总（管理员只读） | 管理员 JWT；先鉴权再访问 KV/AE/D1 | HTTP `no-store`；内部 KV 60s | ✅ G7、#230 |
| `/api/runtime/custom-metrics` | 自定义指标与公式只读投影 | 管理员 JWT | `no-store` | ✅ #14、#230 |
| `/api/runtime/geo-profiles` | Flow Filters 使用的国家组只读投影 | 管理员 JWT；先鉴权后读取固定 D1 设置 | `no-store`（含 401/503）；不访问 KV | ✅ #253 |
| `/api/runtime/currency` | 展示币种公开投影 | 无（有意公开） | `no-store` | ✅ #30 |
| `/api/admin/*` | 管理侧登录 + CRUD + 点击明细 + 品牌资产写 | JWT（FE4 已挂载） | 不缓存（CRUD/明细） | ✅ FE4 |
| `/api/branding` | 品牌资产公开读取（Logo/Favicon，F7 #6） | 无（只读） | 元数据不缓存；二进制 `max-age=300` + ETag | ✅ F7 |
| `/api/batch/*` | 批量/导入（M4 预留） | JWT | — | ⬜ M4 |

**统一约定**：
- 前缀 `api` 之后的路径为语义路由（`report`/`attribution`/`postback`/`admin/...`）；点击热路径走 `/c/`（短路径压低 TTFB、避开 JSON 解析）。
- 所有 `/api/*` 响应为统一 JSON 信封（§2.1）；`/c/` 按 Flow/Offer 配置返回跳转、Landing HTML 或 Action 内容。
- 只读端点默认 `GET`；写端点分语义（`POST` 创建、`PATCH` 部分更新、`DELETE` 删除）。

**#253 Flow Filters 国家组边界**：`GET /api/runtime/geo-profiles` 只读取
`app_settings` 的 `geo_profiles` 行，返回 `{ok:true,items:[{id,name,countries}]}`。
只有行确实不存在时才使用现有预置值；`items:[]` 保持为空。已存行缺少 `items`、
坏 JSON、超界数据、绑定或数据库故障均返回安全的 503 `geo_profiles_unavailable`，
不回落到默认值。读取前限制 JSON 文本大小，再按现有 schema 校验；省略
`countries` 兼容规范化为 `[]`，国家值继续允许原有 1–80 字符规则，不新增 ISO2
输入拒绝规则。2026-11-13 起，Settings GET/PUT 与 runtime 投影共用 schema，
已知英文国家名或代码规范为大写代码并去重，未知历史值保留。Flow 插入国家组时
拒绝含未知国家或合并后超过单条件 50 值的整组，保留原条件，不静默截断。
该端点不读取全量 Settings、不返回 postback key，也不读取或回填 runtime KV
快照。Filters 使用独立的严格有界解析器与查询键，携带取消信号和 `no-store`，
加载／失败／空态不影响手工编辑；Geo profiles 保存后失效该查询键。现有 Settings
GET 也使用上述国家规范化；其他设置字段的契约保持各自定义。

**#230 调用方与旧 HTTP 缓存收敛**：上述管理数据端点的匿名/坏/过期 Bearer 请求返回 401，且在读取内部缓存或查询 AE/D1 前停止；鉴权配置错误按既有规则 fail-closed。运维脚本通过 `ADMIN_USERNAME` / `ADMIN_PASSWORD` 调用真实登录端点，或显式注入已有 `ADMIN_TOKEN`；不得用 JWT secret 在本地签发管理员 token。六个报表/归因验收脚本共用 `ops/scripts/dev/admin-session.mjs`，校验响应 `Cache-Control: no-store`，只输出状态、行数和形状判据，不打印 token、clickId、出站 URL、公式、财务值或归因明细。

部署后先复查曾被公开缓存的**原始完整 URL**（保留原 query），记录版本、时间、状态码、`Cache-Control`、`Age`、`CF-Cache-Status`；匿名应 401，合法 Bearer 应 200，均为 `no-store`。旧 report 全部分支曾使用 `max-age=30, s-maxage=60, stale-while-revalidate=30`，summary 曾用 `15/30/15`：按旧副本的 `Age` 与对应新鲜期/SWR 窗口复查，report 的共享缓存观察窗可达 90s，summary 可达 45s。不得宣称部署已自动清除旧副本，也不能只测新增 cache-buster URL 就宣告修复；超过原策略窗口仍返回匿名 200 时继续调查实际边缘缓存规则。浏览器侧也应验证原 URL 不再从旧副本读取。此处处理 HTTP 缓存暴露，**不清空 `AE_STATS_CACHE` 或其他业务 KV**；内部缓存仍由鉴权后的查询复用。

### 1.1 已上线公网端点（锁定契约）

#### GET /c/:token — 点击跳转（M2，已冻结）
| 项 | 值 |
|---|---|
| 目的 | 验签→去重(DO)→写 AE→按 Flow/Offer 配置输出 |
| 入参 | path `token`（ct3 签名 token） |
| Content-Type | 无请求体（GET）；HTTP 301/302 无响应体，Meta/JS 与 Landing/HTML Action 使用 `text/html; charset=utf-8` |
| 成功 | Offer **301/302** + `Location` 或 **200** Meta/JS；Landing/Action 按配置输出；归因 Cookie/Server-Timing 沿用 |
| 错误 | 验签失败 **422**；offer 无映射/空 URL **404** |
| 鉴权 | 无（token 自身 = 信任根） |
| 幂等 | 每次点击写 1 条 AE datapoint（clickId 每次动态生成），不幂等（有意） |
| 缓存 | **禁止**（红线：点击 302 不缓存） |
| 附加口径 | `sourceId` 本轮写空串，M3 参数映射后回填；`isUnique` 由 DO 判定 |

#### GET / POST /api/postback — 转化回传（2026-11-13 代码契约）
| 项 | 值 |
|---|---|
| 入参 | 必需 `clickId`（合法 ct3）、`conversionId`（事务键）；可选 `status`、`revenue`、`payout`、`cost`、`currency`。GET query，POST JSON 或 `application/x-www-form-urlencoded` |
| 成功 | **200** `{ok:true,status:200,meta:{conversionId,clickId,campaignId,inserted,changes,attribution}}`；全等重放 `changes=0` |
| 错误 | 限流 **429**；无 key/错 key **401**；非法字段/状态转移 **400**；clickId 非合法 ct3 **422**；事务键归因冲突 **409**；出站配置读取失败 **503**；写入失败 **502** |
| 鉴权 | header `x-postback-key`、`authorization` 或 query `key`，按此前顺序取首个非空值；`npk_` 前缀密钥按 SHA-256 摘要匹配 Network（只能回传该 Network 的点击），否则与全局 `POSTBACK_KEY` 常量时间比较并受 `POSTBACK_GLOBAL_KEY_MODE` 约束；`?key=` 已废弃（每次使用告警），示例优先使用 header，勿记录密钥 URL |
| 幂等 | 同一 `conversionId` 全等重放不改数据、不创建新出站版本；允许的状态/金额变化原子更新已有转化及版本化出站任务；归因冲突拒绝 |
| 缓存 | **禁止**（红线：postback 不缓存） |

金额读取规则由 `src/routes/postback.ts` 的 `normalizedBody` 和 `shared/conversion-input.ts` 定义：

- JSON 非 `undefined` / `null` / `""` 的规范字段优先，其次 query 规范字段，再次 Settings 配置的别名。显式 `0` 是有效输入；非空非法 JSON 不会被 query 的有效值掩盖。
- GET 与表单先按规范字段名查找，再按别名配置顺序查找；同名参数的首个值优先。表单参数排在 query 前面。这不代表任意表单别名都能覆盖 query 的规范字段。
- `payout` 支持配置别名；`revenue`、`cost`、`currency` 使用规范字段。某些配置可能将 `revenue` 也列为 payout 别名；显式 `payout=0` 仍优先于该别名。
- 金额必须是非负有限数，空缺默认为 0；币种空缺为 `USD`，trim 后转大写并验证三位英文字母。当前只验证格式，不检查完整 ISO 币种目录、不换汇。
- `revenue` 与 `payout` 是两个独立存储字段。仅发送 payout 别名不会生成 revenue；这次修复不把 Keitaro 的结算语义隐式套入现有数据。
- `isUnique` 和显式归因覆盖字段仍只从 JSON 读取；有签名约束的归因不可被覆盖。本次三种传输一致性仅针对金额及币种，不表示所有 JSON 扩展字段都已支持 GET/表单。

例如三种传输发送同一组 `revenue=12.5&payout=9&cost=0.25&currency=eur`，均写入 `12.5 / 9 / 0.25 / EUR`；同一事务换传输方式重放仍 `changes=0`。使用测试签发的 ct3 和占位密钥，勿把真实 token 或密钥写入文档。

本地证据：RED 检查点 `74e174e`（19 项中 16 个目标失败）；GREEN `41c7e64`（新增文件 22/22，关联回归 92/92，退出码 0）。范围含真实 SQLite 写入、零值优先级、非法值拒绝与跨传输幂等；不代替云端 Preview 和生产验收。Offer `payout_type/payout_auto/payout_upsell` 的政策、历史导入口径与负值/币种转换仍归 #290 后续实现。

#### GET /api/health — 健康探针（M1）
返回 `{status, version, ts, db?}`；DB 不可用时降级 `status:"degraded"` 仍 200（不破坏探针判据）。**不缓存**（`Cache-Control: no-store`）：探针必须反映当下 DB 可达性，不允许旧副本掩盖故障。

### 1.2 报表读查询端点（M3.3/3.4/3.5，已上线，只读）

#### GET /api/report?campaign=<campaignId>[&since_iso=]
单 campaign 按 offer 聚合报表。管理员 Bearer 必需；匿名先返回 401。鉴权后缺 `campaign` → 400；查询异常 → 502。数值走 AE 采样加权口径（`COUNT()` / `SUM(double1)`）。**缓存**：内部 KV `ae-stats-cache` 120s（键含 campaign+since）；HTTP 响应 `Cache-Control: no-store`，成功与错误均不进入浏览器/共享缓存。

#### GET /api/report/over?dim=<offerId|campaignId|flowId|landingId|sourceId|country|device|os|browser>[&since_iso=][&bucket=hour|day]
全局单维度聚合（五维 + 四维扩充，白名单 `DIMS`）。管理员 Bearer 必需。鉴权后未知维度 → 400；后端异常 → 502。**内部聚合结果可缓存**（ae-stats-cache，TTL 120s，命中回陈旧），HTTP 一律 `no-store`。`since_iso` 缺省近 24h。`/group`、`/networks`、`/range` 等 report 子路径使用同一前置鉴权和 HTTP 策略；range 的内部 KV 仍为实时 300s/纯历史 3600s。
**G7b 时间桶**：带 `bucket=hour|day` 时返回**全局时间序列**（`toStartOfInterval` 分组，`dim` 可省略且不参与分组），行含 `bucket`；未知 bucket → 400。缓存键含 bucket。
**缓存键稳定化（PERF1）**：缺省 `since_iso` 按 5 分钟向下取整（`src/lib/time.ts`），同一窗口的请求共享 KV 键；显式 `since_iso` 必须可解析且 ≤64 字符，campaign ≤128 字符，否则 400。

#### GET /api/attribution?clickId=<clickId>[&since_iso=]
单点击归因回查（AE 主路 + D1 `conversion_attribution` 读封装，M4-gate 表未建返回 `null` 不报错）。管理员 Bearer 必需；鉴权后缺 `clickId` → 400，AE 失败 → 502。只读，无写，HTTP `no-store`。

#### GET /api/stats/summary[?since_iso=]
点击 + 转化/收入汇总（只读，管理员 Bearer 必需）。点击侧 AE 加权 `COUNT()`/`SUM(double1)`；转化侧 D1 `conversions`（仅 `status='approved'` 计入 conversions/revenue/payout，`rejected` 单列）。返回 `{clicks, uniques, conversions, rejected, revenue, payout, conversionRate}`；`conversionRate = conversions/clicks`（clicks=0 时为 0）。任一后端失败 → 502。`since_iso` 缺省近 24h。**缓存**：内部 KV 60s（键含 since）；HTTP `Cache-Control: no-store`。


#### GET /api/admin/clicks?since_iso=&limit=&before=&before_id=&campaign_id=&offer_id=&country=
点击明细（只读，AE 明细查询；G6，2026-11-04 实现）。白名单 13 列：`ts/clickId/campaignId/offerId/flowId/landingId/sourceId/country/device/os/browser/isBot/isUnique`，不含 IP/PII。
- `limit` 1..200（默认 50），越界/非整数 → 400；`before` 需可解析为时间（否则 400）；过滤值长度 >128 → 400。
- 复合游标 `(before, before_id)`：`timestamp < $before OR (timestamp = $before AND blob1 < $beforeId)`，`ORDER BY timestamp DESC, blob1 DESC`；响应给 `next_before`/`next_before_id`，为空即末页。同秒并列不会漏行；只传 `before` 时退化为旧游标（兼容）。
- **鉴权**：FE4 已挂 `requireAdmin`（Bearer HS256 JWT）；无/坏/过期 token → 401。限流沿用登录端点的 IP-keyed binding，本端点自身未单列限流（读侧走管理员 token，滥用面已收敛）。
- 失败：AE 异常 → 502。


### 1.3 管理侧 CRUD 端点（FE4，✅ 已实现 2026-11-04）

> 规划来源：90-PLAN §2.2「entity 层+D1 migrations → CRUD API → KV 缓存 → report-builder 双路由 → SPA 面板 → permission」；交付对象 = campaigns / flows / offers / landings / sources / networks / domains（7 个）。
> 实现：`src/lib/entities.ts`（zod schema + SQL builder）+ `src/routes/admin.ts`（统一 `entityRoutes(name)` 工厂）+ `src/app.ts` 统一挂守卫。

#### POST /api/admin/auth/login — 管理员登录（✅ FE4）
| 项 | 值 |
|---|---|
| 入参 | JSON `{username, password}`（两个字段必须为字符串，否则 400；坏 JSON 400） |
| 成功 | **200** `{ok:true, token:<HS256 JWT>, token_type:"Bearer", expires_in:43200}` |
| 错误 | 凭据错 **401**（用户名/口令均走恒定时间比对，同形响应）；限流命中 **429** + `Retry-After: 60`；`ADMIN_*` 配置缺失或 `ADMIN_JWT_SECRET` 长度 <32 → **500**（fail-closed，不退化为空口令） |
| 限流 | `ADMIN_RATE_LIMITER`，key = `admin-login:<ip>`（`cf-connecting-ip` → `x-forwarded-for` 首段 → `unknown`），10 次/60s（占位值，真实基线后调） |
| 载荷 | `{sub: username, iat, exp}`；TTL 12h；HS256（WebCrypto `crypto.subtle`，零依赖） |
| 缓存 | **禁止** |

#### 7 对象统一 REST 契约（实际实现）
| 方法+路径 | 语义 | 成功 | 失败 |
|---|---|---|---|
| `GET /api/admin/:res?limit=&offset=` | 列表（`created_at DESC, id DESC`，**只含未归档**） | 200 `{ok, limit, offset, rows}`；`limit` 默认 100 / 1..200，`offset` 0..100000 | 参数非法 **400** |
| `GET /api/admin/:res/:id` | 单条（未归档） | 200 `{ok, row}` | 不存在或已归档 **404** |
| `POST /api/admin/:res` | 创建（服务端生成 UUID） | **201** `{ok, row}` | zod 校验 **400** + `issues[]`；唯一键冲突 **409** |
| `PUT /api/admin/:res/:id` | **全量替换**（非部分更新；缺省字段回 schema 默认值；已归档行 404） | 200 `{ok, row}`（返回更新后行） | 校验 **400**；不存在或已归档 **404**；唯一冲突 **409** |
| `DELETE /api/admin/:res/:id` | **软删除（归档）**：写 `archived_at`（F7 #7，`0014_archive.sql`） | 200 `{ok:true, archived:true}` | 不存在或已归档 **404** |

- 鉴权：全部 `/api/admin/*`（login 除外）前置 `requireAdmin`；无/坏/过期 token → **401** `{ok:false,status:401,error:"unauthorized"}`。
- 唯一键：`offers.url`、`domains.hostname`（API 侧先 `.toLowerCase()` + FQDN 正则，再落 UNIQUE 索引）。
- 与早期规划差异（以实现为准）：分页用 `limit/offset` 而非 `page/size`；`PATCH` 未实现（用 `PUT` 全量替换）；删除原为硬删，F7 #7 起改为 `archived_at` 软删（恢复/永久删除见 §1.6）；POST 不返回 `Location` 头（body 内含 `row.id`）。**KV 失效已接入（PERF1）**：点击链路读 `DOMAIN_CONFIG_CACHE`，`offers` 创建/更新写穿 KV（1h TTL）、删除同步移除键；KV 写失败不回滚 D1。
- 校验：`src/lib/entities.ts` 的 zod schema；URL 仅 http(s)、currency ISO-4217 三位、枚举字段走 `CHECK` + zod 双层。

#### Source 出站状态范围（#295，2026-11-13 本地实现）

`sources` CRUD 新增可空 JSON 文本字段 `s2s_statuses`（0047 迁移），例如
`"[\"sale\",\"lead\"]"`。仅接受 `new/sale/lead/rejected/trash/registration/deposit`，
大小写精确匹配，文本最多 512 字符、数组最多 7 项。缺省、NULL、空字符串及空数组
保留历史“全部发送”；非法显式值返回 400，历史损坏值在运行时不发送。
PUT 仍是全量替换，遗漏该字段会使用默认 NULL，调用方应回传完整 Source 配置。

普通 `/api/postback` 与 `/api/admin/conversions/import` 在构建出站任务时读取同一配置，
沿用既有转化状态归一和 Campaign 优先级。Campaign 有有效目标但状态范围类型损坏时，
不能据此回退到 Source；整段历史坏 JSON 的既有回退行为未改变。
Source 生命周期 `status` 与这里的发送范围是不同字段；本批只补其编辑保存入口，
不新增 paused 对出站调度的运行语义。

#### Conversion Type 的 Source 回传开关（#296，2026-11-13 本地实现）

普通回传与导入按写入时最终 `conversion_type` 查找 `sendPostback`；已配置类型为 false
时不创建 Source fallback 任务，为 true 时再与 Source 的 `s2s_statuses` 取交集。
现有六个默认类型及 schema 默认均为 false，本批开始实际生效；界面说明默认禁用。
未配置的历史类型保持兼容发送。显式 Campaign 回传优先级不变，不受此 Source 开关控制。
Tracking URL/Pixel/JS 片段仍未实现，不能据此关闭整个 #296。

已入队任务按入队时捕获的 URL 投递，之后编辑 Source 不重定向历史任务。
改变类型开关也不取消既有任务；全等重放不补发，后续真实业务变更才按当时配置判断。
自动/手动重试都在最终 fetch 前复验目标；不允许的目标记录 `invalid_outbound_url` 并终态失败，
不实际 fetch 或自动重试。配置模板仍限 2048 字符，参数追加后的合法长 URL 不受该模板限制。
请求继续使用 `redirect: manual`。完整本地证据和未上线边界见
[图库实施记录 §10](evidence-gallery-implementation-2026-11-13.md#10-续批source-国家契约与同类排查)
及[§11](evidence-gallery-implementation-2026-11-13.md#11-续批历史分页与-conversion-type-回传开关)。

#### 历史列表分页（#193 / #194，2026-11-13 本地实现）

| 端点 | 请求 | 响应与范围 |
|---|---|---|
| `GET /api/admin/exports` | `limit` 默认100、1..200；`offset` 非负 safe integer且与limit相加不溢出；`q` 最多200字符，文件名字面子串；`snapshot_id` 非负 safe integer | `{ok,limit,offset,total,has_more,snapshot_id,rows}`；无snapshot时取MAX(id)，按`created_at DESC,id DESC`稳定排序；count/page一次D1 batch读取，不返回content |
| `GET /api/admin/rollup/status` | `limit` 默认48、1..200；`before` 为完整UTC整点ISO；`until_iso` 为canonical UTC ISO，缺省当前时刻 | `{ok,runs,limit,until_iso,has_more,next_before}`；`hour_utc`唯一游标、严格小于until/before，错误返回安全`rollup_status_unavailable` |

两者保留管理员鉴权与 no-store。Exported reports 将page/size/q/snapshot保存在URL；
刷新页面保持窗口，显式Refresh或重新进入页面才捕获新窗口。新增导出导致的缓存失效
不移动当前窗口；删除尾页会回到有效末页。snapshot只冻结新增成员，不阻止已授权的删除。
重下载保留原UTF-8 BOM、中文和CRLF；现有schema没有currency/time-range独立元数据列。

Maintenance Received/Traffic使用已有复合timestamp+ID游标，固定七天since/until窗口，
Received另保留context_snapshot_iso；Reload/切tab重建窗口并回首页。搜索和摘要明确只计算
当前页；System可翻全部保留历史，不限制七天。失败页可重试，不能显示成空数据。
完整证据见[图库实施记录 §11](evidence-gallery-implementation-2026-11-13.md#11-续批历史分页与-conversion-type-回传开关)。

#### Favourite Flow 共享与插入（#259）

| 方法+路径 | 契约 |
|---|---|
| `GET /api/admin/flows/favourites/catalog?q=&page=1&page_size=20` | 返回全局未归档收藏及源 Campaign 名称、`schema_type`、`landing_offer_mode`、`schema_mode`（paired/independent/direct/action）；源 Campaign 也必须未归档。共享 Flow 的「源 Campaign」取最小 id 的未归档关联（仅当 Flow 完全没有关联时才回退 `flows.campaign_id` 镜像列），因此镜像命名的 Campaign 被归档不会让仍在别的 Campaign 运行的 Flow 从目录消失。`q` 按 Flow/Campaign 名作字面量子串搜索，最多 200 字符；页大小 1..100，稳定名称/ID 排序。响应 `{ok,rows,total,page,page_size}`。 |
| `POST /api/admin/flows/favourites/insert` | strict JSON `{source_flow_id,target_campaign_id}`，两个 ID 均为字符串；服务端重读完整源配置。成功 **201** `{ok,row,monitoring_tasks_copied}`；配置非法 **400**、来源/目标不可用 **404**、并发变更 **409**。 |

两端点沿用管理员鉴权及 `no-store`；收藏在现有管理员范围共享，逐对象权限矩阵仍由 #70 跟踪。当前 Campaign 的收藏筛选与全局插入目录是两个入口。

插入在一次 D1 batch 内创建新的 inactive/Regular、非默认、非收藏 Flow，生成新 schema/runtime revision 及子行身份。配对行、独立池、Direct/Action、Filters、Notes 和全部 Monitoring 配置一起复制；任务生成新身份及 revision，统一 paused，不复制执行历史、结果或 lease。引用按目标 Campaign 重验，拒绝 Send to Campaign 自跳转。写事务再次核对源配置、子集合、任务版本集合和引用状态；冲突或 SQL 失败不会留下部分副本。不复制统计或 progression capture 授权。

应用对一次原子插入设置 1000 个 Monitoring 任务、单份序列化任务配置 1 MB 的预算，超出明确返回 400；不会截断或分批留下部分副本。这是应用预算，D1 自身限制单独遵守。

网络/服务端异常可能无法确认写入结果，响应使用安全错误码 `insert_outcome_unknown`。客户端不自动重试创建，保留选择并提示先检查 Campaign。正常成功后刷新列表并提供新 Flow 编辑入口。生产验收保留新增测试对象，删除仍须另行批准。

### 1.4 批量/导入端点

| 方法+路径 | 语义 | 说明 |
|---|---|---|
| `POST /api/admin/conversions/import` | 批量导入转化（F7 #10，✅ 已实现） | body `{rows:[...], dryRun?:boolean}`，单请求 ≤200 行；前端 10 MB / 50,000 行护栏 + 200 行分片；响应 `{ok,total,valid,inserted,skipped,failed,errors[]}`；`conversion_id` 幂等 |
| `POST /api/batch/import-offers` | 批量导入 offer（CSV/JSON） | ⬜ 未实现 |
| `POST /api/batch/flows` | 批量建 flow | ⬜ 未实现；M4 若需 |

> 批量导入必须**整体幂等可重放**：任一条失败记 `errors[]` 且不中断；转化导入逐行校验（必填/长度/金额/币种/布尔），`dryRun` 只校验不写，文件内重复在预检报错、导入时计 skipped。
> 早期规划的 `/api/batch/import-conversions` 未采用：实际路径挂在 admin 鉴权下，避免新增共享密钥面。

### 1.5 品牌资产端点（F7 #6，✅ 已实现）

| 方法+路径 | 鉴权 | 语义 |
|---|---|---|
| `GET /api/branding` | 无 | 返回 `{ok, logo, favicon}` 元数据；未配置为 `null`；`Cache-Control: no-store` |
| `GET /api/branding/:kind` | 无 | `kind ∈ {logo,favicon}`；返回原始字节（`Content-Type`/`Content-Length`/`ETag`/`Cache-Control: public, max-age=300`），`If-None-Match` 命中回 304；未配置或未知 kind 回 404 |
| `GET /api/admin/branding` | JWT | 返回 `{assets, limits:{maxBytes,types,urls}}`，供设置页渲染 |
| `PUT /api/admin/branding/:kind` | JWT | body 为文件字节；服务端按魔数判定 PNG/ICO/SVG，忽略扩展名与声明的 `Content-Type`；空文件 400、超 512 KB 413、类型不符 415；成功返回 `{ok, asset}`（含 ETag） |
| `DELETE /api/admin/branding/:kind` | JWT | 幂等删除，重复删除仍 200 |

- 存储：KV（`LANDING_PAGE_CACHE`）键 `branding:logo` / `branding:favicon`，值为 base64 信封 `{kind,mime,data,size,etag,updatedAt}`；不建 D1 表（资产非关系数据、读多写少）。
- 安全：`X-Content-Type-Options: nosniff`；SVG 响应带 `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; sandbox`；服务端不信任扩展名，HTML/脚本伪装回 415。
- 客户端契约：`?v=<etag>` 作为缓存串；壳层与登录页读取公开元数据，favicon 以 `<link rel=icon data-branding-favicon>` 注入；接口失败回退默认文本品牌（不阻断页面）。
- 验收：`src/lib/branding.test.ts`（7）+ `src/routes/branding.test.ts`（10）+ `web/src/lib/branding.test.ts`（3）；E2E `e2e/settings.spec.ts` Branding 用例覆盖空态/上传预览/壳层换标/favicon 注入/非法扩展名/清除/接口失败降级。

### 1.6 归档端点（F7 #7，✅ 已实现）

| 方法+路径 | 语义 |
|---|---|
| `GET /api/admin/archive?entity=<res>` | 返回 `{ok, entity, retentionDays, purged, counts, rows}`；`counts` 覆盖 7 对象；`rows` 为当前 entity 的归档行（`archived_at DESC`）；先按 `archiveRetentionDays` 顺手清理过期行并回报 `purged`；`Cache-Control: no-store` |
| `POST /api/admin/archive/:entity/:id/restore` | 清除 `archived_at`，恢复为活跃行；offers 重写 KV，campaign 重写配置并重建 flow 快照；非归档行 **404** |
| `DELETE /api/admin/archive/:entity/:id` | **永久删除**（仅允许已归档行，防误删活跃数据）；同时清理 KV（campaign 写墓碑，offer/landing 删键） |
| `DELETE /api/admin/archive` | 清空全部归档（7 对象），返回各对象删除计数 |

- 归属：`src/routes/archive.ts`，挂在 `/api/admin/archive`，位于实体路由之前注册，避免 `:res` 误吞。
- 保留期：读 `app_settings.system.archiveRetentionDays`（默认 60，取值 0..3650）；`0` = 保留全部归档（不清理由此不再需要的历史对象，与 Settings 提示一致）；`>0` 时下次打开 Archive 清理超过期限的行；System 设置行读取/解析失败时返回 `retentionDays: null` 并**跳过自动清理**（fail-closed，不按默认 60 天误删）。
- 实体校验：`entity` 只接受 7 个对象名，其余 400；恢复/永久删除对未知 entity 同样 400。
- 归档语义：实体归档后不出现在列表/详情/跟踪链接签发；点击链路只读 KV 快照。归档/永久删除 offer、landing 时移除对应键，flow 归档重建 campaign 快照；**campaign 写 `state:"archived"` 墓碑而不是删键**——点击侧对缺失 campaign 配置 fail-open，删键会让已签发链接继续接流量，墓碑不设 TTL，恢复时由真实配置覆盖；归档时 KV 写失败的风险由 Archive GET 自愈补写兜底。
- 验收：`src/routes/archive.test.ts`（9）+ `src/lib/entities.test.ts` 的归档/恢复/清理断言；E2E `e2e/settings.spec.ts` Archive 用例覆盖归档列表 → 恢复 → 永久删除 → 清空。

---

## 2. 统一错误信封与状态码语义

### 2.1 统一 JSON 信封（所有 `/api/*`）

```
成功（2xx）： { "ok": true, ...业务字段 }
失败（4xx/5xx）： { "ok": false, "status": <HTTP>, "error": "human msg", "code": "机器可读码<可选>" }
```

- `/c/` 与 `POST /api/postback` 遵循各自语义（302 无 JSON；postback 成功 200 带 `meta`）。
- body 解析失败的场合，`error` 不 echo 原始 body（防日志注入/敏感泄漏）。

### 2.2 状态码语义表

| 码 | 语义 | 使用点 |
|---|---|---|
| **400** | 请求/参数非法（结构坏 / 缺必需 query / body 非 JSON / 未知维度） | report 缺 campaign、report/over 未知 dim、attribution 缺 clickId、postback body 缺字段、admin CRUD schema 校验失败 |
| **401** | 鉴权失败（无/错凭据） | postback 坏 key、admin JWT 缺失/过期/签名错 |
| **404** | 资源不存在 / offer 无映射空跳 | /c offer 无映射；admin GET/:id 不存在 |
| **409** | 冲突：唯一键已存在 | admin 创建/更新重复 `offers.url`、`domains.hostname` |
| **422** | 语义校验失败（签名错/过期/不可解析，**不回显原因防止 oracle**） | /c token 验签失败；postback clickId 非合法 ct3 |
| **429** | 触发限流 | 限流 binding 拒绝（§4） |
| **500** | 未捕获内部错误 | 兜底（不应常态出现） |
| **502** | 上游/绑定失败（AE/D1/KV 查询挂） | report/attribution 后端查询异常 |

> **422 vs 400**：400 = 请求本身结构非法（可重试性差）；422 = 请求被接受但某**凭据/签名语义**不通过（如 ct3 验签），统一 422 且**不回显原因**，避免攻击者通过响应差异做 oracle 探测。这是安全决策，非风格。

---

## 3. 鉴权设计

### 3.1 公网侧：ct3 无状态签名 token（已实现）
- `/c/:token`：ct3（HMAC-SHA256→128-bit→base64url），载荷只携 `offerId/clickId/campaignId/flowId/landingId/variant/issuedAt`，**绝不携带目标 URL**（防开放重定向，红线）。
- `verify(token, currentSecret, previousSecret)`：恒定时间比对（防时序侧信道）→ 过期校验（7 天 TTL）→ 失败统一 null→422。
- clickId 由 token 解码获得，作为 postback 回查键；**clickId 仅可经验签后的 ct3 解析**，杜绝伪造点击 id。

### 3.2 转化回传侧：POSTBACK_KEY（现状）→ M4 设计权衡

| 方案 | 说明 | 优点 | 缺点 | 采纳 |
|---|---|---|---|---|
| **A. 共享 `POSTBACK_KEY`（现状）** | header `x-postback-key` / `authorization` 携带；常量时间比对 | 实现简单、无轮换 | 静态密钥、无轮换/无租户隔离；泄漏则全网回传可伪造 | ⚠️ **已被 2026-12-01 修订取代**：M2-M4 曾维持 A；现仅作灰度期兜底（`POSTBACK_GLOBAL_KEY_MODE`：allow → warn → deny） |
| **B. 每网络独立 key（M4）** | `affiliate_network → postback_key` 表，按来源校验 | 租户隔离、可吊销单方 | 多一条 D1 表 + 查询 | ✅ **2026-12-01 采纳（用户拍板，#666 A2）**：`networks.postback_key_hash`（SHA-256 摘要，迁移 0066）+ 展示前缀；明文仅在生成/轮换时返回一次；Network 密钥只能回传归属该 Network 的点击（click → offer → network_id），否则 403；`DELETE /api/admin/networks/:id/postback-key` 吊销即时生效 |
| **C. ct3 签名回传 token** | 派发一次性签名 URL 参数 | 无状态、可过期 | 需要给网络方派发机制 | ⬜ 备选（复杂，M4 若需） |

**权衡结论（2026-12-01 修订，用户拍板，#666 A2）**：改为**方案 B（每 Network 独立密钥）+ 全局 `POSTBACK_KEY` 灰度下线**。灰度开关 `POSTBACK_GLOBAL_KEY_MODE`：`allow`（默认，现状）→ `warn`（放行并告警计数）→ `deny`（拒绝全局密钥）；仅在告警计数确认无存量调用后才切 `deny`。`?key=` 查询参数仍兼容但每次使用都告警，作为下线评估依据；密钥进入联盟侧/代理日志的风险靠先改用 header 再下线 query 路径消除。

> 历史结论（2026-11-04，已被上条取代）：**维持方案 A（共享 `POSTBACK_KEY`）**，不升级 B。M4 数据面仍推进 `affiliate_network` 关系（供来源维度与报表），但鉴权继续共享单一 key——多网络隔离以 报表/来源区分 + postback 幂等（`ON CONFLICT`）+ clickId 验签 兜底，不引入每网络 key 的维护成本。C（ct3 签名回传）保留为高安全场景备选。

### 3.3 管理侧：JWT（✅ FE4 已实现）
- 登录：`POST /api/admin/auth/login`，契约见 §1.3；凭据来自 Worker secret/var `ADMIN_USERNAME` / `ADMIN_PASSWORD`（不入库），登录页只负责提交。
- 签名：HMAC-SHA256（`HS256`），WebCrypto `crypto.subtle.sign/verify`，零第三方依赖；载荷 `{sub, iat, exp}`，TTL **12h**（`JWT_TTL_SECONDS = 43200`）。未实现 `role`/`requireRole`——当前单管理员模型，多角色在需要时扩载荷并加中间件（不改 token 格式）。
- 校验：`verifyJwt` 检查三段结构、`alg === "HS256"`、`crypto.subtle.verify` 恒定时间验签、`exp/iat` 数值且未过期；失败统一 null → 401。
- 挂载：`/api/admin/*` 使用 `requireAdmin`，login 路径在中间件内显式放行；#230 将同一守卫前置到 report/stats/attribution 路由组，并保护 `/api/runtime/custom-metrics`。先鉴权后读取 KV/AE/D1；公开的 currency/branding 不受此扩展影响。当前仍为单管理员认证，不代表已完成 #70 的多用户、角色与对象 ACL。
- 配置护栏：`ADMIN_JWT_SECRET` 缺失或长度 <32 → **500 fail-closed**（不签发、不放行）；生产用 `wrangler secret put ADMIN_JWT_SECRET`（≥32 字节随机串）。
- 头：`Authorization: Bearer <jwt>`；前端收到 401 即清 token 并跳 `/login?next=…`。

---

## 4. 限流策略

### 4.1 分层防护（免费档自带 WAF + rate-limit binding）

| 层 | 手段 | 目标路径 | 建议配置 |
|---|---|---|---|
| 边缘 WAF | Cloudflare WAF 托管规则 + 速率规则 | 公网 `/c`、`/api/postback` | 每源 IP 某窗限（免费档自带 L3/L4+WAF） |
| Worker 内 rate-limit binding | `ratelimits` 绑定 `limit()` | `/api/*`（尤其 admin/auth、postback） | 见下 |
| 幂等/验签 | `ON CONFLICT` + ct3 | postback、/c | 已内置 |

### 4.2 Workers rate-limit binding（GA，官方文档已核）
- 绑定方式：`wrangler.jsonc` 加 `ratelimits: [{name, namespace_id, simple:{limit, period}}]`，代码 `env.RATE_LIMITER.limit({ key })`；`success=false` → 429。
- `period` 仅 `10|60` 秒；多 binding 可各自 `namespace_id` 隔离配额，代码里按 key 区分路由/用户。
- **key 设计**：
  - `/api/postback`：按 `affiliate_network` 维度（M4 B 方案后），配额独立。
  - `/api/admin/auth/login`：按源 IP（`cf-connecting-ip`）——防爆破。
  - `/api/admin/*`：按 `sub`（用户）配额。
- **429 语义**：统一信封 `{ok:false, status:429, error:"rate limited"}` + `Retry-After`。
- **监控**：rate-limit 不入 dashboard 可见面板，用 AE 发 `rate_limited` 事件 + Workers Logs 观测（官方推荐）。
- **本地 dev**：local 不共享远端限流（官方说明），限流逻辑须 mock 层单测（见 §5.4）。

> **放置决策**：点击 `/c/:token` **不在 Worker 内加 IP 限流**——避免误伤真实流量 + 热路径每请求多一次 `limit()` 往返。（免费档 WAF 已有 L3/L4 兜底。）Worker 内 limit 只加在写/敏感端点：`/api/postback` 与 `/api/admin/auth/login`。

---

## 5. Keitaro API 对标与采纳/豁免清单

### 5.1 Keitaro 接口面 → 本平台接口映射

> ✅ **2026-11-04 实测核证**：以下映射的 Keitaro 侧细节均来自官方文档（经本地代理 `127.0.0.1:7897` 抓取六页：Click API、Admin API、Postback、S2S postback、Affiliate network postback、Conversion types/campaign report）。原「端点细节 [未验证]」局限已解除，正文不再用本地 recon 兜底。
> 仍保留的按需权衡：sub_id **仅 10 槽，至少 5 槽独立筛选**（2026-11-11；实施见 Issue #276）；postback 对齐/别名见 5.3/5.4。

| Keitaro 官方面（实测出处） | 对应本平台 | 采纳/豁免 |
|---|---|---|
| **Click API**：`/click_api/v3?token=<campaign_token>&log=&info=` → JSON；401=token 无效/未找到、409=功能关闭 | `GET /click_api/v3`，与 `/c/:token` 共用执行器 | 🔄 **部分采纳**：独立 Campaign API 凭证只存摘要，JSON 包装实际响应，支持 info/log 与 meta/JS/HTTP 目标 URL；`info.uniqueness` 仅实现 campaign，stream/global 仍由 #135 跟踪，不以 Ct3 或模板字段代替 API。契约与边界见 [Campaign Click API](campaign-click-api.md)。 |
| **Admin API**：`/admin_api/v1/<res>`（GET/POST/PUT/DELETE）+ header `Api-Key:<key>` 或 `Authorization: Bearer`；Keitaro 所有面板请求都走它 + `?batch`/`?bulk` 批量合并 | `/api/admin/*`（JWT CRUD） | ✅ **采纳（自建）**：REST 语义与鉴权头对齐，但**不复刻其私有 Swagger（admin-api.docs.keitaro.io/openapi.json）路径**——自建 RESTful 更可控；`Api-Key` 方案对齐为 `Authorization: Bearer <jwt>`。批量合并对齐 M4 `/api/batch/*` |
| **Postback**：`/postback-key/postback?subid=<clickId>&status=<s>&tid=<txn>&payout=&cost=&currency=&sub_id_1..30=&return=`（GET/POST）；`subid`+`status` 为必填 | `POST /api/postback` | ✅ **采纳**：**参数语义逐项对齐**（§5.4），且端点路径故意不同（见 5.4 别名位）。query 参数传法（subid/status/tid/payout）作为 M4 完善方向 |
| **Reports → Create report** | `GET /api/report(over)` | ✅ **采纳**：维度聚合报表读 API |
| **Campaign Report / Trends / Click log** | SPA 面板（report 路由之上） | ✅ 采纳（前端，不在此 API 层）；转化日志按**转化日期**建（非点击日期）——对齐 Keitaro 语义 |
| **Import conversions**（Maintenance） | `POST /api/batch/import-conversions`（M4 预留） | 🔜 采纳（M4） |
| **Integrations（FB/TikTok/Google Ads 拉 cost + 回推 conversion）** | ccrf/runtime cron（M4） | 🔜 采纳（M4 成本同步 cron，非本 API 层端点） |

### 5.2 归因字段语义对照（sub_id 槽位 ↔ AE 列）

Keitaro 用 **30 个 sub_id 槽位 + 全局别名**（keyword/cost/currency/external_id/creative_id/ad_campaign_id/source）作归因字段枢纽；Click API `info` 返回 sub_id/campaign_id/stream_id/landing_id/offer_id/uniqueness/is_bot。

| Keitaro 字段（实测出处） | 本平台载体 | 采纳/豁免 |
|---|---|---|
| `subid`（Click API `info.sub_id`，**唯一点击 ID**，postback 主键） | AE blob1 `clickId` | ✅ 采纳（clickId = 归因回查键） |
| `campaign_id` | AE `index1` + ct3 `campaignId` | ✅ 采纳 |
| `stream_id`（flow） | ct3/AE `flowId`（b3） | ✅ 采纳（命名对齐 Keitaro「流拆分」） |
| `landing_id` / `offer_id`（Click API info 内含） | ct3/AE `landingId/b4`, `offerId/b2` | ✅ 采纳 |
| affiliate network | （预留 `networks` CRUD + M4 postback 来源 key） | 🔜 采纳（M4） |
| `sub_id_1..30`（对标能力） | 本仓目标仅 `sub_id_1..10`，物理布局待评审 | 2026-11-11：十个值独立保存，至少前五槽服务端独立筛选；当前仅一个旧 subId，见 db-plan §2.2 / Issue #276 |
| `cost` / `currency` | AE `d2` cost（currency 不入槽，报表输出前缀） | 🔜 采纳（值 M4 结算才回填；当前 currency 不落库） |
| `revenue` / `payout` | AE `d3` revenue + conversions.payout | 🔜 采纳（当前恒 0；转化归属 M4） |
| `tid`（事务 id，重复转化不覆盖） | conversions.conversion_id（幂等键，`ON CONFLICT`） | ✅ 采纳（tid ↔ conversion_id 对齐，◇口径） |
| `status`（必填） | conversions.status | ✅ 采纳（枚举对齐见下 §5.3 conversion types） |
| `is_unique_campaign` / `is_bot` | AE `double1` / `blob10` | ✅ 采纳 |
| `referrer` / `ip` / `os`/`browser`/`connection_type` | AE `b11` /（ip 经 `cf-connecting-ip`）/ `b8/b9` | ✅ 部分采纳：ip 不落 AE（隐私+超长），需时查 cf header；connection_type 豁免 |
| `datetime`/`ts` | AE `b12`（ISO）+ AE 自带 `timestamp` | ✅ 采纳 |

> **现行原则（2026-11-11）**：仅规划 10 个独立 Sub ID 业务字段，至少 5 个可筛选；禁止将业务编号直接映射到越界 AE 列。旧单值 b13 不变，存储版本与接口兼容见 db-plan §2.2 / Issue #276。

### 5.3 不兼容点与按需决策（明确 waive，写清理由）

| Keitaro（实测） | 本平台 | 豁免/决策理由 |
|---|---|---|
| Click API `token` = **campaign API credential** | `/click_api/v3` 独立随机凭证；`/c/:token` 使用另一种 Ct3 签名 | 凭证生成/轮换/禁用/撤销在 Campaign 专属控件管理；旧 `campaigns.token` 不授予访问权限。API 凭证与 Ct3/CTA 分用途，格式不承诺直接迁移。 |
| Admin API `Api-Key` header | `Authorization: Bearer <jwt>` | 对齐 Bearer 形态；自建私有 RESTful + Swagger（admin-api.docs.keitaro.io）状态下 `/openapi.json` 不直接复刻 |
| Postback 端点路径 `/postback-key/postback?subid=...` | `/api/postback`（body JSON） | **端点路径故意不同**。M4 若需让 Keitaro 网络方**直发**，加**兼容别名路径**：`GET /pb/:key/postback?subid=&status=&tid=` 映射非平台字段 → ct3/幂等字段（`subid`→clickId、`tid`→conversion_id、`payout`→revenue、`status`→enum 映射），列入 M4 待决 #3 |
| `sub_id_N` 全 30 槽 | 本仓目标仅 10 槽 | 至少 5 槽单独筛选；剩余保留详情/导出，实施未完成，见 Issue #276 |
| Keitaro 转化类型 7 种（Lead/Sale/Rejected/Registration/Deposit/Trash/Custom） | conversions.status 归一枚举 | ✅ 采纳（见 5.4 #4）；postback `status` 未知值走「训练映射」对齐 Keitaro status training |

### 5.4 采纳清单执行提示（Keitaro 语义 → 本平台实现约束）
1. **postback 幂等** = Keitaro 的「重复回传不重复计数 & 参数全等时不重发 S2S」：M4 `INSERT ... ON CONFLICT(conversion_id) DO NOTHING`（已在 m2-plan 定）。Keitaro 语义里 postback 二次发送同 subid 不同参数会**覆盖旧转化**——这与我们的幂等相反；**采纳「不覆盖、DO NOTHING」**，必要时记 Issue 区分首次/更新（随 postback 后续迭代）。
2. **归因字段统一枢纽**（Keitaro 用 alias 表 `subid/clickid/type/profit` 等别名）：本平台 M4 落 `affiliate_network → postback_key` + `sub_id` 映射，作为全局别名等价物。
3. **报表维度对齐**：Keitaro Campaign Report 按**转化日期**（非点击日期）——本平台报表默认按点击时间窗，M4 加按转化日期子维度（对应待决 #5）。
4. **status 枚举（用户已核 conversions.status `[未验证]`）**：Keitaro 转化类型 = Lead/Sale/Rejected/Registration/Deposit/Trash/Custom，且 postback `status` 可训练映射非标准值。**采纳映射**：未知 status → 记录 `status_raw` + 归一 `approved/rejected` 两桶（首版窄口）。放宽成：默认 `approved`，`status` 含 rejected/trash/refund 关键字 → `rejected`。

---

## 6. 待决清单（需人工/后续里程碑拍板）

> 收敛状态（2026-11-04）：#1/#2/#4/#6 **已由用户拍板落地**（详见下方「用户拍板回填」）；#3/#5 仍挂后 M。待决仅剩 #3/#5。

| # | 待决事项 | 影响 | 状态 |
|---|---|---|---|
| 1 | admin login 端点的**具体签发流程/路径**（90-PLAN 只声明 JWT，未细规划） | 阻塞 M3 CRUD 鉴权闭环 | ✅ **已交付**：`POST /api/admin/auth/login` + HS256 + `ADMIN_JWT_SECRET`（FE4 2026-11-04）；`GET /api/admin/auth/me` 已于 M4.1 补齐（服务端验签返回 `sub/iat/exp`，用于设置页会话自检） |
| 2 | postback 鉴权：M4 是否升级 **B（每网络独立 key）** | 回传安全 + 租户隔离 | ✅ **2026-12-01 改判**：升级 B（每 Network 密钥）+ 全局密钥灰度下线（原 2026-11-04 结论已取代） |
| 3 | 是否加 **Keitaro postback 兼容别名路径**（让 Keitaro 网络方可直发） | 迁移便利 vs 攻击面扩张 | ⬜ **待决（延 M4）**：现状不加，M4 按需评估 |
| 4 | 十槽保存与至少五槽独立筛选 | 参数血缘、存储容量与筛选正确性 | 范围于 2026-11-11 确认；实施待办 Issue #276，具体布局见 db-plan §2.2 |
| 5 | 报表维度是否补 `landing_clicked_datetime` 等时间子维度（Keitaro Trends 有） | 报表能力 | ⬜ **待决（延 M3.5 完结后/M4）**：加「按转化日期」子维度对齐 Conversion Log |
| 6 | rate-limit 数值定档（postback/login 配额） | 防刷 vs 误伤 | ✅ **已拍板**：先测基线再设限，不硬阻断 |

---

## 7. 验收与度量（planning 阶段：每个规划端点的验收脚本/命令）

> 原则（§12）：规划的功能与脚本一一对应；无脚本不声明完成。以下为**规划期脚本清单**，随各 M 落地实现并入 `ops/scripts/dev/`。

| 接口 | 规划验收脚本/命令 | 断言 |
|---|---|---|
| GET /c/:token | `ops/scripts/dev/hit-click.mjs`（已有） | 302 + `Location` + `Set-Cookie` + 错误率 0 |
| POST /api/postback | `ops/scripts/dev/postback-twice.mjs`（已有） | 好 key→200；坏 key→401；坏 conversionId→400/422；M4 幂等（第 2 次 changes=0）在 vitest mock 层 |
| GET /api/health | `curl /api/health` | 200 + degraded 兜底 |
| GET /api/report | `ops/scripts/dev/ae-report.mjs`（已有） | 真登录/显式 Bearer → 200 + rows>0 + 加权口径 SQL；HTTP `no-store`，不打印业务行 |
| GET /api/report/over | `ops/scripts/dev/ae-dim-report.mjs`（已有） | Bearer → 5 维全 200 + rows>0；HTTP `no-store`；内部缓存命中/miss 断言见 report.test.ts |
| GET /api/report/over?bucket= | `ops/scripts/dev/ae-timeseries.mjs`（G7b） | Bearer → hour/day 各 200 + rows>0 + 行含 bucket；HTTP `no-store` |
| GET /api/stats/summary | `ops/scripts/dev/stats-summary.mjs`（G7） | Bearer → 200 + 7 个有限数值字段齐全；HTTP `no-store`，不打印财务值 |
| GET /api/admin/clicks | `ops/scripts/dev/click-detail.mjs`（G6） | 200 + 白名单字段齐全；次页游标 clickId 不重叠；limit 越界 → 400 |
| GET /api/admin/conversions | `src/routes/conversions.test.ts`（✅ M4.1，真实 SQLite） | 复合游标同毫秒不重不漏；筛选透传；limit 越界/坏 ISO/坏 status → 400；无 token → 401；D1 失败 → 502；`no-store` |
| GET /api/admin/auth/me | `src/routes/auth.test.ts`（✅ M4.1） | 有效 token → 200 + `sub/iat/exp`；缺失/坏 token → 401；`no-store` |
| GET /api/attribution | `ops/scripts/dev/ae-match-click.mjs`（已有） | Bearer → 200 + matched + conversion null/映射；HTTP `no-store`，不打印 clickId/归因行 |
| 运维脚本鉴权与脱敏 | `node --test ops/scripts/dev/admin-session.test.mjs` | 本地 HTTP fixture 实际执行六脚本：真登录、显式 token、缺凭据/坏登录前置失败、拒绝重定向、`no-store` 与输出脱敏；不访问生产 |
| /api/admin/* CRUD | `ops/scripts/dev/admin-crud.mjs`（✅ FE4 已交付） | 7 资源各自 create→read→list→update→delete→再查 404；失败清理已建行 |
| /api/admin/auth | `ops/scripts/dev/admin-auth.mjs`（✅ FE4 已交付） | login→Bearer→受保护 GET 200；坏口令/无 token/伪造 token→401 |
| rate-limit | `src/routes/auth.test.ts`（✅ mock binding）：`limit()` success=false→429 | 429 + `Retry-After`；本地不连远端限流（mock 层测） |
| /api/batch/* | **新增** `ops/scripts/dev/batch-import.mjs`（M4） | imported/skipped/errors 统计 + 整体可重放 |

---

## 8. 迭代日志（≥3 轮 rubric 自评）

> rubric（规划文档适用裁剪）：①完整性 ②Keitaro 对标充分性 ③已成契约一致性 ④可执行性 ⑤可验收性（脚本对应） ⑥合规/安全红线。每项 1-5 分，合计 /30。

### 轮次 1：草稿成型
- 完成：命名空间划分（1.0）、已上线端点契约（1.1-1.2，对照 src/routes 实代码）、admin/batch 预留（1.3-1.4）、统一错误信封（2）、鉴权三方案权衡（3）、限流分层（4）、Keitaro 对标映射+豁免（5）、验收脚本表（7）。
- 扣分点（自检）：
  - ⑤ 可验收性偏低：admin 脚本 3 处是"新增"占位，未给出具体断言粒度 → 需给 schema 校验断言与幂等重放断言细节。
  - ② 对标充分性：Keitaro Click API/Admin API 具体端点格式因不可达只能 [未验证]，需明确**这本身是风险项**（已在 5.3 露风险，但要在 §7 补"兼容适配层复测"备注）。
  - ① 完整性：未覆盖「拿 422 vs 400 语义是否与现有代码 100% 一致」对照检查（postback 现状 400/401/422 已在实码核对，但要写进契约表以免 drift）。
- **轮 1 评分：25/30**（①4 ②4 ③5 ④4 ⑤4 ⑥4）

### 轮次 2：基于自检修订
- 修订：
  - 在 §1.4 补 `POST /api/batch/*`「整体幂等可重放」断言精化：`{ok, imported, skipped, errors[]}` 每个错误带 `rowIndex`，重放幂等。
  - §3.3 补 JWT 发信细节（HS256 载荷字段）+ login 列入待决清单 #1。
  - §2.2 补 422/400 语义 the reason（已加「422 vs 400」说明段）。
  - §7 admin 验收加具体断言：「create 返回 201 + Location；重复 POST 同 id 不创建重复（幂等断言）；delete 幂等 204」。
  - §5.3 补「兼容适配层复测」备注，把 [未验证] 从"静态标注"升级为"动态待办"。
- 扣分点：
  - ③ 一致性（历史规划）：当时仅限制点击 302/postback/鉴权响应；#230 已将 report/stats 的 HTTP 策略收紧为 `no-store`，只保留鉴权后的内部 KV 聚合缓存，现行契约以 §1 为准。
  - ④ 可执行性：rate-limit 数值仍未定（$6 待决 #6），但**不硬阻断**原则已写明（先测基线）——接受。
- **轮 2 评分：27/30**（①5 ②4.5 ③5 ④4 ⑤5 ⑥4）

### 轮次 3：终稿一致性复核
- 复核项：
  - 已上线端点契约逐一对齐 `src/routes/*.ts` 实码（health/click/postback/report/attribution 全部 Read 核对）——状态码、请求路径、幂等、缓存红线与代码一致，无 drift。
  - AE 列契约（§5.2 映射）对照 `src/lib/ae.ts` + report.ts DIM_COL——9 维白名单、b13+ 预留、d2/d3 恒 0，一致。
  - 红线复核：**无「缓存点击 302/postback/鉴权」**；ct3 只携引用不携 URL；无 D1 写/无资源变更——本轮纯规划，合规。
  - 待决清单 6 项收敛，均挂后续 M 或需用户拍板，无悬空依赖。
- 收尾：§6 待决 #1/#2 与 §3 鉴权设计一致；标注 DB 规划（AE/D1 字段 + 建表）由**并行 fork** 负责（本档只锁 API 层）。
- **轮 3 评分：29/30**（①5 ②5 ③5 ④5 ⑤5 ⑥4，6 分扣在 rate-limit 数值待基线 + sub_id 槽按需）

### 轮次 4：官方文档实测核证回填（2026-11-04）
- **触发**：用户要求「尝试 CDP 浏览器或本地代理访问 docs.keitaro.io」。经本地代理 `127.0.0.1:7897` 直抓文档站成功——原 `[未验证]` 局限解除。
- **核证落点（对照官方原文）**：
  - Click API：`/click_api/v3?token=<campaign_token>&log=&info=`；401=token 无效/未找到、409=功能关闭；`info` 含 `sub_id/campaign_id/stream_id/landing_id/offer_id[]/uniqueness/is_bot`。
  - Admin API：`/admin_api/v1/<res>` GET/POST/PUT/DELETE + `Api-Key:<key>`（或 `Authorization: Bearer`）；面板所有请求都走它 + `?batch`/`?bulk` 合并。
  - Postback：`/postback-key/postback?subid=&status=&tid=&payout=&cost=&currency=&sub_id_1..30=&return=`；`subid`+`status` 必填；重复 subid 不同参数会**覆盖旧转化**（与我们的 DO NOTHING 幂等相反 → 采纳「不覆盖、记 Issue 区分」）。
  - 转化类型：Lead/Sale/Rejected/Registration/Deposit/Trash/Custom；postback status 可「训练映射」非标准值。
  - 报表：Conversion Log 按**转化日期**建（点击日期为展示另针）。
- **历史修订说明**：当时更新了 API 对标与 Sub ID 范围；Sub ID 物理列映射有误，2026-11-11 已撤销。当前契约以 db-plan §2.2 / Issue #276 为准，不能据旧自评分宣称实现完成。
- **轮 4 评分：29→30/30**（② 对标充分性随文档实测满档；sub_id 与 status 两项「按需/记录在案」从纯扣分转为显式执行模式，不再悬空）。

> 收敛记录：25 → 27 → 29 → **30**（+5）。唯一剩余 gap（rate-limit 具体数值）依赖真实流量基线，属**测量前置**而非未决——已按用户拍板「先测基线再设限，不硬阻断」收口，轮次终止。

### 用户拍板回填（2026-11-04）

**已定（写入契约，从待决收敛）：**
- #2 postback 鉴权：**2026-12-01 改判为每 Network 密钥 + 全局密钥灰度下线**（#666 A2；以下为 2026-11-04 历史结论，已被取代）：维持共享 `POSTBACK_KEY`（不升级每网络 key）。M4 数据面仍推进 `affiliate_network` 关系（供来源维度），但**鉴权继续共享单一 key**——多网络隔离以报表/来源区分 + postback 幂等兜底，不引入每网络 key 维护成本。
- #4 Sub ID：历史范围记录已由 2026-11-11 十槽/至少五槽可筛选契约替代；运行时未完成，跟踪 Issue #276。
- #6 rate-limit：**先测基线再设限，不硬阻断**。真实流量基线未定前不设数值；基线测到后按 hit-click 实测档位设。

**其余按建议实施（合同）：**
- #1 admin login → 落 `/api/admin/auth/login` (POST) + `/api/admin/auth/me`，JWT HS256、`ADMIN_JWT_SECRET`。
- #3 Keitaro postback 兼容别名 → 现状**不加**；M4 若需网络方直发再评估（`GET /pb/:key/postback?subid=&status=&tid=`，映射见 §5.4）。
- #5 时间子维度（按转化日期）→ M3.5 完结后评估；M4 报表加「按转化日期」子维度（对齐 Keitaro Conversion Log 语义）。

---

## 附：本节与并行子代理的边界

- 本 API 规划 fork 只锁**接口层**（端点/错误/鉴权/限流/对标映射/验收脚本）。
- **数据库 AE/D1 字段 + 建表规划**（AE 40 列契约扩展预研、D1 `campaigns/flows/offers/landings/sources/networks/domains` 建表、`conversions` M4、`conversion_attribution`、JWT users 表）由并行后台 fork 产出，完成后并入 90-PLAN 附录。
