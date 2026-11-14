// entities.ts（web）—— 8 个对象（含 #22 Groups）的表单/列表配置 + CRUD 客户端。
// 字段键与后端一致（snake_case），值形态：文本/数字/0-1。
import { apiFetch } from "./api";
import { readInboundAliasText } from "./inbound-parameters-form";

export type EntityName = "offers" | "campaigns" | "flows" | "landings" | "sources" | "networks" | "domains" | "groups";

export interface EntityRow {
  id: string;
  created_at: string;
  updated_at: string;
  [key: string]: unknown;
}

export type FieldType =
  "text" | "textarea" | "number" | "select" | "checkbox" | "group" | "template" | "entityRef" | "countries";

export interface FieldConfig {
  key: string;
  label: string;
  type: FieldType;
  required?: boolean;
  options?: Array<{ value: string; label: string }>;
  defaultValue?: string | number;
  placeholder?: string;
  helpText?: string;
  /** #73：entityRef 字段的选项来源（offers/landings/campaigns）。 */
  refEntity?: EntityName;
}

export interface EntityConfig {
  name: EntityName;
  title: string;
  singular: string;
  path: string;
  listColumns: string[];
  fields: FieldConfig[];
}

const STATUS_OPTIONS = ["active", "paused", "archived"].map((v) => ({ value: v, label: v }));

export const ENTITY_CONFIGS: Record<EntityName, EntityConfig> = {
  offers: {
    name: "offers",
    title: "Offers",
    singular: "Offer",
    path: "/offers",
    listColumns: ["name", "url", "status", "payout"],
    fields: [
      { key: "name", label: "Offer name", type: "text", required: true },
      { key: "url", label: "URL", type: "text", required: true, placeholder: "https://…" },
      { key: "currency", label: "Currency", type: "text", defaultValue: "USD" },
      { key: "payout", label: "Payout", type: "number", defaultValue: 0 },
      { key: "status", label: "Status", type: "select", options: STATUS_OPTIONS, defaultValue: "active" },
      { key: "group_name", label: "Group", type: "group" },
      { key: "network_id", label: "Affiliate network ID", type: "text" },
      {
        key: "offer_type",
        label: "Offer type",
        type: "select",
        options: ["local", "redirect", "preload", "action"].map((v) => ({ value: v, label: v })),
        defaultValue: "local",
      },
      {
        key: "redirect_type",
        label: "Redirect type",
        type: "select",
        options: ["301", "302", "meta", "js"].map((v) => ({ value: v, label: v })),
        defaultValue: "302",
      },
      { key: "settings", label: "Settings rows (JSON)", type: "textarea" },
      { key: "values_json", label: "Values rows (JSON)", type: "textarea" },
      // #293：Countries 结构化多选（ISO alpha-2 目录）——存储沿用 JSON 字符串数组
      // （服务端 note-only 契约不变，见 src/lib/entities.ts countryList 注释）；
      // 由 EntityEditor 渲染为带过滤的多选按钮组（role=group + aria-pressed）。
      { key: "country", label: "Countries", type: "countries" },
      {
        key: "payout_type",
        label: "Payout type",
        type: "select",
        options: [
          { value: "", label: "—" },
          { value: "CPA", label: "CPA" },
          { value: "CPC", label: "CPC" },
        ],
      },
      { key: "payout_upsell", label: "Payout upsell", type: "checkbox", defaultValue: 0 },
      { key: "payout_auto", label: "Payout auto", type: "checkbox", defaultValue: 0 },
      { key: "conversion_cap_enabled", label: "Conversion cap enabled", type: "checkbox", defaultValue: 0 },
      { key: "daily_cap", label: "Daily cap", type: "number" },
      {
        key: "total_cap",
        label: "Total cap",
        type: "number",
        helpText: "Lifetime conversion limit. Empty means unlimited; zero blocks delivery.",
      },
      { key: "conversion_timezone", label: "Conversion timezone", type: "text", placeholder: "America/New_York" },
      { key: "alternative_offer_id", label: "Alternative offer ID", type: "text" },
      { key: "notes", label: "Notes", type: "textarea" },
    ],
  },
  campaigns: {
    name: "campaigns",
    title: "Campaigns",
    singular: "Campaign",
    path: "/campaigns",
    listColumns: ["name", "state", "default_offer_id"],
    fields: [
      { key: "name", label: "Campaign name", type: "text", required: true },
      { key: "default_offer_id", label: "Default offer ID", type: "text" },
      { key: "default_source_id", label: "Source", type: "text" },
      { key: "domain_id", label: "Domain ID", type: "text" },
      { key: "alias", label: "Alias", type: "text" },
      { key: "group_name", label: "Group", type: "group" },
      {
        key: "flow_rotation",
        label: "Flow rotation",
        type: "select",
        options: ["weighted", "sequential", "random"].map((v) => ({ value: v, label: v })),
        defaultValue: "weighted",
      },
      {
        key: "cost_model",
        label: "Cost model",
        type: "select",
        options: ["cpc", "cpm", "cpa", "fixed"].map((v) => ({ value: v, label: v })),
        defaultValue: "cpc",
      },
      { key: "cost", label: "Cost", type: "number", defaultValue: 0 },
      {
        key: "state",
        label: "Status",
        type: "select",
        options: [
          { value: "active", label: "active" },
          { value: "inactive", label: "inactive" },
        ],
        defaultValue: "active",
      },
      { key: "parameters", label: "Parameters rows (JSON)", type: "textarea" },
      { key: "inbound_parameters", label: "Inbound parameter aliases", type: "textarea" },
      { key: "s2s_postbacks", label: "S2S postbacks rows (JSON)", type: "textarea" },
      // #71：Code settings 三开关（Tracking tab 结构化渲染，此处保证加载/提交闭环）。
      { key: "send_se_referrer", label: "Send se_referrer", type: "checkbox", defaultValue: 0 },
      { key: "use_title_as_keyword", label: "Use <title> as keyword", type: "checkbox", defaultValue: 0 },
      { key: "send_query_params", label: "Send query params", type: "checkbox", defaultValue: 0 },
      // 0029 对齐 epic（#135 存储面）。
      {
        key: "cookies_ttl",
        label: "Cookies TTL (seconds)",
        type: "number",
        helpText: "Visitor binding uses a sliding expiry. Leave blank for 24 hours. Values are stored in seconds.",
      },
      {
        key: "token",
        label: "Legacy token (compatibility)",
        type: "text",
        helpText:
          "Retained for existing API records. Manage Click API credentials in the dedicated Click API controls.",
      },
      {
        key: "bind_visitors",
        label: "Bind visitors",
        type: "select",
        helpText:
          "With tracking cookies and data collection enabled, s binds a weighted Regular Flow, sl also retains its Landing, and slo retains the original Offer choice. For independent pools, After Click selects at the CTA when a Landing exists; Offer-only delivery selects at entry. Binding uses the TTL above and resets when bind_visitors or cookies_ttl changes. Current target eligibility and Offer capacity still apply.",
        options: [
          { value: "", label: "—" },
          { value: "s", label: "Flow (s)" },
          { value: "sl", label: "Flow + Landing (sl)" },
          { value: "slo", label: "Flow + Landing + Offer (slo)" },
        ],
      },
      { key: "cost_auto", label: "Cost auto", type: "checkbox", defaultValue: 0 },
      // F7 #9：Lists tab 由 CampaignLists 结构化渲染，这里只保证加载/提交闭环。
      {
        key: "list_mode",
        label: "List mode",
        type: "select",
        options: [
          { value: "blacklist", label: "blacklist" },
          { value: "whitelist", label: "whitelist" },
        ],
        defaultValue: "blacklist",
      },
      { key: "blacklist", label: "Blacklist (JSON)", type: "textarea" },
      { key: "whitelist", label: "Whitelist (JSON)", type: "textarea" },
      { key: "block_redirect", label: "Blocked redirect URL", type: "text" },
      { key: "notes", label: "Notes", type: "textarea" },
    ],
  },
  flows: {
    name: "flows",
    title: "Flows",
    singular: "Flow",
    path: "/flows",
    listColumns: ["name", "campaign_id", "offer_id", "is_default"],
    fields: [
      { key: "name", label: "Flow name", type: "text", required: true },
      // #73：offer_id/landing_id 改 entityRef 下拉（选项 = 全量 offers/landings，
      // Campaign 编辑器弹层内按 campaign 归属过滤）；手填 ID 的历史值保留可选。
      { key: "campaign_id", label: "Campaign", type: "entityRef", refEntity: "campaigns" },
      { key: "offer_id", label: "Offer", type: "entityRef", refEntity: "offers" },
      { key: "landing_id", label: "Landing", type: "entityRef", refEntity: "landings" },
      // #73：is_default 三态（0/1/2）——渲染由 formBody flows 分支拦截（radio 组），
      // 这里 type=number 保证 rowToForm/fieldValue 不按 checkbox 压值（2 会被压成 0/1）。
      { key: "is_default", label: "Flow type", type: "number", defaultValue: 0 },
      {
        key: "state",
        label: "Status",
        type: "select",
        options: [
          { value: "active", label: "active" },
          { value: "inactive", label: "inactive" },
        ],
        defaultValue: "active",
      },
      { key: "weight", label: "Weight", type: "number", defaultValue: 100 },
      { key: "position", label: "Position", type: "number", defaultValue: 0 },
      { key: "collect_clicks", label: "Collect clicks", type: "checkbox", defaultValue: 1 },
      {
        key: "schema_type",
        label: "Legacy delivery",
        type: "select",
        options: ["redirect", "preload", "action"].map((v) => ({ value: v, label: v })),
        defaultValue: "redirect",
      },
      {
        key: "offer_selection",
        label: "Offer selection",
        type: "select",
        options: [
          { value: "before_click", label: "Before Click" },
          { value: "after_click", label: "After Click (independent pools)" },
        ],
        defaultValue: "before_click",
      },
      // #104-S2：Direct URL（Keitaro「Direct Redirect」）。渲染在 rotation_panel 内（互斥 UI），
      // 不进 TAB_FIELDS.tab map（避免通用渲染重复出输入框）；body()/rowToForm 按字段清单携带。
      { key: "direct_url", label: "Direct URL", type: "text" },
      // #104-S3：Action schema。渲染在 rotation_panel 内；界外值由 zod enum 拒存。
      { key: "action_type", label: "Action type", type: "text" },
      { key: "action_payload", label: "Action payload", type: "textarea" },
      { key: "monitoring", label: "Monitoring", type: "checkbox", defaultValue: 0 },
      // #73：Filters tab 结构化编辑（结构化编辑器 + 裸 JSON 兼容读入保存回 JSON）。
      { key: "filters", label: "Filters", type: "textarea" },
      { key: "notes", label: "Notes", type: "textarea" },
      // #73：Schema/Monitoring tab 面板承载键——formBody 显式分支拦截渲染，
      // 不走通用 renderField；提交值 null 由服务端 z.object 剥离，不入库。
      { key: "rotation_panel", label: "Rotation", type: "text" },
      { key: "monitoring_panel", label: "Monitoring panel", type: "text" },
    ],
  },
  landings: {
    name: "landings",
    title: "Landings",
    singular: "Landing",
    path: "/landings",
    listColumns: ["name", "type", "campaign_id"],
    fields: [
      { key: "name", label: "Name", type: "text", required: true },
      { key: "campaign_id", label: "Campaign ID", type: "text" },
      { key: "group_name", label: "Group", type: "group" },
      { key: "folder", label: "Folder", type: "text" },
      {
        key: "type",
        label: "Type",
        type: "select",
        options: ["local", "redirect", "preload", "action"].map((v) => ({ value: v, label: v })),
        defaultValue: "local",
      },
      // 0029 对齐 epic（#144）：state 三态对齐 offers。
      {
        key: "state",
        label: "Status",
        type: "select",
        options: [
          { value: "active", label: "active" },
          { value: "paused", label: "paused" },
          { value: "archived", label: "archived" },
        ],
        defaultValue: "active",
      },
      { key: "html", label: "HTML", type: "textarea" },
    ],
  },
  sources: {
    name: "sources",
    title: "Sources",
    singular: "Source",
    path: "/sources",
    listColumns: ["name", "type"],
    fields: [
      { key: "name", label: "Name", type: "text", required: true },
      {
        key: "status",
        label: "Status",
        type: "select",
        options: STATUS_OPTIONS,
        defaultValue: "active",
      },
      { key: "group_name", label: "Group", type: "group" },
      {
        key: "type",
        label: "Type",
        type: "select",
        options: ["manual", "api", "cost_pull"].map((v) => ({ value: v, label: v })),
        defaultValue: "manual",
      },
      // settings → Templates 的模板库是这些字段的选项来源；该字段存模板 id，不是上游记录名。
      { key: "template", label: "From template", type: "template" },
      { key: "traffic_loss", label: "Traffic loss (%)", type: "number", defaultValue: 0 },
      {
        key: "s2s_postback",
        label: "S2S postback URL",
        type: "text",
        placeholder: "https://…",
        helpText:
          "Outbound conversion callback for this source. It is only used when the campaign has no S2S postbacks of its own. Use placeholders like {click_id}, {conversion_id} or {status}. Leave empty to disable.",
      },
      // #295：Send only statuses（空=全发）——不出通用输入框，由 EntityEditor 渲染为
      // S2S_STATUSES 多选（仅 s2s_postback 非空时显示）；存 JSON 数组字符串。
      { key: "s2s_postback_statuses", label: "Send only statuses", type: "text" },
      // #68：api_config 由 RowsEditor 渲染为结构化 key-value 行（提交时序列化 JSON 存原字段）。
      { key: "api_config", label: "Parameters", type: "textarea" },
      { key: "inbound_parameters", label: "Inbound parameter aliases", type: "textarea" },
    ],
  },
  networks: {
    name: "networks",
    title: "Networks",
    singular: "Network",
    path: "/networks",
    listColumns: ["name", "status"],
    fields: [
      { key: "name", label: "Name", type: "text", required: true },
      { key: "status", label: "Status", type: "select", options: STATUS_OPTIONS, defaultValue: "active" },
      { key: "group_name", label: "Group", type: "group" },
      { key: "template", label: "Template", type: "template" },
      {
        key: "postback_url",
        label: "Postback URL",
        type: "text",
        placeholder: "https://…",
        helpText:
          "Inbound callback reference: configure this URL in the affiliate network. Saving it does not send a postback. Configure outbound postbacks in the Campaign or Traffic Source.",
      },
      // #68：offer_parameters 由 RowsEditor 渲染为结构化 key-value 行。
      {
        key: "offer_parameters",
        label: "Offer parameters",
        type: "textarea",
        helpText:
          "Appended to this network's Offer URLs when visitors are redirected. Use {click_id} or {subid} for the tracking click ID.",
      },
      { key: "notes", label: "Notes", type: "textarea" },
    ],
  },
  domains: {
    name: "domains",
    title: "Domains",
    singular: "Domain",
    path: "/domains",
    listColumns: ["hostname", "campaign_id", "is_primary"],
    fields: [
      { key: "hostname", label: "Domain", type: "text", required: true, placeholder: "domain.com" },
      { key: "campaign_id", label: "Campaign ID", type: "text" },
      { key: "group_name", label: "Group", type: "group" },
      {
        key: "status",
        label: "Status",
        type: "select",
        options: [
          { value: "active", label: "active" },
          { value: "paused", label: "paused" },
        ],
        defaultValue: "active",
      },
      { key: "is_primary", label: "Primary domain", type: "checkbox", defaultValue: 0 },
      { key: "crawlers", label: "Crawlers", type: "checkbox", defaultValue: 1 },
      { key: "admin_dashboard", label: "Admin dashboard", type: "checkbox", defaultValue: 0 },
      { key: "https_only", label: "HTTPS-only", type: "checkbox", defaultValue: 1 },
      {
        key: "index_page",
        label: "Index page",
        type: "select",
        options: ["disabled", "index", "redirect"].map((v) => ({ value: v, label: v })),
        defaultValue: "disabled",
      },
      // 0029 对齐 epic（#147 面一）：404 兜底成对字段 + 索引卫生。
      { key: "catch_not_found", label: "Catch not found", type: "checkbox", defaultValue: 0 },
      { key: "default_campaign_id", label: "Default campaign ID", type: "text" },
      { key: "allow_indexing", label: "Allow indexing", type: "checkbox", defaultValue: 0 },
    ],
  },
  // #22：Groups 是一等对象；对象以 group_name 引用，改名时服务端级联。
  groups: {
    name: "groups",
    title: "Groups",
    singular: "Group",
    path: "/groups",
    listColumns: ["name", "notes"],
    fields: [
      { key: "name", label: "Name", type: "text", required: true },
      { key: "notes", label: "Notes", type: "textarea" },
    ],
  },
};

export function entityConfig(name: EntityName): EntityConfig {
  return ENTITY_CONFIGS[name];
}

interface RowResponse {
  ok: true;
  row: EntityRow;
}

interface ListResponse {
  ok: true;
  rows: EntityRow[];
  limit: number;
  offset: number;
  /** #24：服务端分页新增；旧桩未返回时由调用方回退到 rows.length。 */
  total?: number;
}

export async function listEntities(name: EntityName, limit = 100, offset = 0): Promise<EntityRow[]> {
  const qs = new URLSearchParams({ limit: String(limit), offset: String(offset) });
  const data = await apiFetch<ListResponse>(`/api/admin/${name}?${qs.toString()}`);
  return data.rows ?? [];
}

/** #24：服务端分页/过滤/排序参数；空值不发送，保持旧端点默认行为。 */
export interface EntityListQuery {
  signal?: AbortSignal;
  limit?: number;
  offset?: number;
  search?: string;
  state?: string;
  /** #22：对象归属过滤（Group 名称 / Source ID / Network ID）。 */
  group?: string;
  source?: string;
  network?: string;
  campaignId?: string;
  favourite?: boolean;
  includeCapacity?: boolean;
  sort?: string;
  order?: "asc" | "desc";
}

export interface EntityListPage {
  rows: EntityRow[];
  total: number;
}

/** #24：一页数据 + 过滤后的总数（服务端做过滤/排序，不再全量拉回客户端切片）。 */
export async function listEntitiesPage(name: EntityName, params: EntityListQuery = {}): Promise<EntityListPage> {
  const qs = new URLSearchParams({
    limit: String(params.limit ?? 100),
    offset: String(params.offset ?? 0),
  });
  if (params.search) qs.set("q", params.search);
  if (params.state) qs.set("state", params.state);
  if (params.group) qs.set("group", params.group);
  if (params.source) qs.set("source", params.source);
  if (params.network) qs.set("network", params.network);
  if (params.campaignId) qs.set("campaign_id", params.campaignId);
  if (params.favourite !== undefined) qs.set("favourite", params.favourite ? "1" : "0");
  if (params.includeCapacity !== undefined) qs.set("include_capacity", params.includeCapacity ? "1" : "0");
  if (params.sort) qs.set("sort", params.sort);
  if (params.order) qs.set("order", params.order);
  const data = await apiFetch<ListResponse>(`/api/admin/${name}?${qs.toString()}`, { signal: params.signal });
  const rows = data.rows ?? [];
  return { rows, total: Number(data.total ?? rows.length) };
}

/** Complete catalogs for relation selectors; reject partial responses instead of dropping options. */
export async function listAllEntities(
  name: EntityName,
  params: Omit<EntityListQuery, "limit" | "offset"> = {},
  options: { maxRows?: number } = {},
): Promise<EntityRow[]> {
  const limit = 250;
  let rows: EntityRow[] = [];
  for (let offset = 0; offset <= 100_000; offset += limit) {
    params.signal?.throwIfAborted();
    const page = await listEntitiesPage(name, { sort: "id", order: "asc", ...params, limit, offset });
    if (
      options.maxRows !== undefined &&
      (page.total > options.maxRows || rows.length + page.rows.length > options.maxRows)
    ) {
      throw new Error(`Export exceeds ${options.maxRows} objects; narrow the filters and retry.`);
    }
    const next = [...rows, ...page.rows];
    if (next.length >= page.total) return next;
    if (page.rows.length < limit) throw new Error("Incomplete entity catalog; refresh to retry.");
    rows = next;
  }
  throw new Error("Entity catalog exceeds the supported pagination range.");
}

export async function getEntity(name: EntityName, id: string): Promise<EntityRow> {
  const data = await apiFetch<RowResponse>(`/api/admin/${name}/${encodeURIComponent(id)}`);
  return data.row;
}

export async function createEntity(name: EntityName, body: Record<string, unknown>): Promise<EntityRow> {
  const data = await apiFetch<RowResponse>(`/api/admin/${name}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return data.row;
}

export async function updateEntity(name: EntityName, id: string, body: Record<string, unknown>): Promise<EntityRow> {
  const data = await apiFetch<RowResponse>(`/api/admin/${name}/${encodeURIComponent(id)}`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return data.row;
}

export async function deleteEntity(name: EntityName, id: string): Promise<void> {
  await apiFetch(`/api/admin/${name}/${encodeURIComponent(id)}`, { method: "DELETE" });
}

/** #23：批量分配 Group 的结果；failed 里是未命中/已归档的 ID。 */
export interface BulkGroupResult {
  updated: number;
  failed: Array<{ id: string; reason: string }>;
}

/** #23：单次最多 500 个 ID；调用方按 200 分片以复用服务端行为。 */
export async function bulkAssignGroup(name: EntityName, ids: string[], group: string | null): Promise<BulkGroupResult> {
  const data = await apiFetch<{ ok: true; updated?: number; failed?: Array<{ id: string; reason: string }> }>(
    `/api/admin/${name}/bulk-group`,
    {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ids, group }),
    },
  );
  return { updated: Number(data.updated ?? 0), failed: data.failed ?? [] };
}

export interface LandingZip {
  name: string;
  size: number;
  uploadedAt: string;
}

/** F7 #20：Landing ZIP 元数据（内容存 KV，不下发）。 */
export async function getLandingZip(id: string): Promise<LandingZip | null> {
  const data = await apiFetch<{ ok: true; zip: LandingZip | null }>(
    `/api/admin/landings/${encodeURIComponent(id)}/zip`,
  );
  return data.zip ?? null;
}

/** F7 #20：上传 ZIP（.zip、≤5 MiB、ZIP 魔数由服务端校验）。 */
export async function uploadLandingZip(id: string, file: File): Promise<LandingZip> {
  const form = new FormData();
  form.append("file", file);
  const data = await apiFetch<{ ok: true; zip: LandingZip }>(`/api/admin/landings/${encodeURIComponent(id)}/zip`, {
    method: "POST",
    body: form,
  });
  return data.zip;
}

interface TrackingLinkResponse {
  ok: true;
  url: string;
  token: string;
  campaignId: string;
  offerId: string;
  issuedAt: string;
}

/** F1 运营闭环：为 campaign 签发可复用的跟踪链接（点击时每击重新生成 clickId）。 */
export async function createTrackingLink(campaignId: string, offerId?: string): Promise<TrackingLinkResponse> {
  return apiFetch<TrackingLinkResponse>("/api/admin/tracking-links", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ campaignId, ...(offerId ? { offerId } : {}) }),
  });
}

/** 把表单字符串值转成提交值：数字字段转 number，checkbox 转 0/1，空值保留可选/默认语义。 */
export function fieldValue(field: FieldConfig, raw: string | number | boolean): unknown {
  if (field.key === "inbound_parameters") {
    const parsed = readInboundAliasText(String(raw));
    if (!parsed.ok) throw new Error("Invalid inbound parameter mappings");
    return parsed.aliases;
  }
  if (field.type === "checkbox") return raw ? 1 : 0;
  if (field.type === "number") {
    if (raw === "") return field.defaultValue ?? null;
    const n = Number(raw);
    return Number.isFinite(n) ? n : (field.defaultValue ?? null);
  }
  const s = String(raw);
  return s === "" ? null : s;
}

export function rowToForm(config: EntityConfig, row?: EntityRow): Record<string, string | number> {
  const out: Record<string, string | number> = {};
  for (const f of config.fields) {
    const v = row?.[f.key];
    if (f.type === "checkbox") out[f.key] = Number(v) === 1 ? 1 : 0;
    else if (f.key === "inbound_parameters" && v !== null && typeof v === "object") out[f.key] = JSON.stringify(v);
    else out[f.key] = v == null ? (f.defaultValue ?? "") : String(v);
  }
  return out;
}
