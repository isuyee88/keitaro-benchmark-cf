/**
 * ad-platform-executors.ts —— OddBytes（REST v1）与 Trillion Direct（bl_subid）媒体位止损执行器。
 *
 * 从 ad-platform-client.ts 拆分，保持单文件体量与圈复杂度符合仓库门禁。
 */
import type { PlatformActionRequest, PlatformActionResult, PlatformCredentials } from "./ad-platform-client";

const TRILLION_API_BASE = "https://www.trillion.com/api.html";

/** 解析紧凑单变量格式 `accountId:username:password`（密码允许含冒号）。 */
export function parseCompactOddbytesAuth(
  raw: string | undefined,
): { accountId: string; username: string; password: string } | null {
  const trimmed = (raw || "").trim();
  if (!trimmed) return null;
  const first = trimmed.indexOf(":");
  if (first <= 0) return null;
  const second = trimmed.indexOf(":", first + 1);
  if (second <= first + 1) return null;
  const accountId = trimmed.slice(0, first).trim();
  const username = trimmed.slice(first + 1, second).trim();
  const password = trimmed.slice(second + 1);
  if (!accountId || !username || !password) return null;
  return { accountId, username, password };
}

function resolveOddbytesCreds(
  creds: PlatformCredentials,
): { accountId: string; username: string; password: string } | null {
  if (creds.oddbytesAccountId && creds.oddbytesUsername && creds.oddbytesPassword) {
    return {
      accountId: creds.oddbytesAccountId,
      username: creds.oddbytesUsername,
      password: creds.oddbytesPassword,
    };
  }
  return parseCompactOddbytesAuth(creds.oddbytesAuth);
}

async function resolveOddbytesDomain(
  base: string,
  headers: Record<string, string>,
  siteId: string,
  fetchImpl: typeof fetch,
  signal: AbortSignal,
): Promise<{ ok: true; domain: string } | { ok: false; result: PlatformActionResult }> {
  const trimmed = siteId.trim();
  if (trimmed.includes(".")) return { ok: true, domain: trimmed };
  const mapRes = await fetchImpl(`${base}/DomainMapping`, {
    method: "POST",
    headers,
    body: JSON.stringify({ domainIds: [trimmed] }),
    signal,
  });
  if (!mapRes.ok) {
    return {
      ok: false,
      result: {
        ok: false,
        status: "http_error",
        platform: "oddbytes",
        httpStatus: mapRes.status,
        error: `HTTP ${mapRes.status}`,
      },
    };
  }
  const mapped = (await mapRes.json().catch(() => null)) as { data?: Array<{ domain?: string }> } | null;
  const resolved = mapped?.data?.[0]?.domain?.trim();
  if (!resolved) {
    return {
      ok: false,
      result: { ok: false, status: "domain_not_found", platform: "oddbytes", error: `Unmapped domainId: ${trimmed}` },
    };
  }
  return { ok: true, domain: resolved };
}

function encodeBasicAuthUtf8(username: string, password: string): string {
  const bytes = new TextEncoder().encode(`${username}:${password}`);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return `Basic ${btoa(bin)}`;
}

function parseOddbytesTargetLevel(
  campaignId: string,
): { ok: true; itemLevel: "accounts" | "campaigns"; itemId?: number } | { ok: false; error: string } {
  const trimmed = campaignId.trim();
  if (trimmed === "*" || trimmed.toLowerCase() === "account") {
    return { ok: true, itemLevel: "accounts" };
  }
  if (/^[1-9]\d*$/.test(trimmed)) {
    return { ok: true, itemLevel: "campaigns", itemId: Number(trimmed) };
  }
  return {
    ok: false,
    error: `Invalid OddBytes campaignId "${trimmed}" (expected positive numeric ID or "*" for account-wide)`,
  };
}

export async function executeOddbytesAction(
  req: PlatformActionRequest,
  creds: PlatformCredentials,
  fetchImpl: typeof fetch,
  signal: AbortSignal,
): Promise<PlatformActionResult> {
  const resolvedCreds = resolveOddbytesCreds(creds);
  if (!resolvedCreds) {
    return { ok: false, status: "missing_credentials", platform: "oddbytes" };
  }
  if (req.action !== "blacklist") {
    return {
      ok: false,
      status: "unsupported_action",
      platform: "oddbytes",
      error: "OddBytes placementTargeting auto-action only supports blacklist",
    };
  }
  const target = parseOddbytesTargetLevel(req.campaignId);
  if (!target.ok) {
    return { ok: false, status: "invalid_campaign_id", platform: "oddbytes", error: target.error };
  }
  const base = `https://platform.oddbytes.com/api/v1/${encodeURIComponent(resolvedCreds.accountId)}`;
  const headers = {
    "content-type": "application/json",
    authorization: encodeBasicAuthUtf8(resolvedCreds.username, resolvedCreds.password),
  };
  const resolved = await resolveOddbytesDomain(base, headers, req.siteId, fetchImpl, signal);
  if (!resolved.ok) return resolved.result;

  const payload: Record<string, unknown> = {
    itemLevel: target.itemLevel,
    ...(target.itemId !== undefined ? { itemId: target.itemId } : {}),
    placementMatchType: "DOMAIN",
    placementMatchingPattern: "EXACT",
    placementMatchingPatterns: [resolved.domain],
    placementTargeting: "EXCLUDED",
    placementAdunitTypes: "ANY",
    actionType: "APPEND",
  };
  const res = await fetchImpl(`${base}/placementTargeting`, {
    method: "POST",
    headers,
    body: JSON.stringify(payload),
    signal,
  });
  if (!res.ok) {
    return {
      ok: false,
      status: "http_error",
      platform: "oddbytes",
      httpStatus: res.status,
      error: `HTTP ${res.status}`,
    };
  }
  const body = (await res.json().catch(() => null)) as {
    success?: boolean;
    messages?: Array<{ message?: string }>;
  } | null;
  if (body?.success === false) {
    return {
      ok: false,
      status: "api_rejected",
      platform: "oddbytes",
      httpStatus: res.status,
      error: body.messages?.[0]?.message || "OddBytes API rejected placementTargeting",
    };
  }
  return { ok: true, status: "executed", platform: "oddbytes", httpStatus: res.status };
}

interface TrillionTargetQuery {
  mode: "update_keyword" | "update_ron";
  params: Record<string, string>;
}

interface TrillionCampaignRow {
  Campaign?: string;
  Type?: string;
  AD_Type?: string;
  Traffic_Type?: string;
  Geo_Target?: string;
  Status?: string;
}

function parseExplicitTrillionTarget(campaignId: string): TrillionTargetQuery | null {
  const trimmed = campaignId.trim();
  if (!trimmed) return null;
  if (trimmed.toLowerCase().startsWith("ron:")) {
    const ron = trimmed.slice(4).trim();
    return ron ? { mode: "update_ron", params: { ron } } : null;
  }
  if (trimmed.startsWith(".")) {
    return { mode: "update_ron", params: { ron: trimmed } };
  }
  const parts = trimmed.split("|").map((p) => p.trim());
  if (parts.length === 3 && parts[0] && parts[1] && parts[2]) {
    return {
      mode: "update_keyword",
      params: {
        keyword: parts[0],
        traffic_type: parts[1].toLowerCase(),
        geo_target: parts[2].toLowerCase(),
      },
    };
  }
  return null;
}

function pickTrillionCampaignRow(
  rows: TrillionCampaignRow[],
  needle: string,
): TrillionCampaignRow | "ambiguous" | null {
  const matches = rows.filter((r) => (r.Campaign || "").trim().toLowerCase() === needle.toLowerCase());
  if (matches.length === 0) return null;
  if (matches.length === 1) return matches[0]!;
  const nonStopped = matches.filter((r) => (r.Status || "").toLowerCase() !== "stopped");
  if (nonStopped.length === 1) return nonStopped[0]!;
  return "ambiguous";
}

interface TrillionJsonBody {
  results?: TrillionCampaignRow[];
  errors?: Array<{ error?: string; code?: string }> | { error?: string; code?: string };
}

function extractTrillionBodyError(body: TrillionJsonBody | null): string | null {
  const errObj = Array.isArray(body?.errors) ? body.errors[0] : body?.errors;
  if (!errObj || (!errObj.error && !errObj.code)) return null;
  return errObj.error || `Trillion error ${errObj.code ?? ""}`.trim();
}

function toTrillionTarget(picked: TrillionCampaignRow, fallbackName: string): TrillionTargetQuery {
  const name = picked.Campaign || fallbackName;
  if ((picked.Type || picked.AD_Type || "").toUpperCase() === "RON") {
    return { mode: "update_ron", params: { ron: name } };
  }
  return {
    mode: "update_keyword",
    params: {
      keyword: name,
      traffic_type: (picked.Traffic_Type || "all").toLowerCase(),
      geo_target: (picked.Geo_Target || "all").toLowerCase(),
    },
  };
}

async function fetchTrillionCampaignList(
  token: string,
  fetchImpl: typeof fetch,
  signal: AbortSignal,
): Promise<{ ok: true; rows: TrillionCampaignRow[] } | { ok: false; result: PlatformActionResult }> {
  const listUrl = `${TRILLION_API_BASE}?mode=list_campaigns&type=json&limit=1000&offset=0`;
  const listRes = await fetchImpl(listUrl, {
    method: "GET",
    headers: { authorization: `Bearer ${token}`, accept: "application/json" },
    signal,
  });
  if (!listRes.ok) {
    return {
      ok: false,
      result: {
        ok: false,
        status: "http_error",
        platform: "trillion",
        httpStatus: listRes.status,
        error: `HTTP ${listRes.status}`,
      },
    };
  }
  const parsed = (await listRes.json().catch(() => null)) as TrillionJsonBody | null;
  const apiErr = extractTrillionBodyError(parsed);
  if (apiErr) {
    return {
      ok: false,
      result: { ok: false, status: "api_rejected", platform: "trillion", httpStatus: listRes.status, error: apiErr },
    };
  }
  return { ok: true, rows: Array.isArray(parsed?.results) ? parsed.results : [] };
}

async function resolveTrillionTarget(
  campaignId: string,
  token: string,
  fetchImpl: typeof fetch,
  signal: AbortSignal,
): Promise<{ ok: true; target: TrillionTargetQuery } | { ok: false; result: PlatformActionResult }> {
  const explicit = parseExplicitTrillionTarget(campaignId);
  if (explicit) return { ok: true, target: explicit };

  const listed = await fetchTrillionCampaignList(token, fetchImpl, signal);
  if (!listed.ok) return listed;

  const picked = pickTrillionCampaignRow(listed.rows, campaignId.trim());
  if (!picked) {
    return {
      ok: false,
      result: {
        ok: false,
        status: "campaign_not_found",
        platform: "trillion",
        error: `Trillion campaign not found: ${campaignId}`,
      },
    };
  }
  if (picked === "ambiguous") {
    return {
      ok: false,
      result: {
        ok: false,
        status: "ambiguous_campaign",
        platform: "trillion",
        error: `Multiple Trillion campaigns match "${campaignId}"; specify keyword|traffic_type|geo_target`,
      },
    };
  }
  return { ok: true, target: toTrillionTarget(picked, campaignId.trim()) };
}

function validateTrillionRequest(
  req: PlatformActionRequest,
  creds: PlatformCredentials,
): { ok: true; token: string; siteId: string } | { ok: false; result: PlatformActionResult } {
  const token = (creds.trillionApiKey || "").trim();
  if (!token) return { ok: false, result: { ok: false, status: "missing_credentials", platform: "trillion" } };
  if (req.action !== "blacklist") {
    return {
      ok: false,
      result: {
        ok: false,
        status: "unsupported_action",
        platform: "trillion",
        error: "Trillion auto-action supports blacklist (bl_subid); bid updates require explicit wl_subid+premium_bid",
      },
    };
  }
  const siteId = req.siteId.trim();
  if (!/^\d+$/.test(siteId)) {
    return {
      ok: false,
      result: {
        ok: false,
        status: "invalid_site_id",
        platform: "trillion",
        error: `Trillion bl_subid requires numeric SubID, got: ${siteId}`,
      },
    };
  }
  return { ok: true, token, siteId };
}

export async function executeTrillionAction(
  req: PlatformActionRequest,
  creds: PlatformCredentials,
  fetchImpl: typeof fetch,
  signal: AbortSignal,
): Promise<PlatformActionResult> {
  const check = validateTrillionRequest(req, creds);
  if (!check.ok) return check.result;
  const resolved = await resolveTrillionTarget(req.campaignId, check.token, fetchImpl, signal);
  if (!resolved.ok) return resolved.result;

  const qs = new URLSearchParams({
    mode: resolved.target.mode,
    ...resolved.target.params,
    bl_subid: check.siteId,
    type: "json",
  });
  const res = await fetchImpl(`${TRILLION_API_BASE}?${qs.toString()}`, {
    method: "GET",
    headers: { authorization: `Bearer ${check.token}`, accept: "application/json" },
    signal,
  });
  if (!res.ok) {
    return {
      ok: false,
      status: "http_error",
      platform: "trillion",
      httpStatus: res.status,
      error: `HTTP ${res.status}`,
    };
  }
  const body = (await res.json().catch(() => null)) as TrillionJsonBody | null;
  const apiErr = extractTrillionBodyError(body);
  if (apiErr) {
    return { ok: false, status: "api_rejected", platform: "trillion", httpStatus: res.status, error: apiErr };
  }
  return { ok: true, status: "executed", platform: "trillion", httpStatus: res.status };
}
