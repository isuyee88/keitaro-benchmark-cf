// routes/cost.ts —— #135 成本回写路由（生产由 app.ts 的 /api/admin/* requireAdmin 覆盖鉴权）。
// POST /writeback  POST /api/admin/cost/writeback
//   body: { fromISO, untilISO?, filters?, basis:{model,staticCost?,costAuto?}, source,
//           explicitCost?, skipBotCost?, clicks:[{clickId,isBot,originalCost,key}] }
//   幂等：同 scope 同口径（basis_fingerprint）重复提交 → auditInserted=0、账本不新增行。
//   #1193 F11：cpv 账本行写 cost_writeback_ledger_v2；账本写入失败返回 502（审计已落，重试幂等）。
//   审计：admin_logs category=cost_writeback（谁 = 鉴权 sub，何时 = created_at，口径 = basis/source）。
// GET  /writeback?fingerprint=   回读单条账本
// GET  /writeback/list?from=&until=&limit=   按时段列出账本
import { Hono } from "hono";

import type { Env } from "../types";
import { bearerToken } from "../lib/auth";
import { verifyJwt } from "../lib/jwt";
import { COST_MODELS, type ClickCostBasis } from "../lib/cost-model";
import { applyCostWriteback, type ClickCostInput, type CostWritebackRequest } from "../lib/cost-writeback";
import { getCostLedgerByFingerprint, insertCostLedgerRow, listCostLedgers, toCostLedgerRow } from "../lib/cost-ledger";

export const cost = new Hono<{ Bindings: Env }>();

const SOURCES: ReadonlyArray<CostWritebackRequest["source"]> = ["auto_param", "static", "explicit"];
const MAX_FILTERS = 10;

function isValidISO(v: unknown): v is string {
  return typeof v === "string" && /^\d{4}-\d{2}-\d{2}T/.test(v) && !Number.isNaN(Date.parse(v));
}
function isFiniteNonNeg(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v) && v >= 0;
}

interface WritebackInput {
  request: CostWritebackRequest;
  clicks: ClickCostInput[];
}

function parseWritebackBasis(rawBasis: unknown): { ok: true; value: ClickCostBasis } | { ok: false; error: string } {
  if (!rawBasis || typeof rawBasis !== "object") return { ok: false, error: "basis required" };
  const basisRaw = rawBasis as Record<string, unknown>;
  if (typeof basisRaw.model !== "string" || !(COST_MODELS as readonly string[]).includes(basisRaw.model))
    return { ok: false, error: `basis.model must be one of ${COST_MODELS.join(",")}` };
  const staticCost = basisRaw.staticCost === undefined ? 0 : (basisRaw.staticCost as number);
  if (!isFiniteNonNeg(staticCost)) return { ok: false, error: "basis.staticCost must be a non-negative finite number" };
  if (basisRaw.costAuto !== undefined && typeof basisRaw.costAuto !== "boolean")
    return { ok: false, error: "basis.costAuto must be a boolean" };
  return {
    ok: true,
    value: { model: basisRaw.model as ClickCostBasis["model"], staticCost, costAuto: basisRaw.costAuto === true },
  };
}

function parseWritebackFilters(
  rawFilters: unknown,
): { ok: true; value?: Record<string, string> } | { ok: false; error: string } {
  if (rawFilters === undefined || rawFilters === null) return { ok: true };
  if (!rawFilters || typeof rawFilters !== "object" || Array.isArray(rawFilters))
    return { ok: false, error: "filters must be an object of { dim: value }" };
  const entries = Object.entries(rawFilters as Record<string, unknown>);
  if (entries.length === 0 || entries.length > MAX_FILTERS)
    return { ok: false, error: `filters must have 1..${MAX_FILTERS} entries` };
  const out: Record<string, string> = {};
  for (const [k, v] of entries) {
    if (k.length > 64) return { ok: false, error: "filter dimension key too long (max 64)" };
    if (typeof v !== "string" || !v || v.length > 128)
      return { ok: false, error: "filter value must be a non-empty string (max 128)" };
    out[k] = v;
  }
  return { ok: true, value: out };
}

function parseWritebackClicks(
  rawClicks: unknown,
): { ok: true; value: ClickCostInput[] } | { ok: false; error: string } {
  if (!Array.isArray(rawClicks) || rawClicks.length === 0)
    return { ok: false, error: "clicks must be a non-empty array" };
  if (rawClicks.length > 50_000) return { ok: false, error: "clicks too large (max 50000)" };
  const clicks: ClickCostInput[] = [];
  for (const c of rawClicks) {
    if (!c || typeof c !== "object") return { ok: false, error: "each click must be an object" };
    const row = c as Record<string, unknown>;
    if (typeof row.clickId !== "string" || !row.clickId)
      return { ok: false, error: "click.clickId required (non-empty string)" };
    if (typeof row.isBot !== "boolean") return { ok: false, error: "click.isBot must be a boolean" };
    if (!isFiniteNonNeg(row.originalCost)) return { ok: false, error: "click.originalCost must be non-negative" };
    if (typeof row.key !== "string" || !row.key || row.key.length > 256)
      return { ok: false, error: "click.key required (non-empty string, max 256)" };
    clicks.push({ clickId: row.clickId, isBot: row.isBot, originalCost: row.originalCost, key: row.key });
  }
  return { ok: true, value: clicks };
}

function parseWritebackRange(
  fromRaw: unknown,
  untilRaw: unknown,
): { ok: true; fromISO: string; untilISO?: string } | { ok: false; error: string } {
  if (!isValidISO(fromRaw)) return { ok: false, error: "fromISO must be an ISO-8601 timestamp" };
  if (untilRaw === undefined || untilRaw === null) return { ok: true, fromISO: fromRaw as string };
  if (!isValidISO(untilRaw)) return { ok: false, error: "untilISO must be an ISO-8601 timestamp" };
  if (Date.parse(untilRaw as string) <= Date.parse(fromRaw as string))
    return { ok: false, error: "untilISO must be after fromISO" };
  return { ok: true, fromISO: fromRaw as string, untilISO: untilRaw as string };
}

/** 校验并归一请求体 → 合法返回 request+clicks，非法返回错误文案（路由转 400）。 */
function parseWritebackBody(raw: unknown): { ok: true; value: WritebackInput } | { ok: false; error: string } {
  if (!raw || typeof raw !== "object") return { ok: false, error: "JSON object body required" };
  const b = raw as Record<string, unknown>;
  const range = parseWritebackRange(b.fromISO, b.untilISO);
  if (!range.ok) return range;
  const basis = parseWritebackBasis(b.basis);
  if (!basis.ok) return basis;
  if (typeof b.source !== "string" || !(SOURCES as readonly string[]).includes(b.source))
    return { ok: false, error: `source must be one of ${SOURCES.join(",")}` };
  const source = b.source as CostWritebackRequest["source"];
  if (source === "explicit" && !isFiniteNonNeg(b.explicitCost))
    return { ok: false, error: "explicitCost (non-negative) required when source=explicit" };
  if (b.skipBotCost !== undefined && typeof b.skipBotCost !== "boolean")
    return { ok: false, error: "skipBotCost must be a boolean" };
  const filters = parseWritebackFilters(b.filters);
  if (!filters.ok) return filters;
  const clicks = parseWritebackClicks(b.clicks);
  if (!clicks.ok) return clicks;

  const request: CostWritebackRequest = {
    fromISO: range.fromISO,
    untilISO: range.untilISO,
    basis: basis.value,
    source,
    skipBotCost: b.skipBotCost === true,
    operator: "admin",
  };
  if (filters.value) request.filters = filters.value;
  if (source === "explicit") request.explicitCost = b.explicitCost as number;
  return { ok: true, value: { request, clicks: clicks.value } };
}

async function operatorOf(secret: string | undefined, header: string | undefined): Promise<string> {
  const token = bearerToken(header);
  if (!token || !secret) return "admin";
  const claims = await verifyJwt(token, secret);
  return claims?.sub || "admin";
}

cost.post("/writeback", async (c) => {
  c.header("Cache-Control", "no-store");
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    return c.json({ ok: false, status: 400, error: "JSON body required" }, 400);
  }
  const parsed = parseWritebackBody(raw);
  if (!parsed.ok) return c.json({ ok: false, status: 400, error: parsed.error }, 400);
  const { request, clicks } = parsed.value;
  if (!c.env.DB) return c.json({ ok: false, status: 503, error: "D1 unavailable" }, 503);
  request.operator = await operatorOf(c.env.ADMIN_JWT_SECRET, c.req.header("authorization"));

  let res;
  try {
    res = await applyCostWriteback(c.env.DB, request, clicks, {
      basis: request.basis,
      skipBotCost: request.skipBotCost,
    });
  } catch {
    return c.json({ ok: false, status: 502, error: "writeback failed" }, 502);
  }
  const ledger = toCostLedgerRow(res, { skipBotCost: request.skipBotCost });
  // #1193 F11：审计已由 applyCostWriteback 落库；账本写失败不得 500/静默半写：
  // 返回 502 + 指纹与审计状态，调用方重试（同指纹幂等：auditAlreadyPresent=true，账本补齐）。
  let persisted: boolean;
  try {
    persisted = (await insertCostLedgerRow(c.env.DB, ledger)).inserted;
  } catch {
    return c.json(
      {
        ok: false,
        status: 502,
        error: "ledger write failed after audit write; retry is idempotent",
        fingerprint: res.fingerprint,
        auditInserted: res.auditInserted,
        auditAlreadyPresent: res.auditAlreadyPresent,
      },
      502,
    );
  }

  return c.json(
    {
      ok: true,
      fingerprint: res.fingerprint,
      auditInserted: res.auditInserted,
      auditAlreadyPresent: res.auditAlreadyPresent,
      persisted,
      operator: request.operator,
      aggregate: res.aggregated,
      totalOriginal: res.totalOriginal,
      totalCorrected: res.totalCorrected,
    },
    200,
  );
});

cost.get("/writeback", async (c) => {
  c.header("Cache-Control", "no-store");
  if (!c.env.DB) return c.json({ ok: false, status: 503, error: "D1 unavailable" }, 503);
  const fp = c.req.query("fingerprint");
  if (!fp || fp.length > 256) return c.json({ ok: false, status: 400, error: "?fingerprint= required (max 256)" }, 400);
  const ledger = await getCostLedgerByFingerprint(c.env.DB, fp);
  if (!ledger) return c.json({ ok: false, status: 404, error: "no such writeback" }, 404);
  return c.json({ ok: true, ledger });
});

cost.get("/writeback/list", async (c) => {
  c.header("Cache-Control", "no-store");
  if (!c.env.DB) return c.json({ ok: false, status: 503, error: "D1 unavailable" }, 503);
  const from = c.req.query("from") || undefined;
  const until = c.req.query("until") || undefined;
  if (from && !isValidISO(from)) return c.json({ ok: false, status: 400, error: "bad ?from= (ISO required)" }, 400);
  if (until && !isValidISO(until)) return c.json({ ok: false, status: 400, error: "bad ?until= (ISO required)" }, 400);
  if (until && from && Date.parse(until) <= Date.parse(from))
    return c.json({ ok: false, status: 400, error: "until must be after from" }, 400);
  const rawLimit = c.req.query("limit");
  const limit = rawLimit ? Number(rawLimit) : 50;
  if (!Number.isInteger(limit) || limit < 1 || limit > 1000)
    return c.json({ ok: false, status: 400, error: "bad ?limit=, 1..1000" }, 400);
  const items = await listCostLedgers(c.env.DB, { from, until, limit });
  return c.json({ ok: true, items });
});
