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
import { applyCostWriteback, type ClickCostInput, type CostWritebackRequest } from "../../../lib/cost-writeback";
import { insertCostLedgerRow, toCostLedgerRow } from "../../../lib/cost-ledger";
import {
  deleteConnectorCredential,
  readConnectorCredentialMeta,
  readConnectorCredentialSecret,
  saveConnectorCredential,
  type StoredCredentialPayload,
} from "../../../lib/credential-vault";
import { upsertSyncJob } from "../../../lib/sync-jobs";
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
const SAFE_DATE = /^\d{4}-\d{2}-\d{2}$/;

type SourceConnectorCtx = Context<{ Bindings: Env }>;

function timedFetch(): SourceFetchContext["fetch"] {
  return async (url, init) => {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), FETCH_TIMEOUT_MS);
    try {
      const res = await fetch(url, {
        method: init?.method ?? "GET",
        headers: init?.headers,
        body: init?.body,
        signal: ac.signal,
      });
      return { ok: res.ok, status: res.status, text: () => res.text() };
    } finally {
      clearTimeout(timer);
    }
  };
}

function makeFetchContext(env: Env, stored?: StoredCredentialPayload | null): SourceFetchContext {
  const envMap = env as unknown as Record<string, unknown>;
  return {
    fetch: timedFetch(),
    resolveSecret: (ref: string) => {
      // 1. 优先读取 D1 加密存储的平台凭证（单源独立 Token / 用户名密码）
      if (stored) {
        const lower = ref.toLowerCase();
        if (lower.includes("user") && stored.username?.trim()) return stored.username.trim();
        if (lower.includes("pass") && stored.password?.trim()) return stored.password.trim();
        if (stored.apiToken?.trim()) return stored.apiToken.trim();
      }
      // 2. 兜底回退 Worker 环境变量/Secret（兼容历史配置）
      if (!SAFE_SECRET_REF.test(ref)) return undefined;
      const value = envMap[ref];
      return typeof value === "string" && value.trim() ? value.trim() : undefined;
    },
    maxRows: SOURCE_CONNECTOR_MAX_ROWS,
  };
}

async function readJson(c: SourceConnectorCtx): Promise<Record<string, unknown>> {
  try {
    const body = await c.req.json();
    return body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function safeRef(v: unknown): string | undefined {
  if (typeof v !== "string") return undefined;
  const s = v.trim();
  return SAFE_SECRET_REF.test(s) ? s : undefined;
}

function parseDateRange(from: unknown, to: unknown): CostSyncRange {
  const today = new Date().toISOString().slice(0, 10);
  const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
  const f = typeof from === "string" && SAFE_DATE.test(from.trim()) ? from.trim() : yesterday;
  const t = typeof to === "string" && SAFE_DATE.test(to.trim()) ? to.trim() : today;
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

/** 把平台花费记录投影成幂等成本回写请求，复用既有 cost_writeback_ledger（零新表、零重复累加）。 */
async function persistSyncedCosts(
  env: Env,
  sourceId: string,
  cfg: TrafficSourceConnectorConfig,
  range: CostSyncRange,
  rows: SourceCostRecord[],
): Promise<{ fingerprint: string; inserted: boolean; totalCorrected: number }> {
  const totalSpend = rows.reduce((s, r) => s + r.spend, 0);
  const totalClicks = rows.reduce((s, r) => s + r.clicks, 0);
  const avgCpc = totalClicks > 0 ? Number((totalSpend / totalClicks).toFixed(6)) : 0;

  const clicks: ClickCostInput[] = rows.map((r, i) => ({
    clickId: `sync:${cfg.kind}:${sourceId}:${r.date}:${r.externalCampaignId}:${r.zoneId ?? "all"}:${i}`,
    isBot: false,
    originalCost: 0,
    key: r.zoneId ? `${r.externalCampaignId}:${r.zoneId}` : r.externalCampaignId,
  }));

  const request: CostWritebackRequest = {
    fromISO: `${range.from}T00:00:00.000Z`,
    untilISO: `${range.to}T23:59:59.999Z`,
    filters: { sourceId, connector: cfg.kind },
    basis: { model: "cpc", staticCost: avgCpc, costAuto: false },
    source: "explicit",
    explicitCost: avgCpc,
    skipBotCost: false,
    operator: `source-connector:${cfg.kind}`,
  };

  const resolution = await applyCostWriteback(env.DB, request, clicks, {
    basis: request.basis,
    skipBotCost: false,
  });
  // 覆写账本汇总为真实平台花费（按行 spend 精准对齐，避免 avgCpc 舍入误差）。
  const ledgerRow = toCostLedgerRow(resolution, { skipBotCost: false });
  ledgerRow.totalCorrected = Number(totalSpend.toFixed(6));
  ledgerRow.clicksCount = totalClicks;
  const { inserted } = await insertCostLedgerRow(env.DB, ledgerRow);
  return { fingerprint: resolution.fingerprint, inserted, totalCorrected: ledgerRow.totalCorrected };
}

function parseOptionalBaseUrl(raw: unknown): { ok: true; value?: string } | { ok: false; error: string } {
  if (typeof raw !== "string" || !raw.trim()) return { ok: true };
  const url = raw.trim();
  if (!/^https:\/\/[^/\s]+/i.test(url) || url.length > 512) return { ok: false, error: "baseUrl must be https://" };
  return { ok: true, value: url };
}

function parseOptionalCurrency(raw: unknown): string | undefined {
  return typeof raw === "string" && /^[A-Za-z]{3}$/.test(raw.trim()) ? raw.trim().toUpperCase() : undefined;
}

function parseOptionalRef(raw: unknown, field: string): { ok: true; value?: string } | { ok: false; error: string } {
  if (raw === undefined) return { ok: true };
  const value = safeRef(raw);
  return value ? { ok: true, value } : { ok: false, error: `invalid ${field} (must be env var name)` };
}

function parseSyncPolicy(body: Record<string, unknown>) {
  const syncMode = body.syncMode === "scheduled" ? ("scheduled" as const) : ("manual" as const);
  const rawInterval = Number(body.syncIntervalMinutes);
  const syncIntervalMinutes = [15, 30, 60, 360, 1440].includes(rawInterval) ? rawInterval : 60;
  const updatePolicy = body.updatePolicy === "preview_only" ? ("preview_only" as const) : ("upsert" as const);
  return { syncMode, syncIntervalMinutes, updatePolicy };
}

function preserveLastSync(prev?: TrafficSourceConnectorConfig | null) {
  return {
    ...(prev?.lastSyncedAt ? { lastSyncedAt: prev.lastSyncedAt } : {}),
    ...(prev?.lastSyncStatus ? { lastSyncStatus: prev.lastSyncStatus } : {}),
    ...(prev?.lastSyncSummary ? { lastSyncSummary: prev.lastSyncSummary } : {}),
  };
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
  ];
  const badRef = refs.find((r) => !r.ok);
  if (badRef && !badRef.ok) return badRef;
  const baseUrl = parseOptionalBaseUrl(body.baseUrl);
  if (!baseUrl.ok) return baseUrl;
  const currency = parseOptionalCurrency(body.currency);
  const [secretRef, usernameRef, passwordRef] = refs.map((r) => (r.ok ? r.value : undefined));
  return {
    ok: true,
    cfg: {
      kind: body.kind,
      ...(baseUrl.value ? { baseUrl: baseUrl.value } : {}),
      ...(secretRef ? { secretRef } : {}),
      ...(usernameRef ? { usernameRef } : {}),
      ...(passwordRef ? { passwordRef } : {}),
      ...(currency ? { currency } : {}),
      ...parseSyncPolicy(body),
      ...preserveLastSync(prev),
    },
  };
}

function extractInlineCredentials(body: Record<string, unknown>): StoredCredentialPayload | null {
  const apiToken = typeof body.apiToken === "string" ? body.apiToken.trim() : "";
  const username = typeof body.username === "string" ? body.username.trim() : "";
  const password = typeof body.password === "string" ? body.password.trim() : "";
  if (!apiToken && !username && !password) return null;
  return { ...(apiToken ? { apiToken } : {}), ...(username ? { username } : {}), ...(password ? { password } : {}) };
}

export interface SourceCostSyncOutcome {
  ok: true;
  dryRun: boolean;
  range: CostSyncRange;
  summary: ReturnType<typeof summarizeCosts>;
  rows?: SourceCostRecord[];
  ledger?: Awaited<ReturnType<typeof persistSyncedCosts>>;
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
  await writeSourceConnectorConfig(env.DOMAIN_CONFIG_CACHE, sourceId, {
    ...cfg,
    lastSyncedAt: new Date().toISOString(),
    lastSyncStatus: "ok",
    lastSyncSummary: `${summary.rows} rows · $${summary.totalSpend}`,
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
      if (body.clearCredential === true) {
        await deleteConnectorCredential(c.env.DB, "source", id);
        credMeta = { hasStoredCredential: false, hint: "", updatedAt: null };
      } else {
        const inline = extractInlineCredentials(body);
        if (inline) {
          credMeta = await saveConnectorCredential(c.env.DB, c.env, "source", id, parsed.cfg.kind, inline);
        }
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
