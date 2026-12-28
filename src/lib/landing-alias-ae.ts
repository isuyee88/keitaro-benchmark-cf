import type { Env } from "../types";
import { queryOne } from "../infra/db";
import { writeClickDataPoint } from "./ae";
import { extractDimensions, isLikelyBot } from "./dimensions";
import { isConfiguredBot, loadRuntimeSettings, type RuntimeSettings } from "./runtime-settings";

export interface AliasAeContext {
  id: number | string;
  campaign_id?: string | null;
  alias: string | null;
  clickId?: string;
  vid?: string | null;
  trail?: string[];
  inheritedCampaignId?: string;
  inheritedSourceId?: string;
  inheritedSubIds?: readonly string[];
}

function queryParam(url: URL, ...keys: string[]): string {
  for (const key of keys) {
    const val = url.searchParams.get(key);
    if (val) return val;
  }
  return "";
}

export async function loadAliasRuntimeSettings(env: Env): Promise<RuntimeSettings | null> {
  if (env.DOMAIN_CONFIG_CACHE) {
    const cached = await loadRuntimeSettings(env).catch(() => null);
    if (cached) return cached;
  }
  return null;
}

async function resolveAllowCollectingData(env: Env, runtime: RuntimeSettings | null): Promise<boolean> {
  if (runtime) return runtime.privacy.allowCollectingData ?? true;
  if (env.DB) {
    const row = await queryOne<{ value: string }>(env.DB, "SELECT value FROM app_settings WHERE key = 'privacy'").catch(
      () => null,
    );
    if (row?.value) {
      try {
        const parsed = JSON.parse(row.value) as { allowCollectingData?: unknown };
        if (typeof parsed?.allowCollectingData === "boolean") {
          return parsed.allowCollectingData;
        }
      } catch {
        // Malformed stored privacy row falls back to default.
      }
    }
  }
  return true;
}

function resolveAliasSubIds(parsedUrl: URL, inherited?: readonly string[]): [string, string, string] {
  return [
    queryParam(parsedUrl, "sub_id_1", "sub1") || inherited?.[0] || "",
    queryParam(parsedUrl, "sub_id_2", "sub2") || inherited?.[1] || "",
    queryParam(parsedUrl, "sub_id_3", "sub3") || inherited?.[2] || "",
  ];
}

function buildAliasContext(row: AliasAeContext): Record<string, unknown> {
  const ctx: Record<string, unknown> = { eventType: "lp_view" };
  if (row.vid) ctx.vid = row.vid;
  if (row.trail?.length) ctx.trail = row.trail;
  return ctx;
}

function extractAliasRequestMeta(request: Request) {
  const parsedUrl = new URL(request.url);
  const cf = (request as Request & { cf?: Record<string, unknown> }).cf;
  const ua = request.headers.get("user-agent") ?? "";
  const ip = request.headers.get("cf-connecting-ip") ?? "";
  const referrer = request.headers.get("referer") ?? "";
  const countryRaw = (cf?.country as string | undefined) ?? request.headers.get("cf-ipcountry") ?? "";
  return { parsedUrl, ua, ip, dims: extractDimensions(ua, countryRaw, parsedUrl, referrer) };
}

function buildAliasClickRow(
  row: AliasAeContext,
  variantName: string,
  request: Request,
  runtime: RuntimeSettings | null,
) {
  const { parsedUrl, ua, ip, dims } = extractAliasRequestMeta(request);
  const isBot = isLikelyBot(ua) || (runtime ? isConfiguredBot(ua, ip, runtime) : false);
  const [subId1, subId2, subId3] = resolveAliasSubIds(parsedUrl, row.inheritedSubIds);
  return {
    campaignId: row.campaign_id ? String(row.campaign_id) : row.inheritedCampaignId || "0",
    clickId: row.clickId || `direct:${crypto.randomUUID()}`,
    offerId: "",
    flowId: "",
    landingId: String(row.id),
    sourceId: queryParam(parsedUrl, "source") || row.inheritedSourceId || "",
    subId: subId1,
    country: dims.country,
    device: isBot ? "bot" : dims.device,
    os: dims.os,
    browser: dims.browser,
    isBot: isBot ? "1" : "0",
    referrer: dims.referrer,
    ts: new Date().toISOString(),
    isUnique: 0,
    cost: 0,
    revenue: 0,
    subIds: [subId1, subId2, subId3, "", variantName],
    outboundAction: "lp_view",
    context: buildAliasContext(row),
    requestContext: {
      path: parsedUrl.pathname,
      attribution: "none",
      ...(row.alias ? { landingAlias: row.alias } : {}),
    },
  };
}

export async function recordAliasClickAe(
  env: Env,
  row: AliasAeContext,
  variantName: string,
  request: Request | undefined,
  runtimePromise: Promise<RuntimeSettings | null>,
): Promise<void> {
  if (!env.CLICK_AE || !request) return;
  try {
    const runtime = await runtimePromise;
    if (!(await resolveAllowCollectingData(env, runtime))) return;
    writeClickDataPoint(env.CLICK_AE, buildAliasClickRow(row, variantName, request, runtime));
  } catch {
    /* AE 写入异常不阻塞着陆页交付 */
  }
}
