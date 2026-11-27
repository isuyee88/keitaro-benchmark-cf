// flow-visibility.ts —— 「某 Campaign 可见哪些 Flow」的唯一权威规则（SQL 片段工厂）。
//
// 共享 Flow 模型下 `campaign_flows` 是权威关联。`flows.campaign_id` 降级为**派生镜像**：
// attach/detach 后由 campaign-flows.ts 重算（有剩余关联取其一，无则 NULL），仅为回滚读路径
// 与旧工具保留，不再拥有可见性。
//
// 规则：Flow 对 Campaign C 可见 ⇔
//   ① 存在 (C, flow) 关联；或
//   ② Flow **完全没有** 任何关联（即尚未进入共享模型，或刚从唯一关联上被 detach），且其
//      镜像列等于 C。
//
// ② 必须是「全局无关联」而不是「本 Campaign 无关联」：否则一个 Flow 在 C1 被 detach 后，
// 只要它在 C2 还有关联，C1 的镜像列就会把它重新捞回来（点击/快照/列表/失效四处漂移）。
// 这个 bug 形态正是 DELETE /flows/:id/attach/:campaignId 曾经的表现。
//
// 四个读取器必须共用这一份文本，禁止各自拼写：
//   - src/lib/live-click-config.ts          点击热路径（D1 实时读）
//   - src/lib/flow-config.ts                KV 快照发布（writeCampaignFlowSnapshot）
//   - src/lib/entities.ts                   管理端列表 listWhere / campaign_count
//   - src/lib/live-config-cache.ts          缓存定向失效 affectedCampaignIds

/**
 * 产出可见 Flow id 的子查询（供 `WHERE f.id IN (...)` 使用）。
 * 绑定参数：2 个，均为 campaignId（顺序不可调换）。
 */
export const visibleFlowIdsSql = `(
    SELECT f.id FROM flows f
    WHERE f.archived_at IS NULL
      AND (
        EXISTS (SELECT 1 FROM campaign_flows cf WHERE cf.flow_id = f.id AND cf.campaign_id = ?)
        OR (
          f.campaign_id = ?
          AND NOT EXISTS (SELECT 1 FROM campaign_flows any_cf WHERE any_cf.flow_id = f.id)
        )
      )
  )`;

/**
 * 对已在外层 FROM 中、别名为 `alias` 的 flows 行判定可见性（供列表 WHERE 使用）。
 * 绑定参数：2 个，均为 campaignId。
 */
export function flowVisibleForCampaignSql(alias: string): string {
  return `(EXISTS (SELECT 1 FROM campaign_flows cf WHERE cf.flow_id = ${alias}.id AND cf.campaign_id = ?)
        OR (${alias}.campaign_id = ?
            AND NOT EXISTS (SELECT 1 FROM campaign_flows any_cf WHERE any_cf.flow_id = ${alias}.id)))`;
}

/**
 * 「Flow × 可见它的 Campaign」对，与上面两条 SQL 同语义（含未进入共享模型的旧 Flow 走镜像列那一支）。
 * 列固定：flow_id、campaign_id（TEXT）、linked（1=关联行 / 0=镜像列回退）、
 * weight、position、is_default、state、collect_clicks（linked=0 时全为 NULL，用 `linkedFlowColumns` 合并）。
 * **无绑定参数**，可直接作为 FROM 子查询 JOIN。仅用于枚举型读取器（管理端/定时任务）；
 * 单点读取请用 `flowVisibleForCampaignExprSql` 走索引化的相关子查询。
 */
export function flowCampaignLinkSql(): string {
  return `
    SELECT f.id AS flow_id, CAST(c.id AS TEXT) AS campaign_id, 1 AS linked,
      cf.weight AS weight, cf.position AS position, cf.is_default AS is_default,
      cf.state AS state, cf.collect_clicks AS collect_clicks
    FROM flows f
    JOIN campaign_flows cf ON cf.flow_id = f.id
    JOIN campaigns c ON c.id = cf.campaign_id
    UNION ALL
    SELECT f.id, CAST(f.campaign_id AS TEXT), 0, NULL, NULL, NULL, NULL, NULL
    FROM flows f
    WHERE f.campaign_id IS NOT NULL AND f.campaign_id <> ''
      AND NOT EXISTS (SELECT 1 FROM campaign_flows any_cf WHERE any_cf.flow_id = f.id)`;
}

/** Indexed membership for the current Flow row, evaluated inside its read snapshot. */
export function flowCampaignIdsSql(flow = "flows"): string {
  return `(SELECT json_group_array(campaign_id) FROM (
    SELECT CAST(c.id AS TEXT) AS campaign_id, c.id AS sort_id FROM campaign_flows membership
    JOIN campaigns c ON c.id = membership.campaign_id AND c.archived_at IS NULL
    WHERE membership.flow_id = CAST(${flow}.id AS TEXT)
    UNION ALL
    SELECT CAST(c.id AS TEXT), c.id FROM campaigns c
    WHERE c.id = ${flow}.campaign_id AND c.archived_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM campaign_flows any_cf WHERE any_cf.flow_id = CAST(${flow}.id AS TEXT))
    ORDER BY sort_id
  ))`;
}

/** An absent aggregate remains unknown; never turn a missing result into zero references. */
export function withFlowMembership(row: Record<string, unknown>): Record<string, unknown> {
  if (typeof row.campaign_ids !== "string") return row;
  const campaignIds: string[] = JSON.parse(row.campaign_ids);
  return { ...row, campaign_ids: campaignIds, campaign_count: campaignIds.length };
}

/**
 * 对已在外层 FROM 中、别名为 `alias` 的 flows 行判定可见性，Campaign 以 SQL 表达式给出
 * （外层已 JOIN 到 campaigns 时用 `c.id`），**不占绑定参数**。语义与 `flowVisibleForCampaignSql` 相同。
 */
export function flowVisibleForCampaignExprSql(alias: string, campaignExpr: string): string {
  return `(EXISTS (SELECT 1 FROM campaign_flows cf WHERE cf.flow_id = ${alias}.id AND cf.campaign_id = ${campaignExpr})
        OR (${alias}.campaign_id = ${campaignExpr}
            AND NOT EXISTS (SELECT 1 FROM campaign_flows any_cf WHERE any_cf.flow_id = ${alias}.id)))`;
}

/**
 * 「本 Campaign 实际生效」的路由字段表达式：关联行存在则用关联值，否则回退 Flow 自身列。
 * 与 `live-click-config.ts` / `flow-config.ts` 的 AS 列表同语义。
 *
 * `link` 可以是 `campaign_flows` 的 LEFT JOIN 别名（此时按 `campaign_id IS NULL` 判定回退），
 * 也可以是 `flowCampaignLinkSql()` 的子查询别名（此时按 `linked=0` 判定回退）。
 */
export function linkedFlowColumns(flow = "f", link = "cf", linkedColumn = "campaign_id") {
  const fallback = `${link}.${linkedColumn} IS NULL`;
  return {
    weight: `COALESCE(${link}.weight,${flow}.weight)`,
    position: `COALESCE(${link}.position,${flow}.position)`,
    isDefault: `COALESCE(${link}.is_default,${flow}.is_default)`,
    collectClicks: `COALESCE(${link}.collect_clicks,${flow}.collect_clicks)`,
    state: `CASE WHEN ${fallback} THEN ${flow}.state
      WHEN ${flow}.state='active' AND ${link}.state='active' THEN 'active' ELSE 'inactive' END`,
  };
}

/**
 * Every `flows` column listed explicitly, with the five association-aware routing columns
 * (`weight` / `position` / `is_default` / `state` / `collect_clicks`) emitted from
 * `linkedFlowColumns`. Both hot-path readers (live-click-config.ts, flow-config.ts) must build
 * their Flow-row SELECT from this text.
 *
 * `SELECT f.*, COALESCE(cf.weight, f.weight) AS weight, …` produces TWO columns named `weight`
 * (and four more duplicated names), because `f.*` already contains them. SQLite resolves a bare
 * duplicate name at SQL level to the FIRST occurrence — the mirror value — while node:sqlite's JS
 * row objects expose the LAST. Which behaviour D1/workerd implements is not pinned by either
 * engine, so the duplicate shape silently risks serving the Flow-row routing values instead of
 * the per-Campaign association overrides. One column per name removes the ambiguity entirely.
 *
 * `link` must be a `campaign_flows` LEFT JOIN alias (`cf.campaign_id IS NULL` decides fallback).
 */
export function flowRowColumns(flow = "f", link = "cf"): string {
  const passthrough = [
    "id",
    "legacy_id",
    "campaign_id",
    "name",
    "offer_id",
    "landing_id",
    "filters",
    "schema_type",
    "monitoring",
    "notes",
    "created_at",
    "updated_at",
    "archived_at",
    "direct_url",
    "action_type",
    "action_payload",
    "offer_selection",
    "landing_offer_mode",
    "schema_revision",
    "is_favourite",
    "runtime_revision",
    "custom_bot_ua_patterns",
  ];
  const linked = linkedFlowColumns(flow, link);
  return [
    ...passthrough.map((column) => `${flow}.${column} AS ${column}`),
    `${linked.isDefault} AS is_default`,
    `${linked.state} AS state`,
    `${linked.weight} AS weight`,
    `${linked.position} AS position`,
    `${linked.collectClicks} AS collect_clicks`,
  ].join(", ");
}

/**
 * 「Campaign 是否有一个生效的 Default(1)/Forced(2) Flow」——用于 Campaign 级 fallback 判定
 * （如默认 Offer 是否真的会被执行）。Campaign 以表达式给出，**不占绑定参数**。
 *
 * `emptyFiltersOnly` 对应旧实现里「Forced Flow 带非空 filters 时不算无条件拦下默认 Offer」的口径。
 */
export function campaignLiveFlowSql(campaignExpr: string, kind: 1 | 2, emptyFiltersOnly = false): string {
  const filters = emptyFiltersOnly ? " AND (f.filters IS NULL OR f.filters IN ('','[]','{}'))" : "";
  return `EXISTS (
    SELECT 1 FROM flows f
    LEFT JOIN campaign_flows cf ON cf.flow_id = f.id AND cf.campaign_id = ${campaignExpr}
    WHERE f.state='active' AND f.archived_at IS NULL${filters}
      AND COALESCE(cf.is_default,f.is_default)=${kind}
      AND (
        (cf.flow_id IS NOT NULL AND cf.state='active')
        OR (cf.flow_id IS NULL AND f.campaign_id = ${campaignExpr}
          AND NOT EXISTS (SELECT 1 FROM campaign_flows any_cf WHERE any_cf.flow_id = f.id))
      )
  )`;
}

/**
 * 该 Flow 的「归属 Campaign」——用于跨 Campaign 的共享能力（收藏目录、克隆）。
 * 取最小 id 的未归档关联；仅当 Flow 完全没有关联时才回退镜像列。
 * **不占绑定参数**。
 *
 * 不能用 `f.campaign_id` 直接判定归属：镜像只命名其中一个关联，且它可能恰好已归档，
 * 而 Flow 在别的 Campaign 仍在跑——那样共享 Flow 会从收藏目录里无故消失、克隆也 404。
 */
export function flowOwnerCampaignIdSql(flowAlias = "f"): string {
  return `COALESCE(
      (SELECT cf.campaign_id FROM campaign_flows cf
        JOIN campaigns oc ON CAST(oc.id AS TEXT) = cf.campaign_id AND oc.archived_at IS NULL
        WHERE cf.flow_id = ${flowAlias}.id ORDER BY cf.campaign_id LIMIT 1),
      (SELECT CAST(mc.id AS TEXT) FROM campaigns mc WHERE CAST(mc.id AS TEXT) = ${flowAlias}.campaign_id
        AND mc.archived_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM campaign_flows any_cf WHERE any_cf.flow_id = ${flowAlias}.id)))`;
}

/**
 * 「该 Flow 仍对至少一个未归档 Campaign 可见」，与 `visibleFlowIdsSql` 同语义但以 Flow 为主语
 * （跨 Campaign 的管理能力用它判定活跃性，而不是判定某一个 Campaign 的可见性）。**不占绑定参数**。
 */
export function flowLiveForAnyCampaignSql(flowAlias = "f"): string {
  return `(EXISTS (SELECT 1 FROM campaign_flows cf
        JOIN campaigns lc ON CAST(lc.id AS TEXT) = cf.campaign_id AND lc.archived_at IS NULL
        WHERE cf.flow_id = ${flowAlias}.id)
      OR (${flowAlias}.campaign_id IS NOT NULL AND ${flowAlias}.campaign_id <> ''
        AND NOT EXISTS (SELECT 1 FROM campaign_flows any_cf WHERE any_cf.flow_id = ${flowAlias}.id)
        AND EXISTS (SELECT 1 FROM campaigns mc
          WHERE CAST(mc.id AS TEXT) = ${flowAlias}.campaign_id AND mc.archived_at IS NULL)))`;
}

/**
 * 把 Flow id 集合展开为「可见它的 Campaign」集合，与上面两条 SQL 同语义。
 * 用于缓存失效与运行时发布：引用关系可能来自关联，也可能来自尚未进入共享模型的镜像列。
 */
export function flowCampaignReferencesSql(placeholders: string): string {
  return `
    SELECT cf.campaign_id AS campaign_id FROM campaign_flows cf WHERE cf.flow_id IN (${placeholders})
    UNION
    SELECT f.campaign_id AS campaign_id FROM flows f
      WHERE f.id IN (${placeholders})
        AND f.campaign_id IS NOT NULL AND f.campaign_id <> ''
        AND NOT EXISTS (SELECT 1 FROM campaign_flows any_cf WHERE any_cf.flow_id = f.id)`;
}

/**
 * 「活动 Flow × 活动 Campaign」对，列固定为 (id, schema_revision, runtime_revision, campaign_id, generation)。
 * 两段与 visibleFlowIdsSql 同源（① 有关联按关联，② 无任何关联才回退镜像列），
 * 避免发布守门看到与点击热路径不同的 Flow 集合。
 *
 * 绑定参数：`campaignFilter` 在两段中各出现一次 → 共 2 个，同值，顺序为 (段1, 段2)。
 */
export function activeFlowCampaignScopeSql(campaignFilter: string): string {
  const common = `f.state='active' AND f.archived_at IS NULL
      AND c.state='active' AND c.archived_at IS NULL
      AND COALESCE(f.direct_url,'')='' AND COALESCE(f.action_type,'')=''`;
  return `
    SELECT f.id AS id, f.schema_revision AS schema_revision, f.runtime_revision AS runtime_revision,
      c.id AS campaign_id,
      (SELECT generation FROM flow_campaign_publications WHERE campaign_id=c.id) AS generation
    FROM flows f
    JOIN campaign_flows cf ON cf.flow_id = f.id
    JOIN campaigns c ON c.id = cf.campaign_id
    WHERE ${common} AND ${campaignFilter}
    UNION ALL
    SELECT f.id AS id, f.schema_revision AS schema_revision, f.runtime_revision AS runtime_revision,
      c.id AS campaign_id,
      (SELECT generation FROM flow_campaign_publications WHERE campaign_id=c.id) AS generation
    FROM flows f
    JOIN campaigns c ON c.id = f.campaign_id
    WHERE ${common} AND ${campaignFilter}
      AND NOT EXISTS (SELECT 1 FROM campaign_flows any_cf WHERE any_cf.flow_id = f.id)`;
}

/**
 * Landing 作用域：引用某 Landing 的全部「活动 Flow × 活动 Campaign」对。
 * 两段与 visibleFlowIdsSql 同源。绑定参数：6 个（两段各 3 个 landingId，顺序见调用方）。
 */
export function landingFlowCampaignScopeSql(): string {
  const landing = `(
    (f.landing_offer_mode='independent' AND EXISTS (SELECT 1 FROM flow_landing_pool p WHERE p.flow_id=f.id AND p.landing_id=? AND p.weight>0))
    OR (f.landing_offer_mode='paired' AND (
      (f.landing_id=? AND NOT EXISTS (SELECT 1 FROM flow_schema_rows r WHERE r.flow_id=f.id AND r.weight>0))
      OR EXISTS (SELECT 1 FROM flow_schema_rows r WHERE r.flow_id=f.id AND r.weight>0 AND COALESCE(NULLIF(r.landing_id,''),f.landing_id)=?)
    )))`;
  const common = `f.state='active' AND f.archived_at IS NULL AND c.state='active' AND c.archived_at IS NULL
      AND COALESCE(f.direct_url,'')='' AND COALESCE(f.action_type,'')='' AND ${landing}`;
  return `
    SELECT f.id AS id, f.schema_revision AS schema_revision, f.runtime_revision AS runtime_revision,
      c.id AS campaign_id
    FROM flows f
    JOIN campaign_flows cf ON cf.flow_id = f.id
    JOIN campaigns c ON c.id = cf.campaign_id
    WHERE ${common}
    UNION ALL
    SELECT f.id AS id, f.schema_revision AS schema_revision, f.runtime_revision AS runtime_revision,
      c.id AS campaign_id
    FROM flows f
    JOIN campaigns c ON c.id = f.campaign_id
    WHERE ${common}
      AND NOT EXISTS (SELECT 1 FROM campaign_flows any_cf WHERE any_cf.flow_id = f.id)`;
}
