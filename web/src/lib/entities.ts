// entities.ts（web）—— 7 个对象的表单/列表配置 + CRUD 客户端。
// 字段键与后端一致（snake_case），值形态：文本/数字/0-1。
import { apiFetch } from "./api";

export type EntityName =
  | "offers"
  | "campaigns"
  | "flows"
  | "landings"
  | "sources"
  | "networks"
  | "domains";

export interface EntityRow {
  id: string;
  created_at: string;
  updated_at: string;
  [key: string]: unknown;
}

export type FieldType = "text" | "textarea" | "number" | "select" | "checkbox";

export interface FieldConfig {
  key: string;
  label: string;
  type: FieldType;
  required?: boolean;
  options?: Array<{ value: string; label: string }>;
  defaultValue?: string | number;
  placeholder?: string;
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
      { key: "default_source_id", label: "Default source ID", type: "text" },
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
      { key: "campaign_id", label: "Campaign ID", type: "text" },
      { key: "offer_id", label: "Offer ID", type: "text" },
      { key: "landing_id", label: "Landing ID", type: "text" },
      { key: "is_default", label: "Default flow", type: "checkbox", defaultValue: 0 },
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
      { key: "filters", label: "Filters (JSON)", type: "textarea" },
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
      {
        key: "type",
        label: "Type",
        type: "select",
        options: ["local", "redirect", "preload", "action"].map((v) => ({ value: v, label: v })),
        defaultValue: "local",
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
        key: "type",
        label: "Type",
        type: "select",
        options: ["manual", "api", "cost_pull"].map((v) => ({ value: v, label: v })),
        defaultValue: "manual",
      },
      { key: "api_config", label: "Parameters (JSON, reference credentials only)", type: "textarea" },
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
      { key: "is_primary", label: "Primary domain", type: "checkbox", defaultValue: 0 },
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
}

export async function listEntities(name: EntityName, limit = 100, offset = 0): Promise<EntityRow[]> {
  const qs = new URLSearchParams({ limit: String(limit), offset: String(offset) });
  const data = await apiFetch<ListResponse>(`/api/admin/${name}?${qs.toString()}`);
  return data.rows ?? [];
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

/** 把表单字符串值转成提交值：数字字段转 number，checkbox 转 0/1，空字符串 → null。 */
export function fieldValue(field: FieldConfig, raw: string | number | boolean): unknown {
  if (field.type === "checkbox") return raw ? 1 : 0;
  if (field.type === "number") {
    const n = Number(raw);
    return Number.isFinite(n) ? n : 0;
  }
  const s = String(raw);
  return s === "" ? null : s;
}

export function rowToForm(config: EntityConfig, row?: EntityRow): Record<string, string | number> {
  const out: Record<string, string | number> = {};
  for (const f of config.fields) {
    const v = row?.[f.key];
    if (f.type === "checkbox") out[f.key] = Number(v) === 1 ? 1 : 0;
    else out[f.key] = v == null ? (f.defaultValue ?? "") : String(v);
  }
  return out;
}
