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

function rowVal<T extends Record<string, unknown>>(raw: unknown): T | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  return raw as T;
}

/** 校验 name：返回 trim 后字符串或错误。 */
function validateName(r: Record<string, unknown>, row: number): string | OfferImportError {
  const name = str(r.name, OFFER_IMPORT_MAX_NAME);
  if (name === null) {
    return { row, name: "", field: "name", message: `name must be a string (max ${OFFER_IMPORT_MAX_NAME})` };
  }
  if (name === "") {
    return { row, name: "", field: "name", message: "name is required" };
  }
  return name;
}

/** 校验 url：返回 trim 后字符串或错误。 */
function validateUrl(r: Record<string, unknown>, row: number, name: string): string | OfferImportError {
  const url = str(r.url, OFFER_IMPORT_MAX_URL);
  if (url === null) {
    return { row, name, field: "url", message: `url must be a string (max ${OFFER_IMPORT_MAX_URL})` };
  }
  if (url === "") {
    return { row, name, field: "url", message: "url is required" };
  }
  if (!validOfferUrl(url)) {
    return { row, name, field: "url", message: "url must be an absolute HTTP(S) URL with a hostname" };
  }
  return url;
}

/** 校验 status：空 → active；非法 → 错误。 */
function validateStatus(r: Record<string, unknown>, row: number, name: string): OfferImportStatus | OfferImportError {
  const rawStatus = r.status == null || r.status === "" ? "active" : str(r.status, 20);
  if (rawStatus === null || !(OFFER_IMPORT_STATUSES as readonly string[]).includes(rawStatus)) {
    return { row, name, field: "status", message: "status must be active|paused|archived" };
  }
  return rawStatus as OfferImportStatus;
}

/** 校验 network_id：空 → { ok:true, value:undefined }；非法 → { ok:false, error }。 */
function validateNetworkId(
  r: Record<string, unknown>,
  row: number,
  name: string,
): { ok: true; value: string | undefined } | { ok: false; error: OfferImportError } {
  const networkId = r.network_id == null || r.network_id === "" ? undefined : str(r.network_id, OFFER_IMPORT_MAX_ID);
  if (networkId === null) {
    return {
      ok: false,
      error: {
        row,
        name,
        field: "network_id",
        message: `network_id must be a string (max ${OFFER_IMPORT_MAX_ID})`,
      },
    };
  }
  return { ok: true, value: networkId };
}

/** 单行校验；返回 record 或首条错误（每行只报一个字段，减少噪音）。 */
export function validateOfferImportRow(
  raw: unknown,
  row: number,
): { rec: OfferImportRecord } | { error: OfferImportError } {
  const r = rowVal<Record<string, unknown>>(raw);
  if (!r) return { error: { row, name: "", message: "row must be an object" } };

  const maybeName = validateName(r, row);
  if (typeof maybeName !== "string") return { error: maybeName };

  const maybeUrl = validateUrl(r, row, maybeName);
  if (typeof maybeUrl !== "string") return { error: maybeUrl };

  const maybeStatus = validateStatus(r, row, maybeName);
  if (typeof maybeStatus !== "string") return { error: maybeStatus };

  const maybeNetwork = validateNetworkId(r, row, maybeName);
  if (!maybeNetwork.ok) return { error: maybeNetwork.error };

  return {
    rec: {
      name: maybeName,
      url: maybeUrl,
      status: maybeStatus,
      ...(maybeNetwork.value !== undefined ? { networkId: maybeNetwork.value } : {}),
    },
  };
}
