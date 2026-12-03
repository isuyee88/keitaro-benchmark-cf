// offer-import.ts —— Offer CSV 批量导入的后端契约（#544 K4, W-E E1）。
// 与 import-conversions 同风格：行级校验 → 幂等 upsert（update-or-create）。
// 幂等键 = name + network_id（null 表示无网络），与既有 /api/admin/offers/import 的判重键一致。
// 本模块只做纯校验/常量（不触 D1），写逻辑在 admin.ts 复用 createEntityObject / updateEntityObject。
import { validOfferUrl } from "./offer-url";

/** 单请求最大数据行数（不含表头）。相对每行逐行建/写，控制在 Worker 单请求预算内。 */
export const OFFER_IMPORT_MAX_ROWS = 5000;

/** Status 枚举，与 offers 表 status 列及 offerSchema 对齐。空值 → 默认 active。 */
export const OFFER_IMPORT_STATUSES = ["active", "paused", "archived"] as const;
export type OfferImportStatus = (typeof OFFER_IMPORT_STATUSES)[number];

/** 单字段长度上限，与 offerSchema 对应（name≤200 / url≤2048 / network_id≤128）。 */
export const OFFER_IMPORT_MAX_NAME = 200;
export const OFFER_IMPORT_MAX_URL = 2048;
export const OFFER_IMPORT_MAX_ID = 128;

export interface OfferImportError {
  /** 文件内数据行号（1 起，不含表头）。 */
  row: number;
  /** 该行原始 name（缺失为空串，便于回执定位）。 */
  name: string;
  field?: string;
  message: string;
}

export interface OfferImportRecord {
  name: string;
  url: string;
  status: OfferImportStatus;
  /** 关联 Affiliate Network（null=无）。 */
  networkId?: string;
}

function str(v: unknown, max: number): string | null {
  if (v === undefined || v === null) return "";
  if (typeof v !== "string" && typeof v !== "number") return null;
  const s = String(v).trim();
  return s.length <= max ? s : null;
}

/** 单行校验；返回 record 或首条错误（每行只报一个字段，减少噪音）。 */
export function validateOfferImportRow(
  raw: unknown,
  row: number,
): { rec: OfferImportRecord } | { error: OfferImportError } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { error: { row, name: "", message: "row must be an object" } };
  }
  const r = raw as Record<string, unknown>;
  const name = str(r.name, OFFER_IMPORT_MAX_NAME);
  if (name === null) {
    return { error: { row, name: "", field: "name", message: `name must be a string (max ${OFFER_IMPORT_MAX_NAME})` } };
  }
  if (name === "") {
    return { error: { row, name: "", field: "name", message: "name is required" } };
  }
  const url = str(r.url, OFFER_IMPORT_MAX_URL);
  if (url === null) {
    return { error: { row, name, field: "url", message: `url must be a string (max ${OFFER_IMPORT_MAX_URL})` } };
  }
  if (url === "") {
    return { error: { row, name, field: "url", message: "url is required" } };
  }
  if (!validOfferUrl(url)) {
    return {
      error: { row, name, field: "url", message: "url must be an absolute HTTP(S) URL with a hostname" },
    };
  }
  // status：空 → active（与 offerSchema default 一致）。
  const rawStatus = r.status == null || r.status === "" ? "active" : str(r.status, 20);
  if (rawStatus === null || !(OFFER_IMPORT_STATUSES as readonly string[]).includes(rawStatus)) {
    return { error: { row, name, field: "status", message: "status must be active|paused|archived" } };
  }
  const networkId = r.network_id == null || r.network_id === "" ? undefined : str(r.network_id, OFFER_IMPORT_MAX_ID);
  if (networkId === null) {
    return {
      error: { row, name, field: "network_id", message: `network_id must be a string (max ${OFFER_IMPORT_MAX_ID})` },
    };
  }
  return {
    rec: {
      name,
      url,
      status: rawStatus as OfferImportStatus,
      ...(networkId !== undefined ? { networkId } : {}),
    },
  };
}
