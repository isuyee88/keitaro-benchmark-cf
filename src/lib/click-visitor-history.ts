import {
  VISITOR_HISTORY_COOKIE_NAME,
  decryptVisitorHistory,
  encryptVisitorHistory,
  formatVisitorHistorySetCookie,
  hasRecentVisit,
  readCookieValue,
  recordVisitorHistory,
  resolveSharedCookieDomain,
  shouldSuppressVisitorCookie,
  type VisitorHistoryState,
} from "../../shared/visitor-history-cookie";

const MIN_SECRET_LENGTH = 32;

export interface ClickVisitorHistoryEnv {
  VISITOR_COOKIE_SECRET?: string;
  VISITOR_COOKIE_SECRET_PREVIOUS?: string;
}

export interface ClickVisitorHistoryContext {
  enabled: boolean;
  sharedDomain: string | null;
  domainScope: string;
  state: VisitorHistoryState | null;
}

const DISABLED_CONTEXT: ClickVisitorHistoryContext = Object.freeze({
  enabled: false,
  sharedDomain: null,
  domainScope: "",
  state: null,
});

function normalizedSecret(value: string | undefined): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length >= MIN_SECRET_LENGTH ? trimmed : null;
}

function normalizeHostname(requestUrl: URL | string): string {
  try {
    const url = typeof requestUrl === "string" ? new URL(requestUrl) : requestUrl;
    return url.hostname.trim().toLowerCase();
  } catch {
    return "";
  }
}

export async function readClickVisitorHistory(
  env: ClickVisitorHistoryEnv,
  requestUrl: URL | string,
  headers: Headers | { get(name: string): string | null },
  opts: { allowCollectingData: boolean; honorGpc?: boolean },
): Promise<ClickVisitorHistoryContext> {
  const currentSecret = normalizedSecret(env.VISITOR_COOKIE_SECRET);
  if (!currentSecret || !opts.allowCollectingData || shouldSuppressVisitorCookie(headers, opts)) {
    return DISABLED_CONTEXT;
  }

  const hostname = normalizeHostname(requestUrl);
  if (!hostname) return DISABLED_CONTEXT;

  const sharedDomain = resolveSharedCookieDomain(hostname);
  const domainScope = sharedDomain ?? hostname;

  const rawToken = readCookieValue(headers.get("Cookie"), VISITOR_HISTORY_COOKIE_NAME);
  if (!rawToken) {
    return {
      enabled: true,
      sharedDomain,
      domainScope,
      state: null,
    };
  }

  try {
    const previousSecret = normalizedSecret(env.VISITOR_COOKIE_SECRET_PREVIOUS) ?? undefined;
    const state = await decryptVisitorHistory(rawToken, currentSecret, previousSecret, domainScope);
    return {
      enabled: true,
      sharedDomain,
      domainScope,
      state,
    };
  } catch {
    return {
      enabled: true,
      sharedDomain,
      domainScope,
      state: null,
    };
  }
}

export function canShortCircuitWithVisitorHistory(
  ctx: ClickVisitorHistoryContext,
  opts: {
    bindVisitors: string | null | undefined;
    hasFlowUniqueFilter: boolean;
    campaignId: string;
    ttlSeconds: number;
    nowSec?: number;
  },
): boolean {
  if (!ctx.enabled || !ctx.state) return false;
  if (opts.bindVisitors) return false;
  if (opts.hasFlowUniqueFilter) return false;
  if (!opts.campaignId) return false;
  return hasRecentVisit(ctx.state, {
    campaignId: opts.campaignId,
    ttlSeconds: opts.ttlSeconds,
    nowSec: opts.nowSec,
  });
}

export async function buildClickVisitorHistorySetCookie(
  env: ClickVisitorHistoryEnv,
  ctx: ClickVisitorHistoryContext,
  visit: { campaignId: string; offerId?: string; landingId?: string; ts?: number },
  secure: boolean,
): Promise<string | null> {
  const currentSecret = normalizedSecret(env.VISITOR_COOKIE_SECRET);
  if (!ctx.enabled || !currentSecret || !ctx.domainScope) return null;

  try {
    const next = recordVisitorHistory(ctx.state, visit);
    const token = await encryptVisitorHistory(next, currentSecret, ctx.domainScope);
    return formatVisitorHistorySetCookie(token, {
      domain: ctx.sharedDomain,
      secure,
    });
  } catch {
    return null;
  }
}
