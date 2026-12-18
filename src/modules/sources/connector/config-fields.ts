/**
 * sources/connector/config-fields.ts —— #1193 F2 连接器扩展字段（account/marketer/advertiser/authMode/apiVersion）
 * 的解析与校验纯函数；routes 写入端与测试共用同一套规则，保证写入/读取往返对称。
 *
 * 约束：
 * - 已有 3 个适配器（trillion / activerevenue / propellerads）不传这些字段时行为完全不变；
 * - 新增 5 个适配器保存时必须带齐各自必需 ID（避免保存成功但同步必失败）；
 * - authMode 只允许该平台声明过的模式；apiVersion 只允许 meta / tiktok，格式 v<major>[.<minor>]。
 */
import type { TrafficSourceAuthMode, TrafficSourceConnectorConfig, TrafficSourceConnectorKind } from "./types";

const SAFE_ID = /^[A-Za-z0-9_.-]{1,64}$/;
const SAFE_META_AD_ACCOUNT = /^(act_)?\d{1,32}$/;
const SAFE_API_VERSION = /^v\d{1,3}(\.\d{1,2})?$/;
const AUTH_MODES: readonly TrafficSourceAuthMode[] = ["token", "client_credentials", "password", "oauth"];

const ALLOWED_AUTH_MODES: Partial<Record<TrafficSourceConnectorKind, readonly TrafficSourceAuthMode[]>> = {
  taboola: ["client_credentials", "token"],
  outbrain: ["token", "password"],
  mgid: ["token"],
  meta: ["token", "oauth"],
  tiktok: ["token", "oauth"],
};

const REQUIRED_ID_FIELD: Partial<Record<TrafficSourceConnectorKind, "accountId" | "marketerId" | "advertiserId">> = {
  taboola: "accountId",
  outbrain: "marketerId",
  mgid: "accountId",
  meta: "advertiserId",
  tiktok: "advertiserId",
};

const ID_FIELDS = ["accountId", "marketerId", "advertiserId"] as const;
type IdField = (typeof ID_FIELDS)[number];
const API_VERSION_KINDS: readonly TrafficSourceConnectorKind[] = ["meta", "tiktok"];

export type FieldParseResult =
  { ok: true; value: Partial<TrafficSourceConnectorConfig> } | { ok: false; error: string };

function validId(kind: TrafficSourceConnectorKind, field: IdField, value: string): boolean {
  if (field === "advertiserId" && kind === "meta") return SAFE_META_AD_ACCOUNT.test(value);
  return SAFE_ID.test(value);
}

function parseIds(kind: TrafficSourceConnectorKind, body: Record<string, unknown>): FieldParseResult {
  const out: Partial<TrafficSourceConnectorConfig> = {};
  for (const field of ID_FIELDS) {
    const raw = body[field];
    if (raw === undefined || raw === null || raw === "") continue;
    const value = typeof raw === "string" ? raw.trim() : "";
    if (!value || !validId(kind, field, value)) {
      return { ok: false, error: `invalid ${field} (max 64 chars, letters/digits/._- only)` };
    }
    out[field] = value;
  }
  const required = REQUIRED_ID_FIELD[kind];
  if (required && !out[required]) return { ok: false, error: `${kind} requires ${required}` };
  return { ok: true, value: out };
}

function parseAuthMode(kind: TrafficSourceConnectorKind, body: Record<string, unknown>): FieldParseResult {
  const raw = body.authMode;
  if (raw === undefined || raw === null || raw === "") return { ok: true, value: {} };
  const allowed = ALLOWED_AUTH_MODES[kind];
  if (!allowed) return { ok: false, error: `authMode is not supported for ${kind}` };
  if (typeof raw !== "string" || !AUTH_MODES.includes(raw as TrafficSourceAuthMode)) {
    return { ok: false, error: "invalid authMode" };
  }
  const mode = raw as TrafficSourceAuthMode;
  if (!allowed.includes(mode)) return { ok: false, error: `authMode ${mode} is not supported for ${kind}` };
  return { ok: true, value: { authMode: mode } };
}

function parseApiVersion(kind: TrafficSourceConnectorKind, body: Record<string, unknown>): FieldParseResult {
  const raw = body.apiVersion;
  if (raw === undefined || raw === null || raw === "") return { ok: true, value: {} };
  if (!API_VERSION_KINDS.includes(kind)) return { ok: false, error: `apiVersion is not supported for ${kind}` };
  const value = typeof raw === "string" ? raw.trim() : "";
  if (!value || !SAFE_API_VERSION.test(value))
    return { ok: false, error: "invalid apiVersion (expected v<major>[.<minor>])" };
  return { ok: true, value: { apiVersion: value } };
}

/** 解析并合并新适配器扩展字段；kind 已由调用方校验为合法枚举。 */
export function parseConnectorTargetFields(
  kind: TrafficSourceConnectorKind,
  body: Record<string, unknown>,
): FieldParseResult {
  const merged: Partial<TrafficSourceConnectorConfig> = {};
  for (const part of [parseIds(kind, body), parseAuthMode(kind, body), parseApiVersion(kind, body)]) {
    if (!part.ok) return part;
    Object.assign(merged, part.value);
  }
  return { ok: true, value: merged };
}
