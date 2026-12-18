import type { OfferOnDeadLink, OfferProbeStatus } from "../../shared/offer-metadata";
import { executeSql, queryOne } from "../infra/db";
import { sendFeishuAlarmCard, type FeishuAlarmCard } from "./feishu-alarm";
import { syncOfferConfig } from "./offer-config";

export function isProbeAllowedUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return false;
    const host = parsed.hostname.toLowerCase();
    if (
      host === "localhost" ||
      host === "127.0.0.1" ||
      host === "::1" ||
      host.endsWith(".local") ||
      host.endsWith(".internal") ||
      /^10\./.test(host) ||
      /^192\.168\./.test(host) ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host)
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

function appendUniqueDomain(domains: string[], urlStr: string) {
  try {
    const host = new URL(urlStr).hostname.toLowerCase();
    if (host && domains[domains.length - 1] !== host) {
      domains.push(host);
    }
  } catch {
    /* ignore malformed URL */
  }
}

function makeProbeResult(
  ok: boolean,
  statusCode: number | null,
  hopCount: number,
  domains: string[],
  finalUrl: string | null,
  checkedAt: string,
  error?: string | null,
): OfferProbeStatus {
  return {
    ok,
    statusCode,
    hopCount,
    domains,
    firstHopDomain: domains[0] ?? null,
    lastHopDomain: domains[domains.length - 1] ?? null,
    finalUrl,
    ...(error ? { error } : {}),
    checkedAt,
  };
}

async function fetchHopResponse(fetchImpl: typeof fetch, url: string, timeoutMs: number): Promise<Response> {
  const res = await fetchImpl(url, {
    method: "HEAD",
    redirect: "manual",
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (res.status !== 405 && res.status !== 501 && res.status !== 403) return res;
  return fetchImpl(url, {
    method: "GET",
    redirect: "manual",
    signal: AbortSignal.timeout(timeoutMs),
  });
}

type HopStepOutcome =
  { kind: "redirect"; nextUrl: string } | { kind: "done"; ok: boolean; statusCode: number; error?: string };

function evaluateHopResponse(res: Response, currentUrl: string, hopIndex: number, maxHops: number): HopStepOutcome {
  if (res.status >= 300 && res.status < 400) {
    const location = res.headers.get("location");
    if (!location)
      return {
        kind: "done",
        ok: false,
        statusCode: res.status,
        error: `Redirect ${res.status} missing Location header`,
      };
    const nextUrl = new URL(location, currentUrl).toString();
    if (!isProbeAllowedUrl(nextUrl))
      return { kind: "done", ok: false, statusCode: res.status, error: `Redirect target blocked: ${nextUrl}` };
    if (hopIndex === maxHops)
      return { kind: "done", ok: false, statusCode: res.status, error: `Exceeded max redirect hops (${maxHops})` };
    return { kind: "redirect", nextUrl };
  }
  if (res.status >= 200 && res.status < 300) {
    return { kind: "done", ok: true, statusCode: res.status };
  }
  return { kind: "done", ok: false, statusCode: res.status, error: `HTTP ${res.status}` };
}

export async function probeOfferLink(
  rawUrl: string,
  options: {
    fetchImpl?: typeof fetch;
    maxHops?: number;
    timeoutMs?: number;
    now?: () => Date;
  } = {},
): Promise<OfferProbeStatus> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const maxHops = options.maxHops ?? 10;
  const timeoutMs = options.timeoutMs ?? 5000;
  const checkedAt = (options.now?.() ?? new Date()).toISOString();

  // 替换常见追踪宏占位符，避免未替换的 `{click_id}` 干扰 URL 解析
  const cleanUrl = rawUrl.trim().replace(/\{[a-zA-Z0-9_]+\}/g, "probe_test");
  if (!isProbeAllowedUrl(cleanUrl)) {
    return makeProbeResult(false, null, 0, [], null, checkedAt, "Blocked or invalid offer URL");
  }

  const domains: string[] = [];
  let currentUrl = cleanUrl;
  appendUniqueDomain(domains, currentUrl);
  let hopCount = 0;

  for (let i = 0; i <= maxHops; i++) {
    try {
      const res = await fetchHopResponse(fetchImpl, currentUrl, timeoutMs);
      const outcome = evaluateHopResponse(res, currentUrl, i, maxHops);
      if (outcome.kind === "redirect") {
        hopCount++;
        currentUrl = outcome.nextUrl;
        appendUniqueDomain(domains, currentUrl);
        continue;
      }
      return makeProbeResult(outcome.ok, outcome.statusCode, hopCount, domains, currentUrl, checkedAt, outcome.error);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Network error during probe";
      return makeProbeResult(false, null, hopCount, domains, currentUrl, checkedAt, msg);
    }
  }

  return makeProbeResult(false, null, hopCount, domains, currentUrl, checkedAt, "Probe terminated unexpectedly");
}

export function buildOfferDeadLinkCard(
  offer: { id: string; name: string; url: string },
  probe: OfferProbeStatus,
  actionTaken: string,
): FeishuAlarmCard {
  return {
    msg_type: "interactive",
    card: {
      config: { wide_screen_mode: true },
      header: {
        title: { tag: "plain_text", content: `Offer 追踪链路异常告警 (#${offer.id})` },
        template: "red",
      },
      elements: [
        {
          tag: "div",
          text: {
            tag: "lark_md",
            content: `**Offer**: ${offer.name} (#${offer.id})\n**状态**: HTTP ${probe.statusCode ?? "ERR"} · ${probe.error ?? "未知错误"}\n**跳数**: ${probe.hopCount} (${probe.domains.join(" → ") || "无"})\n**处置动作**: ${actionTaken}`,
          },
        },
      ],
    },
  };
}

export async function handleOfferProbeOutcome(
  db: D1Database,
  kv: KVNamespace | undefined,
  env: { FEISHU_WEBHOOK_URL?: string },
  offer: {
    id: string;
    name: string;
    url: string;
    on_dead_link?: string | null;
    alternative_offer_id?: string | number | null;
  },
  probe: OfferProbeStatus,
  fetchImpl: typeof fetch = fetch,
): Promise<{ paused: boolean; alerted: boolean; fallbackOfferId: string | null }> {
  const nowIso = new Date().toISOString();
  const probeJson = JSON.stringify(probe);
  await executeSql(db, "UPDATE offers SET probe_status_json = ?, updated_at = ? WHERE id = ?", [
    probeJson,
    nowIso,
    offer.id,
  ]);

  let paused = false;
  let alerted = false;
  let fallbackOfferId: string | null = null;

  if (!probe.ok) {
    const policy: OfferOnDeadLink =
      offer.on_dead_link === "alert_only" || offer.on_dead_link === "ignore"
        ? offer.on_dead_link
        : "pause_and_fallback";

    let actionTaken = "仅记录异常状态";
    if (policy === "pause_and_fallback") {
      await executeSql(db, "UPDATE offers SET status = 'paused', updated_at = ? WHERE id = ? AND status = 'active'", [
        nowIso,
        offer.id,
      ]);
      paused = true;
      if (offer.alternative_offer_id != null && String(offer.alternative_offer_id).trim() !== "") {
        const alt = await queryOne<{ id: string | number; status: string }>(
          db,
          "SELECT id, status FROM offers WHERE id = ? AND archived_at IS NULL",
          [String(offer.alternative_offer_id)],
        );
        if (alt && alt.status === "active") {
          fallbackOfferId = String(alt.id);
        }
      }
      actionTaken = fallbackOfferId
        ? `已自动暂停当前 Offer，备选 Offer #${fallbackOfferId} 可接管`
        : "已自动暂停当前 Offer（未配置可用的活跃备选 Offer）";
    } else if (policy === "alert_only") {
      actionTaken = "仅告警，保持当前 Offer 运行状态";
    }

    if (policy !== "ignore" && env.FEISHU_WEBHOOK_URL) {
      const card = buildOfferDeadLinkCard(offer, probe, actionTaken);
      alerted = await sendFeishuAlarmCard(env.FEISHU_WEBHOOK_URL, card, fetchImpl);
    }
  }

  await syncOfferConfig(kv, { id: offer.id, url: offer.url }, db);
  return { paused, alerted, fallbackOfferId };
}
