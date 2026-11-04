// entities.ts —— 7 个管理对象的 schema + SQL 构造器（单一真源）。
// 字段名 API/DB 统一 snake_case（与 /api/admin/clicks 的 query 参数风格一致）。
// 标识符（表名/列名）只来自本文件的静态注册表，永不拼接用户输入；值一律走 `?` 绑定。
import { z } from "zod";

import { LIST_RULE_TYPES, ruleError, safeBlockRedirect, type ListRule } from "./list-rules";

const idRef = z.string().trim().min(1).max(128).nullable().default(null);
const notes = z.string().trim().max(2000).nullable().default(null);
const optionalText = z.string().max(20000).nullable().default(null);

const name = z.string().trim().min(1).max(200);
const status = z.enum(["active", "paused", "archived"]).default("active");
const bool01 = z.union([z.literal(0), z.literal(1)]).default(0);

export const offerSchema = z.object({
  name,
  url: z
    .string()
    .trim()
    .max(2048)
    .refine((v) => /^https?:\/\//i.test(v), "url must be http(s)://"),
  currency: z.string().trim().regex(/^[A-Z]{3}$/, "currency must be ISO-4217").default("USD"),
  payout: z.number().min(0).max(1_000_000).default(0),
  status,
  notes,
});

/** F7 #9：黑白名单 JSON 字符串（数组 [{type,value}]），逐条校验类型/IPv4 CIDR/国家码。 */
const listRulesJson = z
  .string()
  .trim()
  .max(20000)
  .nullable()
  .default(null)
  .refine((v) => {
    if (v == null || v === "") return true;
    try {
      const o = JSON.parse(v);
      return (
        Array.isArray(o) &&
        o.every(
          (r) =>
            r &&
            typeof r === "object" &&
            LIST_RULE_TYPES.includes(r.type) &&
            typeof r.value === "string" &&
            ruleError(r as ListRule) === null
        )
      );
    } catch {
      return false;
    }
  }, "blacklist/whitelist must be JSON array of {type:ip|country|ua|referrer, value}");

export const campaignSchema = z.object({
  name,
  default_offer_id: idRef,
  default_source_id: idRef, // F2：点击时 sourceId 的第三优先级（查询参数 > token > 本值）
  state: z.enum(["active", "inactive"]).default("active"),
  blacklist: listRulesJson,
  whitelist: listRulesJson,
  list_mode: z.enum(["blacklist", "whitelist"]).default("blacklist"),
  block_redirect: z
    .string()
    .trim()
    .max(2048)
    .nullable()
    .default(null)
    .refine((v) => v == null || v === "" || safeBlockRedirect(v) !== null, "block_redirect must be an http(s) URL"),
  notes,
});

const flowFilters = z
  .string()
  .trim()
  .max(4000)
  .nullable()
  .default(null)
  .refine((v) => {
    if (v == null || v === "") return true;
    try {
      const o = JSON.parse(v);
      if (!o || typeof o !== "object" || Array.isArray(o)) return false;
      return Object.entries(o).every(
        ([k, val]) =>
          ["country", "device", "sourceId", "subId"].includes(k) &&
          Array.isArray(val) &&
          val.every((x) => typeof x === "string" && x.length <= 128)
      );
    } catch {
      return false;
    }
  }, "filters must be JSON {country?,device?,sourceId?,subId?: string[]}");

export const flowSchema = z.object({
  campaign_id: idRef,
  name,
  offer_id: idRef,
  landing_id: idRef,
  is_default: bool01,
  state: z.enum(["active", "inactive"]).default("active"), // F3：inactive 不参与点击决策
  filters: flowFilters, // F3 二期：过滤条件（JSON 文本）
  weight: z.number().int().min(0).max(10_000).default(100), // 相对权重，0 = 不参与轮换
  position: z.number().int().min(0).max(10_000).default(0),
});

export const landingSchema = z.object({
  campaign_id: idRef,
  name,
  html: optionalText,
  type: z.enum(["local", "redirect", "preload", "action"]).default("local"),
});

export const sourceSchema = z.object({
  name,
  type: z.enum(["manual", "api", "cost_pull"]).default("manual"),
  api_config: optionalText, // 凭据引用 JSON，不存明文 secret
});

export const networkSchema = z.object({
  name,
  status,
  notes,
});

export const domainSchema = z.object({
  hostname: z
    .string()
    .trim()
    .max(253)
    .toLowerCase()
    .refine(
      (v) => /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(v),
      "hostname must be a valid domain"
    ),
  campaign_id: idRef,
  is_primary: bool01,
});

export interface EntityDef {
  table: string;
  schema: z.ZodType<Record<string, unknown>>;
  /** 可写列（固定顺序，决定 INSERT/UPDATE 占位符）。id/created_at/updated_at 由服务端管理。 */
  fields: string[];
}

export const ENTITIES = {
  offers: { table: "offers", schema: offerSchema, fields: ["name", "url", "currency", "payout", "status", "notes"] },
  campaigns: {
    table: "campaigns",
    schema: campaignSchema,
    fields: ["name", "default_offer_id", "default_source_id", "state", "blacklist", "whitelist", "list_mode", "block_redirect", "notes"],
  },
  flows: {
    table: "flows",
    schema: flowSchema,
    fields: ["campaign_id", "name", "offer_id", "landing_id", "is_default", "state", "filters", "weight", "position"],
  },
  landings: { table: "landings", schema: landingSchema, fields: ["campaign_id", "name", "html", "type"] },
  sources: { table: "sources", schema: sourceSchema, fields: ["name", "type", "api_config"] },
  networks: { table: "networks", schema: networkSchema, fields: ["name", "status", "notes"] },
  domains: { table: "domains", schema: domainSchema, fields: ["hostname", "campaign_id", "is_primary"] },
} satisfies Record<string, EntityDef>;

export type EntityName = keyof typeof ENTITIES;
export const ENTITY_NAMES = Object.keys(ENTITIES) as EntityName[];

export function getEntity(name: string): EntityDef | null {
  return (ENTITIES as Record<string, EntityDef>)[name] ?? null;
}

export interface EntityQuery {
  sql: string;
  params: unknown[];
}

export function insertEntity(def: EntityDef, id: string, row: Record<string, unknown>): EntityQuery {
  const cols = ["id", ...def.fields];
  const sql = `INSERT INTO ${def.table} (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`;
  return { sql, params: [id, ...def.fields.map((f) => row[f] ?? null)] };
}

export function updateEntity(def: EntityDef, id: string, row: Record<string, unknown>): EntityQuery {
  const sets = def.fields.map((f) => `${f} = ?`).join(", ");
  const sql = `UPDATE ${def.table} SET ${sets}, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ? AND archived_at IS NULL`;
  return { sql, params: [...def.fields.map((f) => row[f] ?? null), id] };
}

export function listEntity(def: EntityDef, limit: number, offset: number): EntityQuery {
  return {
    sql: `SELECT * FROM ${def.table} WHERE archived_at IS NULL ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`,
    params: [limit, offset],
  };
}

export function getEntityById(def: EntityDef, id: string): EntityQuery {
  return { sql: `SELECT * FROM ${def.table} WHERE id = ? AND archived_at IS NULL`, params: [id] };
}

/** F7 #7：软删除。只归档当前未归档行，重复归档返回 changes=0（路由回 404）。 */
export function archiveEntity(def: EntityDef, id: string): EntityQuery {
  return {
    sql: `UPDATE ${def.table} SET archived_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'),
            updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
          WHERE id = ? AND archived_at IS NULL`,
    params: [id],
  };
}

export function restoreEntity(def: EntityDef, id: string): EntityQuery {
  return {
    sql: `UPDATE ${def.table} SET archived_at = NULL,
            updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
          WHERE id = ? AND archived_at IS NOT NULL`,
    params: [id],
  };
}

export function purgeEntity(def: EntityDef, id: string): EntityQuery {
  return { sql: `DELETE FROM ${def.table} WHERE id = ? AND archived_at IS NOT NULL`, params: [id] };
}

export function listArchived(def: EntityDef): EntityQuery {
  return {
    sql: `SELECT * FROM ${def.table} WHERE archived_at IS NOT NULL ORDER BY archived_at DESC, id DESC`,
    params: [],
  };
}

export function countArchived(def: EntityDef): EntityQuery {
  return { sql: `SELECT COUNT(*) AS n FROM ${def.table} WHERE archived_at IS NOT NULL`, params: [] };
}

export function purgeExpired(def: EntityDef, cutoff: string): EntityQuery {
  return { sql: `DELETE FROM ${def.table} WHERE archived_at IS NOT NULL AND archived_at < ?`, params: [cutoff] };
}

export function purgeAllArchived(def: EntityDef): EntityQuery {
  return { sql: `DELETE FROM ${def.table} WHERE archived_at IS NOT NULL`, params: [] };
}
