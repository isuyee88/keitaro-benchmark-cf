/**
 * ad-platform-client.ts —— #1554 外部广告平台媒体位（Site ID）止损执行适配器。
 *
 * 支持 Taboola / Outbrain / Meta / OddBytes / Trillion / Custom Webhook：
 * - dry_run 或未配置对应平台凭据时绝不发起外部写请求，返回明确状态以便审计日志记录；
 * - 生产调用带 10s 超时与结构化错误透传，不吞异常导致静默漏封。
 */
import type { AdPlatform } from "../../shared/ad-platforms";
import { executeOddbytesAction, executeTrillionAction } from "./ad-platform-executors";

export type { AdPlatform };

export interface PlatformActionRequest {
  platform: AdPlatform;
  campaignId: string;
  siteId: string;
  action: "blacklist" | "lower_bid";
  /** lower_bid 时降价百分比（例如 0.4 表示下调 40%）。 */
  bidReductionRatio?: number;
  dryRun?: boolean;
}

export interface PlatformActionResult {
  ok: boolean;
  status: string;
  platform: AdPlatform;
  httpStatus?: number;
  error?: string;
}

export interface PlatformCredentials {
  taboolaAccountId?: string;
  taboolaToken?: string;
  outbrainMarketerId?: string;
  outbrainToken?: string;
  metaAccessToken?: string;
  oddbytesAccountId?: string;
  oddbytesUsername?: string;
  oddbytesPassword?: string;
  /** 紧凑单变量凭据格式：`accountId:username:password`（与三段变量等价）。 */
  oddbytesAuth?: string;
  trillionApiKey?: string;
  customWebhookUrl?: string;
}

interface BuiltPlatformRequest {
  url: string;
  method: "POST" | "PUT";
  headers: Record<string, string>;
  body: Record<string, unknown>;
}

function buildTaboolaRequest(req: PlatformActionRequest, creds: PlatformCredentials): BuiltPlatformRequest | null {
  if (!creds.taboolaAccountId || !creds.taboolaToken) return null;
  const base = `https://backstage.taboola.com/backstage/api/1.0/${encodeURIComponent(creds.taboolaAccountId)}/campaigns/${encodeURIComponent(req.campaignId)}`;
  const headers = { "content-type": "application/json", authorization: `Bearer ${creds.taboolaToken}` };
  if (req.action === "blacklist") {
    return {
      url: `${base}/targeting/publisher_targeting/`,
      method: "POST",
      headers,
      body: { type: "EXCLUDE", value: [req.siteId] },
    };
  }
  return {
    url: `${base}/`,
    method: "PUT",
    headers,
    body: {
      publisher_bid_modifier: {
        values: [{ target: req.siteId, cpc_modification: 1 - (req.bidReductionRatio ?? 0.4) }],
      },
    },
  };
}

function buildOutbrainRequest(req: PlatformActionRequest, creds: PlatformCredentials): BuiltPlatformRequest | null {
  if (!creds.outbrainMarketerId || !creds.outbrainToken) return null;
  const ratio = req.bidReductionRatio ?? 0.4;
  return {
    url: `https://api.outbrain.com/amplify/v0.1/campaigns/${encodeURIComponent(req.campaignId)}/blockedPublishers`,
    method: "POST",
    headers: { "content-type": "application/json", "OB-TOKEN-V1": creds.outbrainToken },
    body:
      req.action === "blacklist"
        ? { blockedPublisherIds: [req.siteId] }
        : { publisherId: req.siteId, bidAdjustment: -ratio },
  };
}

function buildMetaRequest(req: PlatformActionRequest, creds: PlatformCredentials): BuiltPlatformRequest | null {
  if (!creds.metaAccessToken) return null;
  return {
    url: `https://graph.facebook.com/v21.0/${encodeURIComponent(req.campaignId)}/block_lists`,
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${creds.metaAccessToken}` },
    body: { publisher_id: req.siteId, action: req.action },
  };
}

function buildCustomRequest(req: PlatformActionRequest, creds: PlatformCredentials): BuiltPlatformRequest | null {
  if (!creds.customWebhookUrl) return null;
  return {
    url: creds.customWebhookUrl,
    method: "POST",
    headers: { "content-type": "application/json" },
    body: {
      campaignId: req.campaignId,
      siteId: req.siteId,
      action: req.action,
      bidReductionRatio: req.bidReductionRatio ?? 0.4,
    },
  };
}

const PLATFORM_BUILDERS: Record<
  Exclude<AdPlatform, "" | "oddbytes" | "trillion">,
  (req: PlatformActionRequest, creds: PlatformCredentials) => BuiltPlatformRequest | null
> = {
  taboola: buildTaboolaRequest,
  outbrain: buildOutbrainRequest,
  meta: buildMetaRequest,
  custom: buildCustomRequest,
};

export async function executePlatformPlacementAction(
  req: PlatformActionRequest,
  creds: PlatformCredentials,
  fetchImpl: typeof fetch = fetch,
  timeoutMs = 10_000,
): Promise<PlatformActionResult> {
  if (req.dryRun) {
    return { ok: true, status: "dry_run_skipped", platform: req.platform };
  }
  if (!req.platform) {
    return { ok: true, status: "platform_unconfigured", platform: req.platform };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    if (req.platform === "oddbytes") {
      return await executeOddbytesAction(req, creds, fetchImpl, controller.signal);
    }
    if (req.platform === "trillion") {
      return await executeTrillionAction(req, creds, fetchImpl, controller.signal);
    }
    const built = PLATFORM_BUILDERS[req.platform](req, creds);
    if (!built) {
      return { ok: false, status: "missing_credentials", platform: req.platform };
    }
    const res = await fetchImpl(built.url, {
      method: built.method,
      headers: built.headers,
      body: JSON.stringify(built.body),
      signal: controller.signal,
    });
    if (!res.ok) {
      return {
        ok: false,
        status: "http_error",
        platform: req.platform,
        httpStatus: res.status,
        error: `HTTP ${res.status}`,
      };
    }
    return { ok: true, status: "executed", platform: req.platform, httpStatus: res.status };
  } catch (err) {
    return {
      ok: false,
      status: "network_error",
      platform: req.platform,
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    clearTimeout(timer);
  }
}
