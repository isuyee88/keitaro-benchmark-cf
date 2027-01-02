import type {
  D1Database,
  KVNamespace,
  AnalyticsEngineDataset,
  AnalyticsSQLBinding,
  WorkerVersionMetadata,
  DurableObjectNamespace,
  RateLimit,
  Fetcher,
  R2Bucket,
  Queue,
} from "@cloudflare/workers-types";
import type { FlagshipBindingLike } from "./core/click-kernel/flags";

// 业务侧 M1 预留：冻结 token 载荷字段名（M2 起使用，勿改）
// ct3 token 只携带 offerId 等引用，不携带 destination。
// 新增/重排字段须走 migrate（token 版本号），勿直接改键——见 docs/90-PLAN.md §4.3。
export interface Ct3TokenPayload {
  clickId: string;
  campaignId: string;
  offerId: string;
  flowId: string;
  landingId: string;
  variant: string;
  sourceId?: string; // 签发时绑定的流量源（可选）；点击时查询参数优先，见 click.ts
  issuedAt: string; // ISO8601
  /** Runtime-issued tokens keep actual destination attribution immutable at postback. */
  attributionLocked?: boolean;
}

// Env 冻结：M1 骨架期先预留 KV binding 名（本地 mock 空实现即可）。
// 真正的 D1/AE/DO/KV binding 在 M2-M4 逐步挂上。
// M2 起：AE/DO/KV/secrets 由 wrangler.jsonc 声明，`wrangler types` 再生 __BaseEnv_Env。
// 手写类型只在这里（@generated worker-configuration.d.ts 禁手改）。
export interface Env {
  // Cloudflare bindings（wrangler.jsonc 声明；运行时由 __BaseEnv_Env 提供）
  DB: D1Database;
  /** 静态资产 binding：run_worker_first=true 后由 Worker 显式服务 SPA 与 assets（#147 Host 策略必需）。 */
  ASSETS?: Fetcher;
  /** #1899 Stage 2 Worker A → Worker B (keitaro-benchmark-admin) Service Binding，转发管理端/报表/SPA 请求。 */
  ADMIN_WORKER?: Fetcher;
  DOMAIN_CONFIG_CACHE: KVNamespace;
  /** #953 指标告警：飞书 webhook（可变 var/secret；未设置则告警 cron 为 no-op）。 */
  FEISHU_WEBHOOK_URL?: string;
  LANDING_PAGE_CACHE: KVNamespace;
  LANDING_MEDIA?: R2Bucket;
  LIVECFG_R2_US?: R2Bucket;
  LIVECFG_R2_EU?: R2Bucket;
  LIVECFG_R2_AP?: R2Bucket;
  /** Geo & IP DBs：最新原始文件（ipdb:raw:<id>）与运行锁（ipdb:lock）。 */
  IP_DB_CACHE: KVNamespace;
  CLICK_AE: AnalyticsEngineDataset;
  PROGRESSION_AE: AnalyticsEngineDataset; // #246: isolated foundation, no production producer
  CACHE_AE: AnalyticsEngineDataset; // #933 命中率持久化：独立数据集（keitaro_cache_events）
  RUM_AE: AnalyticsEngineDataset; // #1195 真实用户测量（CWV）：独立数据集（keitaro_rum_events）
  /** #1195 D9 F3：RUM 管理端概览默认窗口小时数（默认 24，允许 1..720；非法回落默认）。 */
  RUM_SUMMARY_WINDOW_HOURS?: string;
  ANALYTICS_SQL: AnalyticsSQLBinding;
  CF_VERSION_METADATA: WorkerVersionMetadata;
  UNIQUE_DO: DurableObjectNamespace;
  CLICK_CONTEXT_DO: DurableObjectNamespace;
  GLOBAL_UNIQUE_DO: DurableObjectNamespace; // 三层 global 层（#347 Phase 2）：身份哈希 N=16 分片（GlobalUniqueShard）
  /** #perf 诊断开关：把点击热路径的分阶段耗时写进 Workers 日志（默认关闭）。 */
  CLICK_TIMING_LOG?: string;
  /** 点击热路径 D1 读模式：默认 replica（就近副本）；设为 primary 回退强一致主库读。 */
  CLICK_READ_MODE?: string;
  /** 管理端实体列表 D1 读模式：默认 replica（就近副本）；primary 回退强一致主库。 */
  ADMIN_READ_MODE?: string;
  /** #379：live-config 边缘缓存 TTL 秒数（默认 300，封顶 86400）；设 0/负/非法 → 回落默认。
   * #719 配置单一化：容量判定缓存（offer-capacity-cache.ts）与路由配置/Landing HTML 缓存
   * （live-config-cache.ts）共用同一个值，不再各自维护独立的 TTL 开关。 */
  CLICK_CONFIG_CACHE_TTL?: string;
  /** Flagship 运行时调参聚合 flag 键名（默认 `runtime-tunables`）；改 Dashboard 值即可调 TTL，无需重部署。 */
  RUNTIME_TUNABLES_FLAG_KEY?: string;
  /** Flagship click-kernel 聚合 flag 键名（默认 `click-kernel-routing`）。 */
  CLICK_KERNEL_FLAG_KEY?: string;
  /** 可调运行时参数（可在 Cloudflare Workers 控制台直接修改，非法/缺失回落默认值）： */
  CONFIG_SELECTOR_MEMO_MS?: string; // 版本/代次选择器 memo 重读间隔 ms（默认 5000）
  /** 选择器（version/epoch）SWR 宽限期秒数：默认 30，允许 0..300；0=关闭即严格同步回源（一键回滚）。 */
  CONFIG_SELECTOR_SWR_SEC?: string;
  /** 点击热路径 colo-local L1 快照开关：默认 on；off/0/false 回退权威路径（零陈旧窗口一键回滚）。 */
  CLICK_CONFIG_L1_SNAPSHOT?: string;
  /** L1 快照条目 TTL 秒数（默认 3600，允许 5..86400）；仅作无后续点击 colo 的兜底上界。 */
  CLICK_CONFIG_L1_TTL_SEC?: string;
  /** live-config / Landing 内容键 KV 读的边缘缓存 TTL 秒数（默认 3600，允许 30..86400）。 */
  CLICK_CONFIG_KV_CACHE_TTL_SEC?: string;
  /** 独立 R2 Smart Tiered Cache 快照域名（如 https://cfg.isuyee.com；设 off 或留空禁用，禁止与 TRACKER_ORIGIN 同域）。 */
  LIVECFG_TIERED_ORIGIN?: string;
  /** 三区就近 R2 Upper Tier 域名（WNAM / WEUR / APAC），按 `request.cf.continent` 路由。 */
  LIVECFG_TIERED_ORIGIN_US?: string;
  LIVECFG_TIERED_ORIGIN_EU?: string;
  LIVECFG_TIERED_ORIGIN_AP?: string;
  /** Cloudflare Zone ID（显式配置以避免冷 isolate 每次 purge 多一次 /zones 查询）。 */
  CF_ZONE_ID?: string;
  /** 选择器（version/epoch）KV 读的边缘缓存 TTL 秒数：默认 0=不启用（保持 5s 传播）；30..300 启用。 */
  CONFIG_SELECTOR_EDGE_TTL_SEC?: string;
  /** Cron live-config 定时预热开关：默认 on；off/0/false 停止定时预热（保存时预热仍生效）。 */
  CONFIG_PREWARM_ENABLED?: string;
  /** Cron 每轮预热的 active campaign 数量上限（默认 50，允许 1..500）。 */
  CONFIG_PREWARM_MAX_CAMPAIGNS?: string;
  /** Cron 预热活跃窗口（小时）：默认 24，允许 0..720；0=全量 active，>0 时优先预热最近 N 小时有流量或最近更新的 active campaign。 */
  CONFIG_PREWARM_ACTIVE_WINDOW_HOURS?: string;
  /** Cron 转化维度 AE 兜底回填执行间隔（分钟）：默认 5，允许 0..60；0=关闭，1=每次执行，>1 按 UTC 分钟槽门控。 */
  BACKFILL_CONVERSION_INTERVAL_MIN?: string;
  REPORT_CACHE_TTL?: string; // 报表即时缓存秒数（默认 120）
  STATS_CACHE_TTL?: string; // 统计概览缓存秒数（默认 60）
  RANGE_LIVE_CACHE_TTL?: string; // 含今天实时段范围报表缓存秒数（默认 300）
  RANGE_HISTORICAL_CACHE_TTL?: string; // 纯历史范围报表长缓存秒数（默认 3600）
  REPORT_CACHE_BUCKET_SEC?: string; // 报表缓存键时间分桶秒数（默认 60）
  NOTIFICATIONS_CACHE_TTL?: string; // 通知中心边缘缓存秒数（默认 30）
  /** #D-C 首批环境变量化：Flow 点击计数缓存 TTL（ms，默认 5000）。 */
  FLOW_CLICK_COUNT_TTL_MS?: string;
  /** #D-C / #1187：IP 声誉代际指针缓存 TTL（秒，默认 86400 = 24 小时，允许 5..604800；未设时兼容读取 IPDB_GENERATION_TTL_MS/1000）。 */
  IPDB_GENERATION_TTL_SEC?: string;
  /** @deprecated 兼容旧毫秒变量，优先使用 IPDB_GENERATION_TTL_SEC。 */
  IPDB_GENERATION_TTL_MS?: string;
  /** #D-C / #1187：IP 声誉 ASN/运营商缺失重查间隔（秒，默认 15，允许 1..86400；未设时兼容读取 IPDB_ASN_MISSING_TTL_MS/1000）。 */
  IPDB_ASN_MISSING_TTL_SEC?: string;
  /** @deprecated 兼容旧毫秒变量，优先使用 IPDB_ASN_MISSING_TTL_SEC。 */
  IPDB_ASN_MISSING_TTL_MS?: string;
  /** #1187：IP 声誉分桶 Cache API 边缘缓存 TTL（秒，默认 86400 = 24 小时，允许 60..604800）。 */
  IPDB_BUCKET_CACHE_TTL_SEC?: string;
  /** #IPDB-Flat / #IP-Rep-Opt：IPDB 读取主路：flat（扁平快照，默认；未命中回退 D1→KV）| d1 | kv。 */
  CLICK_IPDB_READ_MODE?: string;
  /** #1899 扁平快照格式偏好：bin（默认，v4 二进制优先、缺键回退 v3 JSON）| json（一键回退旧路径）。 */
  IPDB_FLAT_FORMAT?: string;
  /** 周更重建闸门（小时，默认 168=7 天；meta 缺失或超窗才重建；手动重建不受限）。 */
  IPDB_REBUILD_INTERVAL_HOURS?: string;
  /** 扁平快照 L0 isolate memo TTL（秒，默认 3600）。 */
  IPDB_FLAT_L0_TTL_SEC?: string;
  /** 扁平快照 L0 SWR 窗口（秒，默认 604800=7 天；过期先回旧值后台刷新）。 */
  IPDB_FLAT_L0_SWR_SEC?: string;
  /** 扁平快照 Workers Caching max-age（秒，默认 86400=24 小时）。 */
  IPDB_FLAT_CACHE_MAX_AGE_SEC?: string;
  /** 扁平快照 Workers Caching stale-while-revalidate 窗口（秒，默认 604800=7 天）。 */
  IPDB_FLAT_CACHE_SWR_SEC?: string;
  /** #D-C：慢请求日志阈值（ms，默认 1000，允许 100..10000）。 */
  SLOW_REQUEST_LOG_MS?: string;
  /** #D-C：已封口历史点击列表缓存 TTL（秒，默认 3600，允许 60..86400）。 */
  CLOSED_CLICKS_CACHE_TTL?: string;
  ROLLUP_FRESHNESS_SLO_HOURS?: string; // Rollup 新鲜度 SLO 阈值小时数（默认 3）
  ROLLUP_LOOKBACK_HOURS?: string; // Cron Rollup 每次回看重算小时数（默认 3）
  /** #1196 SLO：302 首跳 P95 阈值（ms，默认 200，允许 50..5000）。 */
  SLO_CLICK_P95_MS?: string;
  /** #1196 SLO：缓存命中率目标（%，默认 99.5，允许 0..100；保留小数精度）。 */
  SLO_CACHE_HIT_PCT?: string;
  /** #1196 SLO：Rollup 新鲜度阈值（ms，默认 3h=10800000，允许 60s..90 天）。 */
  SLO_ROLLUP_FRESHNESS_MS?: string;
  /** #1191 D5：高增长 D1 表保留审计天数覆盖（默认 30/90/180/365，允许 1..3650）。 */
  RETENTION_ADMIN_LOGS_DAYS?: string;
  RETENTION_CONTEXT_DAYS?: string;
  RETENTION_STATUS_HISTORY_DAYS?: string;
  RETENTION_ROLLUP_DAYS?: string;
  CRON_TASK_TIMEOUT_MS?: string; // Cron 单子任务超时隔离毫秒数（默认 20000）
  CAPACITY_HIGH_WATERMARK_TTL_SEC?: string; // Offer 容量用量 ≥90% 时动态收窄的缓存 TTL 秒数（默认 15）
  FLOW_CAP_EXHAUSTED_MEMO_MS?: string; // Flow limit_clicks 已满 isolate 熔断缓存毫秒数（默认 5000，0=关闭）
  FLOW_CAP_FAIL_CLOSED?: string; // Flow limit_clicks DO 异常时是否强制 fail-closed（on/1/true 开启）
  OFFER_CAPACITY_CACHE_TTL_SEC?: string; // Offer 容量缓存独立 TTL（秒，5..300；未设时回退 CLICK_CONFIG_CACHE_TTL）
  CLICK_RAW_CONTEXT_MODE?: string; // 7 天 ClickContextShard 诊断原始上下文采集模式：on（默认）|sample（10%）|off
  GLOBAL_UNIQUE_DO_MODE?: string; // 全局唯一性 DO 开关：on（默认）|off（禁用跨区 GLOBAL_UNIQUE_DO RPC）
  /** #1033 一键回滚开关：设为 exact 时强制所有点击走 exact 档；未设/auto 按 Campaign state_policy 派生。 */
  CLICK_STATE_MODE?: string;
  /** #perf 容量判定边缘缓存开关：默认开；设为 off/0/false 立即回退逐击 D1（一键回滚）。 */
  CLICK_CAP_CACHE?: string;
  /**
   * #974 S1 D1 用量归因开关（secret）：未设置 → 归因完全关闭；
   * 设置后仅当请求头 `x-d1-usage` 与本值完全相同才包装 DB 绑定并回 `x-d1-usage` 响应头。
   */
  D1_USAGE_TOKEN?: string;
  /** #446：Bot 强制判定 kill switch。设为 off 时无视设置里的 enforce 档，立即回到影子期。 */
  BOT_ENFORCEMENT?: string;
  /** bot_enforce 冷 colo IPDB 同步等待预算（ms，默认 0=strict；允许 0..1000）。Flagship `botIpdbSyncBudgetMs` 优先。 */
  BOT_IPDB_SYNC_BUDGET_MS?: string;
  /** #445：配置缓存失效策略。默认 targeted（只清受影响 Campaign）；设为 global 回退全局版本 bump。 */
  CLICK_CACHE_INVALIDATION?: string;
  /** #455：访客级 DO 分片作用域。默认 colo（唯一性/绑定留在入口 colo，避免跨洲往返）；
   * 设为 global 退回按 campaignId 单点命名（跨 colo 重复率异常时的回滚开关）。 */
  UNIQUE_SCOPE?: string;
  CLICK_CONTEXT_CLEANUP_ENABLED?: string;
  /** 出站 subid 模式：默认 short（26 位 Crockford Base32 点击引用）；设为 ct3 回退旧 526 字符 token。 */
  OUTBOUND_SUBID_MODE?: string;
  /** 出站归因写入模式：defer（默认，acquireClickAttributionStub + putAttribution 全放 waitUntil 异步）；sync = 先在响应路径 acquire stub 再 defer 写入。 */
  OUTBOUND_ATTRIBUTION_MODE?: string;
  /** #UnifiedClickId：点击身份格式。默认 uuid（crypto.randomUUID 现状）；设为 unified 启用点分两段统一 ID
   * （Click ID == 出站 SubID == 回传标识，≤32，见 shared/click-id.ts）。回传解析四种格式始终在线。 */
  CLICK_ID_FORMAT?: string;
  /** #1190 D4：Flow `match: "regex"` kill-switch；默认开启，设为 off/false/0 立即阻断正则评估。 */
  FLOW_REGEX_ENABLED?: string;
  // 4.x rate-limit binding（wrangler.jsonc ratelimits；只写/敏感端点）
  POSTBACK_RATE_LIMITER: RateLimit;
  ADMIN_RATE_LIMITER: RateLimit; // /api/admin/auth/login 防爆破
  RUM_RATE_LIMITER?: RateLimit; // #1195 /api/rum 低流量限流（宽松阈值）
  ADMIN_WRITE_RATE_LIMITER?: RateLimit; // #1607 /api/admin/* 写面限流（POST/PUT/PATCH/DELETE）
  // 管理侧鉴权（secrets：本地 .dev.vars / 生产 wrangler secret）
  ADMIN_USERNAME: string;
  ADMIN_PASSWORD: string;
  ADMIN_JWT_SECRET: string;
  // 普通 vars + secrets（.dev.vars 本地 / wrangler secret M4 生产）
  ENVIRONMENT: string;
  TRACKER_ORIGIN?: string;
  LANDING_DELIVERY_PUBLISHER?: string;
  CLICK_TOKEN_SECRET: string;
  CLICK_TOKEN_SECRET_PREVIOUS: string;
  /** Shared AES-256-GCM secret (>=32 chars) for cross-plane __trk_vh visitor history cookie. */
  VISITOR_COOKIE_SECRET?: string;
  /** Previous AES-256-GCM secret for zero-downtime __trk_vh key rotation. */
  VISITOR_COOKIE_SECRET_PREVIOUS?: string;
  POSTBACK_KEY: string;
  // #666 A2：全局 POSTBACK_KEY 灰度开关 allow（默认）|warn（放行并告警）|deny（拒绝）；每 Network 密钥不受影响。
  POSTBACK_GLOBAL_KEY_MODE?: string;
  /** #1188 F11：可选入站 postback IP/CIDR 白名单（逗号或换行分隔，缺省不启用）。 */
  POSTBACK_ALLOWED_CIDRS?: string;
  /** #1188 F11：可选入站 postback HMAC-SHA256 验签密钥（缺省不启用；支持 x-postback-signature 或 ?sig=）。 */
  POSTBACK_HMAC_SECRET?: string;
  /** #1188 P0-1：缺 status / 未训练 status 的处理模式。
   * 缺省 ignore（Keitaro 语义：忽略请求 + admin_logs 记日志，不写 approved sale）；
   * warn = 同样不入账，但额外打结构化告警（灰度观测）；allow = 旧行为（缺 status → sale），一键回滚。 */
  POSTBACK_STATUS_MODE?: string;
  /** #985 飞书交互回调独立签名密钥（不得复用 ADMIN_JWT_SECRET）。 */
  FEISHU_CALLBACK_SECRET?: string;
  /** #1554 前端行为遥测队列（未绑定时 /t/e 自动降级 waitUntil 直写 D1）。 */
  PLACEMENT_TELEMETRY_QUEUE?: Queue<unknown>;
  /** #1780 DO-RM-2a：回传异步延迟入库队列（未绑定或 POSTBACK_INGEST_MODE!=queue 时回退同步路径）。 */
  POSTBACK_QUEUE?: Queue<unknown>;
  /** #1780 DO-RM-2a：回传入库模式，sync（默认）| queue（投递 POSTBACK_QUEUE 秒回 200）。 */
  POSTBACK_INGEST_MODE?: string;
  /** #1780 DO-RM-2a：队列投递延迟秒数（默认 10，允许 0..60；等待 AE 写入可见）。 */
  POSTBACK_INGEST_DELAY_SEC?: string;
  /** #1780 DO-RM-3：流量配额检查后端，do（默认）| d1_lease（D1 条件原子租约 + 内存池）。 */
  FLOW_CAP_BACKEND?: string;
  /** #1554 /t/e 行为上报 HMAC-SHA256 独立签名密钥（未设置时回落 ADMIN_JWT_SECRET）。 */
  TELEMETRY_SIGNING_SECRET?: string;
  /** #1188 F3：可选环境变量汇率覆盖（JSON 对象，如 {"EUR->USD":1.1}）。 */
  FX_RATES_JSON?: string;
  /** #1188 F2：是否允许缺省 tid（默认 false 保持原有 400 校验；设为 true/1/on 时按 subid+status 派生稳定键）。 */
  POSTBACK_OPTIONAL_TID?: string;
  /** #1198 P0-6：IP 哈希模式（privacy.ipMode="hash"）专用 HMAC pepper；未配置时优先使用 CLICK_TOKEN_SECRET。 */
  IP_HASH_PEPPER?: string;
  /** #1192 F6：第三方连接器凭据保险库独立主密钥（优先使用，未配置时向后兼容回退 ADMIN_JWT_SECRET）。 */
  CONNECTOR_VAULT_KEY?: string;
  /** #1192 F6：第三方连接器凭据保险库上一代主密钥（用于双密钥平滑轮换解密）。 */
  CONNECTOR_VAULT_KEY_PREVIOUS?: string;
  /** #881 Phase 3：管理端边缘首屏预注入回退开关。默认开；设为 false/0/off 关闭内联 window.__DSH_INITIAL__。 */
  EDGE_FP_INJECTION?: string;
  /** Phase 3 点击热路径换核模式：off（默认）| shadow（0 副作用异步影子对比）| canary（灰度）。 */
  CLICK_KERNEL_MODE?: string;
  /** Phase 3 灰度 Campaign ID 逗号分隔白名单（如 "camp-1,camp-2" 或 "*"）。 */
  CLICK_KERNEL_CANARY_CAMPAIGNS?: string;
  /** Phase 3 紧急熔断 Offer ID 逗号分隔列表（命中即 fail-closed 404）。 */
  CLICK_KERNEL_BLOCKED_OFFERS?: string;
  /** #1746 C2-5：启用统一 postback_outbox 出站承载 CAPI（1/true/on 切换，停用旧 capi_config 游标轮询）。 */
  CAPI_USE_UNIFIED_OUTBOX?: string;
  /** #1947 Phase 1：单行编译快照读取源，kv（默认）| d1_replica（Cache API + D1 全球读副本），可一键回退。 */
  BUNDLE_READ_SOURCE?: string;
  /** #1947 Phase 2：Zero-DO 点击热路径总开关（off=默认，on=跳过 UNIQUE_DO/GLOBAL_UNIQUE_DO/CLICK_CONTEXT_DO，纯 Cookie + D1 租约）。 */
  ZERO_DO_HOT_PATH?: string;
  /** Cloudflare Flagship (`cf-track`) binding — 秒级全球灰度与 A/B Test 分桶切换。 */
  FLAGS?: FlagshipBindingLike;
}
