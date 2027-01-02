// sqlite-d1.ts —— 仅测试用：用 Node 24 内置 node:sqlite 承载真实 D1 语义。
// 目的：CRUD 的 SQL（INSERT/UPDATE/DELETE/UNIQUE 约束）在真实 SQLite 上验证，
// 不用手写 SQL 解析假 DB；migration 文件原样执行，顺带验证建表脚本。
// 生产代码不 import 本文件。

// @ts-ignore Worker typecheck excludes Node types; browser integration tests include them.
const { DatabaseSync } = await import("node:sqlite");
// @ts-ignore Same helper is typechecked in both Worker and browser test projects.
const { readFileSync } = await import("node:fs");

const MIGRATIONS = [
  "0000_init.sql",
  "0001_meta_evolve.sql",
  "0002_conversions.sql",
  "0003_objects.sql",
  "0004_indexes.sql",
  "0005_click_stats.sql",
  "0006_schema_version.sql",
  "0007_settings.sql",
  "0008_conversion_currency.sql",
  "0009_campaign_default_source.sql",
  "0010_flow_state.sql",
  "0011_flow_filters.sql",
  "0012_conversion_type.sql",
  "0013_campaign_lists.sql",
  "0014_archive.sql",
  "0015_exported_reports.sql",
  "0016_object_editor_fields.sql",
  "0017_source_status.sql",
  "0018_groups.sql",
  "0019_settings_audit.sql",
  "0020_int_ids.sql",
  "0021_campaign_code_settings.sql",
  // #60/#78 收缩段：链尾接全后终态 = INTEGER 主键活表（与原 0020 DROP 版终态等价，
  // 存量测试不需要改动）；0022 含 RENAME 仅可人工 apply（runbook cicd.md §5），
  // 但单测/新库建链必须包含——否则活表停留在 TEXT 主键 expand 态，对象创建走 NULL-id 路径。
  "0022_int_ids_swap.sql",
  "0023_domain_health.sql",
  "0024_flow_forced.sql",
  "0025_flow_schema_rows.sql",
  "0026_flow_direct_url.sql",
  "0027_flow_action.sql",
  "0028_monitoring_tasks.sql",
  "0029_schema_alignment.sql",
  "0030_flow_offer_selection.sql",
  "0031_admin_logs.sql",
  "0032_postback_outbox.sql",
  "0033_flow_independent_drafts.sql",
  "0034_progression_rollup_snapshots.sql",
  "0035_flow_favourites.sql",
  "0036_runtime_generations.sql",
  "0037_monitoring_execution.sql",
  "0038_flow_runtime_mutations.sql",
  "0039_flow_campaign_publications.sql",
  "0040_inbound_parameters.sql",
  "0041_flow_click_ledger.sql",
  "0042_runtime_versions.sql",
  "0043_conversion_capacity.sql",
  "0044_progression_capture_authority.sql",
  "0045_campaign_click_api.sql",
  "0046_conversion_click_context.sql",
  "0047_source_s2s_statuses.sql",
  "0048_flow_creation_receipts.sql",
  "0049_landing_delivery_versions.sql",
  "0050_progression_delivery_epoch_boundaries.sql",
  "0051_landing_publication_guard_snapshots.sql",
  // #348：S2S 状态字典列（{status:mapping} 映射来源），expand-only ADD COLUMN。
  "0052_source_s2s_status_mapping.sql",
  // #147/#303：Domains Cloudflare 附挂状态机列（expand-only ADD COLUMN）。
  "0053_domain_cloudflare.sql",
  // #135：成本回写账本（expand-only 新表；幂等键=basis_fingerprint，与 cost-writeback 指纹契约一致）。
  "0054_cost_writeback_ledger.sql",
  // #294 L14：Landing Action 子类型列（expand-only ADD COLUMN）。
  "0055_landing_action.sql",
  // #379：每 Offer 一行物化容量计数（expand-only 新表，点击热路径 O(1) 读）。
  "0056_offer_capacity_counters.sql",
  "0057_users_roles.sql",
  "0058_offers_url_not_unique.sql",
  // #436：Domains 元数据列——registrar/dns/ssl/代理/错误/下一次检查（expand-only ADD COLUMN）。
  "0059_domain_metadata.sql",
  "0060_domain_nameservers.sql",
  "0061_flow_custom_bot_ua.sql",
  // Geo & IP DBs：抓取状态表（expand-only 新表；锁在 KV）。
  "0062_ip_db_state.sql",
  "0063_campaign_flows.sql",
  "0064_conversion_status_history.sql",
  "0065_users_token_version.sql",
  // #666 A2：每 Network 回传密钥摘要列（expand-only ADD COLUMN + 唯一索引）。
  "0066_network_postback_key.sql",
  // #929/#953：alarm_rules 表（0067/0069 的 archived_at 前缀索引会让空库 SQLite 优化器放弃 idx_*_created，
  // 已有 indexes.test.ts 守卫，故测试库仅加载 0068 建表迁移）。
  "0068_alarm_rules.sql",
  "0070_sync_jobs_and_proposals.sql",
  "0071_zone_conv_rollup.sql",
  "0072_connector_credentials.sql",
  "0073_campaign_state_policy.sql",
  "0074_admin_read_amp_indexes.sql",
  "0075_landing_domain_alias.sql",
  "0076_landing_routing_rules.sql",
  "0077_conversion_dimensions.sql",
  "0078_source_s2s_min_payout.sql",
  "0079_conversion_backfill_state.sql",
  "0080_offer_status_source.sql",
  "0081_fx_rates_and_tid_scope.sql",
  "0082_external_api_keys.sql",
  "0083_v2_three_plane_foundation.sql",
  "0084_ip_index_d1.sql",
  "0085_rum_vitals_hourly.sql",
  "0086_landing_modular_content.sql",
  "0087_landing_templates.sql",
  // #1193 F11：CPV 成本账本（expand-only 新表；cpv 写 v2，其余仍写 0054 原表，读路径 UNION）。
  "0088_cost_ledger_v2.sql",
  "0089_offer_metadata_and_probe.sql",
  "0090_campaign_offer_pool.sql",
  "0091_landing_gate_policy.sql",
  "0092_network_sync_config.sql",
  // #1185：retention_runs 审计表 + conversion_click_context(captured_at) 清理索引（expand-only）。
  "0093_retention_purge.sql",
  // #1185 D4 F4：alarm_rules 作用域列（scope_type/campaign_id/offer_id）+ 作用域索引 + 默认规则 seed。
  "0094_alarm_rules_scope.sql",
  // #1554：媒体位行为遥测、去重索引、止损规则与审计日志表（expand-only）。
  "0095_placement_telemetry_and_rules.sql",
  // #1689 Phase 2 P1：小时粒度滚动时间窗表与 L3 转化延迟缓冲列（expand-only）。
  "0096_placement_stats_hourly.sql",
  // #1198 D12 F9：exported_reports 创建者归属列与索引（expand-only）。
  "0097_exported_reports_created_by.sql",
  // #1780 DO-RM-3 Slice 4d：flow_cap_leases D1 配额租约表与过期清理索引（expand-only）。
  "0098_flow_cap_leases.sql",
  // #1746 C1-6：cost_writeback 原子幂等运行记录表（expand-only）。
  "0099_cost_writeback_runs.sql",
  // #1746 C2-5：postback_outbox 扩展多渠道出站列（s2s / fb_capi / tiktok_events / ga4_mp），expand-only。
  "0100_postback_outbox_channel.sql",
  // 解除 placement_stop_loss_rules.platform 旧 CHECK 约束对 oddbytes / trillion 等新平台的阻断（expand-only）。
  "0101_placement_rule_platform_ext.sql",
  // 落地页行为遥测扩展列：平均滚动深度与缩放行为（expand-only）。
  "0102_placement_behavior_scroll_zoom.sql",
  // #1947 Phase 1：D1 全球读副本单行编译快照表（expand-only）。
  "0103_campaign_bundles.sql",
  // #1955 Phase 3：Pay-Per-Call CSR 异步 DNI 号码租约池（expand-only）。
  "0104_phone_pool.sql",
];

interface SqliteStatement {
  all(...params: unknown[]): Record<string, unknown>[];
  get(...params: unknown[]): Record<string, unknown> | undefined;
  run(...params: unknown[]): { changes: number | bigint; lastInsertRowid: number | bigint };
}

interface SqliteDb {
  exec(sql: string): void;
  prepare(sql: string): SqliteStatement;
  close(): void;
}

class TestStatement {
  constructor(
    private readonly db: SqliteDb,
    private readonly sql: string,
    private readonly params: unknown[] = [],
  ) {}

  bind(...params: unknown[]): TestStatement {
    return new TestStatement(this.db, this.sql, params);
  }

  async all(): Promise<{ results: Record<string, unknown>[]; success: true; meta: Record<string, unknown> }> {
    return { results: this.db.prepare(this.sql).all(...this.params), success: true, meta: {} };
  }

  async first(): Promise<Record<string, unknown> | null> {
    return this.db.prepare(this.sql).get(...this.params) ?? null;
  }

  async run(): Promise<{ success: true; meta: { changes: number; last_row_id: number } }> {
    const r = this.db.prepare(this.sql).run(...this.params);
    return { success: true, meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } };
  }

  isSelect(): boolean {
    return /^\s*(?:SELECT|WITH)\b/i.test(this.sql);
  }
}

/** 建一个已跑完全部 migration 的内存库；接口形状只覆盖 CRUD 路由用到的 D1 子集。 */
export async function createTestD1(): Promise<any> {
  const db: SqliteDb = new DatabaseSync(":memory:");
  for (const file of MIGRATIONS) db.exec(readFileSync(`migrations/${file}`, "utf8"));
  return {
    prepare: (sql: string) => new TestStatement(db, sql),
    /** D1 batch 语义近似：顺序执行；用 BEGIN/COMMIT 包住，失败回滚（不支持嵌套事务）。 */
    batch: async (stmts: TestStatement[]) => {
      db.exec("BEGIN");
      try {
        const out: unknown[] = [];
        for (const s of stmts) {
          out.push(typeof s.isSelect === "function" && s.isSelect() ? await s.all() : await s.run());
        }
        db.exec("COMMIT");
        return out;
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
    },
    exec: (sql: string) => db.exec(sql),
    close: () => db.close(),
    /** 仅测试用：EXPLAIN QUERY PLAN / 物理表检查需要直连原生 SQLite。 */
    raw: db,
  };
}
