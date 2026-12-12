import { Hono, type Context } from "hono";

import { noStore } from "../lib/cache";
import { authenticateClickApiToken } from "../lib/click-api-token";
import { isValidIpPattern } from "../lib/list-rules";
import type { Ct3TokenPayload, Env } from "../types";
import { executeClick, type ClickDecisionInfo, type ClickExecutionOptions } from "./click";

const CONTROL_PARAMETERS = [
  "token",
  "version",
  "ip",
  "user_agent",
  "language",
  "landing_id",
  "uniqueness_cookie",
  "x_requested_with",
  "log",
  "info",
  "force_redirect_offer",
] as const;
const COOKIE_NAME = "__Host-cvb";

type ClickRunner = typeof executeClick;
type ClickApiEnv = { Bindings: Env };

function parameter(url: URL, name: string): { value: string | null; valid: boolean } {
  const values = url.searchParams.getAll(name);
  return { value: values[0] ?? null, valid: values.length <= 1 };
}

function safeText(value: string | null, maxLength: number): value is string {
  return (
    value === null ||
    (value.length <= maxLength &&
      [...value].every((character) => {
        const code = character.charCodeAt(0);
        return code >= 32 && code !== 127;
      }))
  );
}

function numericId(value: string | null): number | null {
  if (!value || !/^[1-9]\d*$/.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

function cookieValue(value: string): string {
  if (value.includes("=")) return value;
  return `${COOKIE_NAME}=${value}`;
}

function responseCookies(response: Response): string[] {
  const withGetSetCookie = response.headers as Headers & { getSetCookie?: () => string[] };
  const values = withGetSetCookie.getSetCookie?.();
  if (values?.length) return values;
  const single = response.headers.get("set-cookie");
  return single ? [single] : [];
}

function findIdentityCookie(response: Response, requestCookie: string | null): string | undefined {
  const issued = responseCookies(response).find((value) => value.trimStart().startsWith(`${COOKIE_NAME}=`));
  const candidate = issued ?? requestCookie;
  if (!candidate) return undefined;
  const pair = candidate
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${COOKIE_NAME}=`));
  if (pair) return pair;
  return candidate.startsWith("v1.") ? `${COOKIE_NAME}=${candidate}` : undefined;
}

function safeResponseHeaders(response: Response): string[] {
  const names = ["cache-control", "content-type", "location"];
  const headers = names.flatMap((name) => {
    const value = response.headers.get(name);
    return value === null ? [] : [`${name}: ${value}`];
  });
  return [...headers, ...responseCookies(response).map((value) => `set-cookie: ${value}`)];
}

function responseDestination(url: string | null | undefined, status: number): string | undefined {
  if (!url || status < 200 || status >= 400) return undefined;
  try {
    const protocol = new URL(url).protocol;
    return protocol === "http:" || protocol === "https:" ? url : undefined;
  } catch {
    return undefined;
  }
}

function clickInfo(decision: ClickDecisionInfo): Record<string, unknown> {
  const campaignId = numericId(decision.campaignId);
  const streamId = numericId(decision.flowId);
  const landingId = numericId(decision.landingId);
  const offerId = numericId(decision.offerId);
  return {
    sub_id: decision.clickId,
    campaign_id: campaignId,
    stream_id: streamId,
    landing_id: landingId,
    offer_id: offerId === null ? [] : [offerId],
    type: decision.type === "redirect" ? "location" : decision.type,
    ...(decision.url ? { url: decision.url } : {}),
    ...(decision.token ? { token: decision.token } : {}),
    // 三层唯一性并列返回（Keitaro Click API info.uniqueness 契约）：每层为 boolean（判定值）或 null
    // （该层不可用/未判定/隐私抑制），绝不复制某一层值冒充另一层。
    uniqueness: {
      campaign: decision.unique,
      stream: decision.streamUnique,
      global: decision.globalUnique,
    },
    is_bot: decision.isBot,
  };
}

function clickLog(decision: ClickDecisionInfo | null, status: number): string[] {
  if (!decision) return [`Click completed with status=${status}; no terminal decision was recorded`];
  return [
    `Click recorded: campaign=${decision.campaignId}`,
    `Decision: flow=${decision.flowId || "none"} type=${decision.type} status=${status}`,
  ];
}

type ClickApiControlKey = (typeof CONTROL_PARAMETERS)[number];

interface ParsedClickApiRequest {
  requestUrl: URL;
  credential: string;
  ip: string | null;
  userAgent: string | null;
  language: string | null;
  originLandingId: string | null;
  uniquenessCookie: string | null;
  requestedWith: string | null;
  info: boolean;
  log: boolean;
  forceRedirectOffer: boolean;
}

function parseClickApiControlMap(
  requestUrl: URL,
): { ok: true; value: (name: ClickApiControlKey) => string | null } | { ok: false; error: string } {
  const parsed = new Map<string, string | null>();
  for (const name of CONTROL_PARAMETERS) {
    const item = parameter(requestUrl, name);
    if (!item.valid) return { ok: false, error: `Duplicate ${name} parameter` };
    parsed.set(name, item.value);
  }
  return { ok: true, value: (name) => parsed.get(name) ?? null };
}

function validateClickApiDimensions(value: (name: ClickApiControlKey) => string | null): boolean {
  const ip = value("ip");
  const userAgent = value("user_agent");
  const language = value("language");
  const originLandingId = value("landing_id");
  const uniquenessCookie = value("uniqueness_cookie");
  const requestedWith = value("x_requested_with");
  return !(
    (ip !== null && (!isValidIpPattern(ip) || ip.includes("/"))) ||
    !safeText(userAgent, 1024) ||
    !safeText(language, 128) ||
    !safeText(uniquenessCookie, 8192) ||
    !safeText(requestedWith, 128) ||
    (originLandingId !== null && numericId(originLandingId) === null)
  );
}

function parseClickApiRequest(
  rawUrl: string,
  authHeader: string,
): { ok: true; data: ParsedClickApiRequest } | { ok: false; status: 400 | 401; error: string } {
  const requestUrl = new URL(rawUrl);
  const control = parseClickApiControlMap(requestUrl);
  if (!control.ok) return { ok: false, status: 400, error: control.error };
  const value = control.value;
  const bearer = /^Bearer ([^\s]+)$/i.exec(authHeader)?.[1] ?? null;
  const queryToken = value("token");
  if (queryToken && bearer && queryToken !== bearer)
    return { ok: false, status: 400, error: "Conflicting Click API credentials" };
  const credential = queryToken || bearer;
  if (!credential) return { ok: false, status: 401, error: "Unauthorized" };
  const version = value("version");
  if (version !== null && version !== "3") return { ok: false, status: 400, error: "Unsupported Click API version" };
  const flags = ["info", "log", "force_redirect_offer"] as const;
  if (flags.some((key) => value(key) !== null && value(key) !== "0" && value(key) !== "1"))
    return { ok: false, status: 400, error: "Click API flags must be 0 or 1" };
  if (!validateClickApiDimensions(value)) return { ok: false, status: 400, error: "Invalid Click API input" };
  for (const name of CONTROL_PARAMETERS) requestUrl.searchParams.delete(name);
  return {
    ok: true,
    data: {
      requestUrl,
      credential,
      ip: value("ip"),
      userAgent: value("user_agent"),
      language: value("language"),
      originLandingId: value("landing_id"),
      uniquenessCookie: value("uniqueness_cookie"),
      requestedWith: value("x_requested_with"),
      info: value("info") === "1",
      log: value("log") === "1",
      forceRedirectOffer: value("force_redirect_offer") === "1",
    },
  };
}

function buildClickApiHeaders(rawHeaders: Headers, req: ParsedClickApiRequest): Headers {
  const headers = new Headers(rawHeaders);
  headers.delete("authorization");
  if (req.userAgent !== null) headers.set("user-agent", req.userAgent);
  if (req.language !== null) headers.set("accept-language", req.language);
  if (req.requestedWith !== null) headers.set("x-requested-with", req.requestedWith);
  if (req.uniquenessCookie !== null) headers.set("cookie", cookieValue(req.uniquenessCookie));
  return headers;
}

async function formatClickApiEnvelope(
  original: Response,
  decision: ClickDecisionInfo | null,
  req: ParsedClickApiRequest,
  cookiesTtl: number | null,
): Promise<Record<string, unknown>> {
  const destination = responseDestination(decision?.url ?? original.headers.get("location"), original.status);
  const body = await original.clone().text();
  const forceRedirectUrl = req.forceRedirectOffer && decision?.type === "redirect" ? destination : null;
  const response: Record<string, unknown> = {
    headers: safeResponseHeaders(original),
    status: String(original.status),
    body: forceRedirectUrl ?? body,
    contentType: original.headers.get("content-type") ?? "",
    uniqueness_cookie: findIdentityCookie(original, req.uniquenessCookie),
    cookies_ttl: Math.ceil((cookiesTtl ?? 86_400) / 3600),
  };
  if (req.info && decision) {
    response.info = {
      ...clickInfo({ ...decision, url: destination }),
      ...(req.originLandingId === null ? {} : { origin_landing_id: numericId(req.originLandingId) }),
    };
  }
  if (req.log) response.log = clickLog(decision, original.status);
  return response;
}

export function createClickApiRouter(runClick: ClickRunner = executeClick) {
  const router = new Hono<ClickApiEnv>();

  router.get("/v3", async (c) => {
    noStore(c);
    const parsed = parseClickApiRequest(c.req.url, c.req.header("authorization") ?? "");
    if (!parsed.ok) return c.json({ error: parsed.error }, parsed.status);
    const req = parsed.data;
    let authentication;
    try {
      authentication = await authenticateClickApiToken(c.env.DB, req.credential);
    } catch {
      return c.json({ error: "Click API credential storage unavailable" }, 503);
    }
    if (!authentication.ok)
      return c.json(
        { error: authentication.status === 409 ? "Click API disabled" : "Unauthorized" },
        authentication.status,
      );

    const payload: Ct3TokenPayload = {
      clickId: crypto.randomUUID(),
      campaignId: authentication.campaign.id,
      offerId: authentication.campaign.default_offer_id ?? "",
      flowId: "",
      landingId: "",
      sourceId: authentication.campaign.default_source_id ?? undefined,
      variant: "",
      issuedAt: new Date().toISOString(),
    };
    const execution = { decision: null as ClickDecisionInfo | null };
    const options: ClickExecutionOptions = {
      input: {
        url: req.requestUrl,
        headers: buildClickApiHeaders(c.req.raw.headers, req),
        cf: req.ip === null ? (c.req.raw as Request & { cf?: Record<string, unknown> }).cf : undefined,
        ...(req.ip === null ? {} : { ip: req.ip }),
      },
      onDecision: (value) => {
        execution.decision = value;
      },
    };
    let original: Response;
    try {
      original = await runClick(c as Context<ClickApiEnv>, payload, options);
    } catch {
      return c.json({ error: "Click processing failed" }, 500);
    }
    c.header("location", undefined);
    c.header("set-cookie", undefined);
    c.header("server-timing", undefined);
    return c.json(
      await formatClickApiEnvelope(original, execution.decision, req, authentication.campaign.cookies_ttl),
      200,
    );
  });

  return router;
}

export const clickApi = createClickApiRouter();
