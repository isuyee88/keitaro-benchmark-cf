/**
 * sources/connector/routes.ts —— #928/#950/#951 流量源成本自动同步 Admin 路由（挂 /api/admin/sources 下）。
 *
 * 端点：
 * - GET  /:id/cost-connector          读配置（只含 secretRef，绝不返回明文密钥）
 * - PUT  /:id/cost-connector          写配置（校验 kind / secretRef 合法标识符，不接受明文密钥）
 * - GET  /:id/cost-connector/balance  只读拉取平台余额
 * - POST /:id/sync-costs              只读拉取花费（dryRun 默认 true；apply=true 时写回 cost_writeback_ledger 幂等账本）
 */
import type { Context, Hono } from "hono";
import type { Env } from "../../../types";
import { readJsonBody, preserveLastSyncFields } from "../../connector-shared/io";
import {
  deleteConnectorCredential,
  readConnectorCredentialMeta,
  readConnectorCredentialSecret,
  saveConnectorCredential,
  type StoredCredentialPayload,
} from "../../../lib/credential-vault";
import { isAllowedOutboundPostbackDestination } from "../../../lib/outbound-url";
import { upsertSyncJob } from "../../../lib/sync-jobs";
import { parseConnectorTargetFields } from "./config-fields";
import { persistSyncedCosts, resolveCampaignMapPatch, type SourceCostSyncLedgerResult } from "./cost-sync";
import { isValidIsoDate } from "./adapters/date-range";
import {
  isTrafficSourceConnectorKind,
  readSourceConnectorConfig,
  resolveTrafficSourceConnector,
  SOURCE_CONNECTOR_MAX_ROWS,
  writeSourceConnectorConfig,
} from "./registry";
import type { CostSyncRange, SourceCostRecord, SourceFetchContext, TrafficSourceConnectorConfig } from "./types";

const FETCH_TIMEOUT_MS = 10_000;
const SAFE_SECRET_REF = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const ALLOWED_SOURCE_SECRET_ENV_PREFIXES = [
  "SOURCE_COST_SECRET_",
  "TRILLION_",
  "ODDBYTES_",
  "SSP_API_",
  "PROPELLERADS_",
  "ACTIVEREVENUE_",
  "MGID_",
  "META_",
  "TABOOLA_",
  "TIKTOK_",
  "OUTBRAIN_",
] as const;

function isAllowedSourceSecretEnvRef(ref: string): boolean {
  if (!SAFE_SECRET_REF.test(ref)) return false;
  const upper = ref.toUpperCase();
  return ALLOWED_SOURCE_SECRET_ENV_PREFIXES.some((prefix) => upper.startsWith(prefix));
}

function originOfUrl(raw?: string | null): string {
  if (!raw) return "";
  try {
    return new URL(raw).origin.toLowerCase();
  } catch {
    return "";
  }
}

type SourceConnectorCtx = Context<{ Bindings: Env }>;

function timedFetch(): SourceFetchContext["fetch"] {
  return async (url, init) => {
    if (!isAllowedOutboundPostbackDestination(url)) {
      throw new Error("blocked outbound connector url");
    }
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), FETCH_TIMEOUT_MS);
    try {
      const res = await fetch(url, {
        method: init?.method ?? "GET",
        headers: init?.headers,
        body: init?.body,
        signal: ac.signal,
      });
      return { ok: res.ok, status: res.status, text: () => res.text(), headers: res.headers };
    } finally {
      clearTimeout(timer);
    }
  };
}

/** 按 ref 语义从加密存储里取凭据：refresh → refreshToken；client_id/app_id/user → username；secret/pass → password；其余 → apiToken。 */
function resolveStoredSecret(stored: StoredCredentialPayload, ref: string): string | undefined {
  const lower = ref.toLowerCase();
  if (lower.includes("refresh")) return stored.refreshToken?.trim() || undefined;
  if (isClientIdRef(lower) && stored.username?.trim()) return stored.username.trim();
  if (isSecretRefName(lower) && stored.password?.trim()) return stored.password.trim();
  return stored.apiToken?.trim() || undefined;
}

function isClientIdRef(lower: string): boolean {
  return (
    lower.includes("user") ||
    lower.includes("client_id") ||
    lower.includes("clientid") ||
    lower.includes("app_id") ||
    lower.includes("appid")
  );
}

function isSecretRefName(lower: string): boolean {
  return lower.includes("pass") || lower.includes("secret");
}

function makeFetchContext(env: Env, stored?: StoredCredentialPayload | null): SourceFetchContext {
  const envMap = env as unknown as Record<string, unknown>;
  return {
    fetch: timedFetch(),
    resolveSecret: (ref: string) => {
      // 1. 优先读取 D1 加密存储的平台凭证（单源独立 Token / 用户名密码）
      const fromStored = stored ? resolveStoredSecret(stored, ref) : undefined;
      if (fromStored) return fromStored;
      // 2. 兜底回退 Worker 环境变量/Secret（仅限白名单前缀，阻断读取 ADMIN_JWT_SECRET / CREDENTIAL_VAULT_KEY 等核心密钥）
      if (!isAllowedSourceSecretEnvRef(ref)) return undefined;
      const value = envMap[ref];
      return typeof value === "string" && value.trim() ? value.trim() : undefined;
    },
    maxRows: SOURCE_CONNECTOR_MAX_ROWS,
  };
}

async function readJson(c: SourceConnectorCtx): Promise<Record<string, unknown>> {
  return readJsonBody(c);
}

function safeRef(v: unknown): string | undefined {
  if (typeof v !== "string") return undefined;
  const s = v.trim();
  return SAFE_SECRET_REF.test(s) ? s : undefined;
}

function parseDateRange(from: unknown, to: unknown): CostSyncRange {
  const today = new Date().toISOString().slice(0, 10);
  const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
  const fromRaw = typeof from === "string" ? from.trim() : "";
  const toRaw = typeof to === "string" ? to.trim() : "";
  const f = isValidIsoDate(fromRaw) ? fromRaw : yesterday;
  const t = isValidIsoDate(toRaw) ? toRaw : today;
  return f <= t ? { from: f, to: t } : { from: t, to: f };
}

function summarizeCosts(rows: SourceCostRecord[]) {
  const totalSpend = rows.reduce((sum, r) => sum + r.spend, 0);
  const totalClicks = rows.reduce((sum, r) => sum + r.clicks, 0);
  const campaigns = new Set(rows.map((r) => r.externalCampaignId)).size;
  const zones = new Set(rows.map((r) => r.zoneId).filter(Boolean)).size;
  return {
    rows: rows.length,
    campaigns,
    zones,
    totalClicks,
    totalSpend: Number(totalSpend.toFixed(6)),
    currency: rows[0]?.currency ?? "USD",
  };
}

/**
 * #1193：平台花费 → 成本账本投影已迁至 ./cost-sync.ts（键对齐内部 campaignId、金额同源、
 * 未映射汇总可见）。本文件只保留路由与配置校验。
 */

function parseOptionalBaseUrl(raw: unknown): { ok: true; value?: string } | { ok: false; error: string } {
  if (typeof raw !== "string" || !raw.trim()) return { ok: true };
  const url = raw.trim();
  if (!/^https:\/\/[^/\s]+/i.test(url) || url.length > 512 || !isAllowedOutboundPostbackDestination(url)) {
    return { ok: false, error: "baseUrl must be a public https:// URL" };
  }
  return { ok: true, value: url };
}

function parseOptionalCurrency(raw: unknown): string | undefined {
  return typeof raw === "string" && /^[A-Za-z]{3}$/.test(raw.trim()) ? raw.trim().toUpperCase() : undefined;
}

function parseOptionalRef(raw: unknown, field: string): { ok: true; value?: string } | { ok: false; error: string } {
  if (raw === undefined) return { ok: true };
  const value = safeRef(raw);
  if (!value || !isAllowedSourceSecretEnvRef(value)) {
    return { ok: false, error: `invalid ${field} (must match allowed connector env prefix)` };
  }
  return { ok: true, value };
}

function parseSyncPolicy(body: Record<string, unknown>) {
  const syncMode = body.syncMode === "scheduled" ? ("scheduled" as const) : ("manual" as const);
  const rawInterval = Number(body.syncIntervalMinutes);
  const syncIntervalMinutes = [15, 30, 60, 360, 1440].includes(rawInterval) ? rawInterval : 60;
  const updatePolicy = body.updatePolicy === "preview_only" ? ("preview_only" as const) : ("upsert" as const);
  return { syncMode, syncIntervalMinutes, updatePolicy };
}

function preserveLastSync(prev?: TrafficSourceConnectorConfig | null) {
  return preserveLastSyncFields(prev);
}

function parseConnectorPayload(
  body: Record<string, unknown>,
  prev?: TrafficSourceConnectorConfig | null,
): { ok: true; cfg: TrafficSourceConnectorConfig } | { ok: false; error: string } {
  if (!isTrafficSourceConnectorKind(body.kind)) {
    return { ok: false, error: "unsupported traffic source connector kind" };
  }
  const refs = [
    parseOptionalRef(body.secretRef, "secretRef"),
    parseOptionalRef(body.usernameRef, "usernameRef"),
    parseOptionalRef(body.passwordRef, "passwordRef"),
    parseOptionalRef(body.refreshTokenRef, "refreshTokenRef"),
  ];
  const badRef = refs.find((r) => !r.ok);
  if (badRef && !badRef.ok) return badRef;
  const target = parseConnectorTargetFields(body.kind, body);
  if (!target.ok) return target;
  const baseUrl = parseOptionalBaseUrl(body.baseUrl);
  if (!baseUrl.ok) return baseUrl;
  const currency = parseOptionalCurrency(body.currency);
  // 外部 campaign id → 内部 campaignId 映射：payload 省略时保留既有（UI 只提交部分字段）。
  const campaignMap = resolveCampaignMapPatch(body.campaignMap, prev?.campaignMap);
  if (!campaignMap.ok) return campaignMap;
  const [secretRef, usernameRef, passwordRef, refreshTokenRef] = refs.map((r) => (r.ok ? r.value : undefined));
  return {
    ok: true,
    cfg: {
      kind: body.kind,
      ...target.value,
      ...(baseUrl.value ? { baseUrl: baseUrl.value } : {}),
      ...(secretRef ? { secretRef } : {}),
      ...(usernameRef ? { usernameRef } : {}),
      ...(passwordRef ? { passwordRef } : {}),
      ...(refreshTokenRef ? { refreshTokenRef } : {}),
      ...(currency ? { currency } : {}),
      ...(campaignMap.value ? { campaignMap: campaignMap.value } : {}),
      ...parseSyncPolicy(body),
      ...preserveLastSync(prev),
    },
  };
}

function extractInlineCredentials(body: Record<string, unknown>): StoredCredentialPayload | null {
  const apiToken = typeof body.apiToken === "string" ? body.apiToken.trim() : "";
  const username = typeof body.username === "string" ? body.username.trim() : "";
  const password = typeof body.password === "string" ? body.password.trim() : "";
  const refreshToken = typeof body.refreshToken === "string" ? body.refreshToken.trim() : "";
  if (!apiToken && !username && !password && !refreshToken) return null;
  return {
    ...(apiToken ? { apiToken } : {}),
    ...(username ? { username } : {}),
    ...(password ? { password } : {}),
    ...(refreshToken ? { refreshToken } : {}),
  };
}

export interface SourceCostSyncOutcome {
  ok: true;
  dryRun: boolean;
  range: CostSyncRange;
  summary: ReturnType<typeof summarizeCosts>;
  rows?: SourceCostRecord[];
  ledger?: SourceCostSyncLedgerResult;
}

export async function runSourceCostSync(
  env: Env,
  sourceId: string,
  opts: { from?: unknown; to?: unknown; apply?: boolean } = {},
): Promise<SourceCostSyncOutcome | { ok: false; status: 400 | 502; error: string }> {
  const cfg = await readSourceConnectorConfig(env.DOMAIN_CONFIG_CACHE, sourceId);
  if (!cfg) return { ok: false, status: 400, error: "cost connector not configured" };
  const range = parseDateRange(opts.from, opts.to);
  const connector = resolveTrafficSourceConnector(cfg.kind);
  const stored = env.DB ? await readConnectorCredentialSecret(env.DB, env, "source", sourceId) : null;
  let rows: SourceCostRecord[];
  try {
    rows = await connector.fetchCosts(cfg, makeFetchContext(env, stored), range);
  } catch (e) {
    const error = e instanceof Error ? e.message : "cost sync failed";
    await writeSourceConnectorConfig(env.DOMAIN_CONFIG_CACHE, sourceId, {
      ...cfg,
      lastSyncedAt: new Date().toISOString(),
      lastSyncStatus: "error",
      lastSyncSummary: error.slice(0, 120),
    }).catch(() => {});
    return { ok: false, status: 502, error };
  }
  const summary = summarizeCosts(rows);
  const shouldApply = opts.apply === true && cfg.updatePolicy !== "preview_only";
  if (!shouldApply || rows.length === 0) {
    if (opts.apply === true && rows.length === 0) {
      await writeSourceConnectorConfig(env.DOMAIN_CONFIG_CACHE, sourceId, {
        ...cfg,
        lastSyncedAt: new Date().toISOString(),
        lastSyncStatus: "ok",
        lastSyncSummary: "0 rows · $0",
      }).catch(() => {});
    }
    return { ok: true, dryRun: true, range, summary, rows: rows.slice(0, 100) };
  }
  const persisted = await persistSyncedCosts(env, sourceId, cfg, range, rows);
  // 未映射金额进同步摘要（UI 的 Last sync 行可见），不静默丢。
  const unmappedNote =
    persisted.unmappedSpend > 0 ? ` · $${persisted.unmappedSpend} unmapped (${persisted.unmappedRows} rows)` : "";
  await writeSourceConnectorConfig(env.DOMAIN_CONFIG_CACHE, sourceId, {
    ...cfg,
    lastSyncedAt: new Date().toISOString(),
    lastSyncStatus: "ok",
    lastSyncSummary: `${summary.rows} rows · $${summary.totalSpend}${unmappedNote}`,
  });
  return { ok: true, dryRun: false, range, summary, ledger: persisted };
}

export function registerSourceConnectorRoutes(r: Hono<{ Bindings: Env }>): void {
  r.get("/:id/cost-connector", async (c) => {
    const id = c.req.param("id");
    const [cfg, credMeta] = await Promise.all([
      readSourceConnectorConfig(c.env.DOMAIN_CONFIG_CACHE, id),
      c.env.DB
        ? readConnectorCredentialMeta(c.env.DB, "source", id)
        : Promise.resolve({ hasStoredCredential: false, hint: "", updatedAt: null }),
    ]);
    return c.json({ ok: true, connector: cfg, credential: credMeta });
  });

  r.put("/:id/cost-connector", async (c) => {
    const id = c.req.param("id");
    const body = await readJson(c);
    const prev = await readSourceConnectorConfig(c.env.DOMAIN_CONFIG_CACHE, id);
    const parsed = parseConnectorPayload(body, prev);
    if (!parsed.ok) return c.json({ ok: false, status: 400, error: parsed.error }, 400);
    let credMeta = c.env.DB
      ? await readConnectorCredentialMeta(c.env.DB, "source", id)
      : { hasStoredCredential: false, hint: "", updatedAt: null };
    if (c.env.DB) {
      const inline = extractInlineCredentials(body);
      const baseUrlOriginChanged = Boolean(prev) && originOfUrl(prev?.baseUrl) !== originOfUrl(parsed.cfg.baseUrl);
      if (body.clearCredential === true || (baseUrlOriginChanged && !inline)) {
        await deleteConnectorCredential(c.env.DB, "source", id);
        credMeta = { hasStoredCredential: false, hint: "", updatedAt: null };
      } else if (inline) {
        credMeta = await saveConnectorCredential(c.env.DB, c.env, "source", id, parsed.cfg.kind, inline);
      }
      await upsertSyncJob(c.env.DB, {
        id: `source_cost:${id}`,
        kind: "source_cost",
        targetId: id,
        schedule: `${parsed.cfg.syncIntervalMinutes ?? 60}m`,
        enabled: parsed.cfg.syncMode === "scheduled",
      }).catch(() => {});
    }
    await writeSourceConnectorConfig(c.env.DOMAIN_CONFIG_CACHE, id, parsed.cfg);
    return c.json({ ok: true, connector: parsed.cfg, credential: credMeta });
  });

  r.get("/:id/cost-connector/balance", async (c) => {
    const sourceId = c.req.param("id");
    const cfg = await readSourceConnectorConfig(c.env.DOMAIN_CONFIG_CACHE, sourceId);
    if (!cfg) return c.json({ ok: false, status: 400, error: "cost connector not configured" }, 400);
    const connector = resolveTrafficSourceConnector(cfg.kind);
    if (!connector.capabilities.has("balance") || !connector.fetchBalance) {
      return c.json({ ok: false, status: 400, error: `${cfg.kind} does not support balance` }, 400);
    }
    try {
      const stored = c.env.DB ? await readConnectorCredentialSecret(c.env.DB, c.env, "source", sourceId) : null;
      const balance = await connector.fetchBalance(cfg, makeFetchContext(c.env, stored));
      if (!balance) return c.json({ ok: false, status: 502, error: "invalid balance payload" }, 502);
      return c.json({ ok: true, ...balance });
    } catch (e) {
      return c.json({ ok: false, status: 502, error: e instanceof Error ? e.message : "balance fetch failed" }, 502);
    }
  });

  r.post("/:id/sync-costs", async (c) => {
    const sourceId = c.req.param("id");
    const body = await readJson(c);
    const outcome = await runSourceCostSync(c.env, sourceId, {
      from: body.from,
      to: body.to,
      apply: body.apply === true,
    });
    if (!outcome.ok) return c.json(outcome, outcome.status);
    return c.json(outcome);
  });
}
