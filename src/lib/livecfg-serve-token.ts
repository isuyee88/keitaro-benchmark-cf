/**
 * @module livecfg-serve-token
 * @description Single-path R2 Smart Tiered Cache snapshot & version manifest publisher/purger.
 * Uses a 10-minute edge cache (`max-age=600`) with 24h `stale-while-revalidate` when DB is idle
 * (zero KV R/W on hot/cold reads) and immediate Cloudflare Zone Cache Purge on DB writes (<=10s global freshness).
 */
import type { R2Bucket } from "@cloudflare/workers-types";
import type { Env } from "../types";

export const TIERED_CACHE_TTL_SEC = 600;
export const TIERED_CACHE_SWR_SEC = 86400;
const TIERED_CACHE_CONTROL = `public, max-age=${TIERED_CACHE_TTL_SEC}, s-maxage=${TIERED_CACHE_TTL_SEC}, stale-while-revalidate=${TIERED_CACHE_SWR_SEC}`;
const MANIFEST_SCOPE = "__manifest__";

const EU_COLOS = new Set([
  "AMS",
  "ARN",
  "ATH",
  "BCN",
  "BEG",
  "BER",
  "BGW",
  "BOD",
  "BRU",
  "BTS",
  "BUD",
  "CAI",
  "CDG",
  "CPH",
  "CPT",
  "DAR",
  "DKR",
  "DME",
  "DOH",
  "DUB",
  "DUR",
  "DUS",
  "DXB",
  "EDI",
  "FCO",
  "FRA",
  "GOT",
  "GVA",
  "HAM",
  "HEL",
  "IST",
  "JED",
  "JNB",
  "KBP",
  "KEF",
  "KWI",
  "LCA",
  "LED",
  "LHR",
  "LIS",
  "LOS",
  "LUX",
  "LYS",
  "MAD",
  "MAN",
  "MCT",
  "MRS",
  "MUC",
  "MXP",
  "NBO",
  "OSL",
  "OTP",
  "PMO",
  "PRG",
  "RIX",
  "RUH",
  "SKG",
  "SOF",
  "STR",
  "TIA",
  "TLL",
  "TLV",
  "TUN",
  "VIE",
  "VNO",
  "WAW",
  "ZAG",
  "ZRH",
]);

const AP_COLOS = new Set([
  "AKL",
  "AMD",
  "BKK",
  "BLR",
  "BNE",
  "BOM",
  "CAN",
  "CBR",
  "CCU",
  "CEB",
  "CGK",
  "CHC",
  "CMB",
  "CNX",
  "CSX",
  "CTU",
  "DAC",
  "DEL",
  "DPS",
  "FUK",
  "HAN",
  "HKG",
  "HND",
  "HYD",
  "ICN",
  "ISB",
  "JHB",
  "KCH",
  "KHH",
  "KHI",
  "KIX",
  "KUL",
  "LHE",
  "MAA",
  "MEL",
  "MFM",
  "MNL",
  "NAG",
  "NRT",
  "OKA",
  "PEK",
  "PER",
  "PNH",
  "PVG",
  "REP",
  "SGN",
  "SHA",
  "SIN",
  "SYD",
  "SZX",
  "TPE",
  "TSN",
  "ULN",
  "VTE",
  "WUH",
  "XIY",
]);

const US_COLOS = new Set([
  "ABQ",
  "ANC",
  "ATL",
  "AUS",
  "BNA",
  "BOG",
  "BOS",
  "BSB",
  "BUF",
  "BZE",
  "CLE",
  "CLT",
  "CMH",
  "CNF",
  "COR",
  "CWB",
  "DEN",
  "DFW",
  "DTW",
  "EWR",
  "EZE",
  "FLL",
  "FOR",
  "GDL",
  "GIG",
  "GRU",
  "GUA",
  "GYE",
  "HNL",
  "IAD",
  "IAH",
  "IND",
  "JAX",
  "JFK",
  "KIN",
  "LAS",
  "LAX",
  "LGA",
  "LIM",
  "MCI",
  "MCO",
  "MDE",
  "MEM",
  "MEX",
  "MIA",
  "MKE",
  "MSP",
  "MVD",
  "OMA",
  "ORD",
  "ORF",
  "PDX",
  "PHL",
  "PHX",
  "PIT",
  "POA",
  "PTY",
  "QRO",
  "RDU",
  "RIC",
  "SAN",
  "SAT",
  "SCL",
  "SDQ",
  "SEA",
  "SFO",
  "SJC",
  "SJO",
  "SJU",
  "SLC",
  "SMF",
  "SSA",
  "STL",
  "TPA",
  "UIO",
  "YHZ",
  "YOW",
  "YUL",
  "YVR",
  "YWG",
  "YYC",
  "YYZ",
]);

export interface LiveConfigTieredManifest {
  version: string;
  epochs: Record<string, string>;
  updatedAt: number;
}

function b64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

export async function liveConfigServeToken(secret: string, campaignId: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
  ]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(`livecfg-serve:${campaignId}`)));
  return b64url(sig.slice(0, 16));
}

export function buildLiveConfigServeUrl(
  origin: string,
  campaignId: string,
  token: string,
  format?: "snapshot",
): string {
  const base = origin.replace(/\/$/, "");
  const query = new URLSearchParams({ t: token });
  if (format) query.set("format", format);
  return `${base}/__livecfg/serve/${encodeURIComponent(campaignId)}?${query.toString()}`;
}

export function liveConfigR2ObjectKey(campaignId: string, token: string): string {
  return `__livecfg/${encodeURIComponent(campaignId)}-${token}.json`;
}

export function liveConfigManifestObjectKey(token: string): string {
  return `__livecfg/manifest-${token}.json`;
}

export function buildLiveConfigTieredUrl(tieredOrigin: string, campaignId: string, token: string): string {
  const base = tieredOrigin.replace(/\/$/, "");
  return `${base}/${liveConfigR2ObjectKey(campaignId, token)}`;
}

export function buildLiveConfigManifestUrl(tieredOrigin: string, token: string): string {
  const base = tieredOrigin.replace(/\/$/, "");
  return `${base}/${liveConfigManifestObjectKey(token)}`;
}

function isDisallowedHost(host: string): boolean {
  return (
    !host ||
    host === "localhost" ||
    host.includes("livecfg.internal") ||
    host.endsWith(".example") ||
    host.endsWith(".test") ||
    host.endsWith(".invalid")
  );
}

function parseHttpsHostname(raw: string): string | null {
  if (!/^https:\/\//i.test(raw)) return null;
  try {
    return new URL(raw).hostname.toLowerCase();
  } catch {
    return null;
  }
}

function sanitizeTieredOrigin(env: Env, rawValue: string | undefined): string | null {
  const raw = (rawValue ?? "").replace(/\/$/, "").trim();
  if (!raw || /^(off|false|0)$/i.test(raw)) return null;
  const host = parseHttpsHostname(raw);
  if (!host || isDisallowedHost(host)) return null;
  const trackerHost = parseHttpsHostname((env.TRACKER_ORIGIN ?? "").trim());
  if (trackerHost && host === trackerHost) return null;
  return raw;
}

export interface LiveConfigTieredOrigins {
  us: string | null;
  eu: string | null;
  ap: string | null;
  fallback: string | null;
}

export function resolveLiveConfigTieredOrigins(env: Env): LiveConfigTieredOrigins {
  return {
    us: sanitizeTieredOrigin(env, env.LIVECFG_TIERED_ORIGIN_US),
    eu: sanitizeTieredOrigin(env, env.LIVECFG_TIERED_ORIGIN_EU),
    ap: sanitizeTieredOrigin(env, env.LIVECFG_TIERED_ORIGIN_AP),
    fallback: sanitizeTieredOrigin(env, env.LIVECFG_TIERED_ORIGIN),
  };
}

function resolveColoRegion(colo?: string): "eu" | "ap" | "us" | null {
  const code = (colo ?? "").trim().toUpperCase();
  if (!code) return null;
  if (EU_COLOS.has(code)) return "eu";
  if (AP_COLOS.has(code)) return "ap";
  if (US_COLOS.has(code)) return "us";
  return null;
}

/**
 * Picks the nearest regional R2 Smart Tiered Cache origin, preferring the executing
 * Cloudflare PoP (`request.cf.colo`) to avoid cross-continent fetches when a visitor IP
 * geolocates differently from the serving colo, and falling back to `request.cf.continent`:
 * - EU / AF -> WEUR (`cfg-eu`)
 * - AS / OC -> APAC (`cfg-ap`)
 * - NA / SA / default -> WNAM (`cfg-us`)
 */
export function pickLiveConfigTieredOrigin(env: Env, continent?: string, colo?: string): string | null {
  const o = resolveLiveConfigTieredOrigins(env);
  const coloRegion = resolveColoRegion(colo);
  if (coloRegion === "eu") return o.eu ?? o.fallback ?? o.us ?? o.ap;
  if (coloRegion === "ap") return o.ap ?? o.fallback ?? o.us ?? o.eu;
  if (coloRegion === "us") return o.us ?? o.fallback ?? o.eu ?? o.ap;
  const c = (continent ?? "").trim().toUpperCase();
  if (c === "EU" || c === "AF") return o.eu ?? o.fallback ?? o.us ?? o.ap;
  if (c === "AS" || c === "OC") return o.ap ?? o.fallback ?? o.us ?? o.eu;
  return o.us ?? o.fallback ?? o.eu ?? o.ap;
}

/**
 * Resolves the dedicated external R2/CDN Smart Tiered Cache origin.
 * Never falls back to `TRACKER_ORIGIN` and rejects any origin sharing its hostname so the
 * Worker can never trigger same-zone self-fetch `522` / `bypass` loops.
 */
export function resolveLiveConfigTieredOrigin(env: Env, continent?: string, colo?: string): string | null {
  return pickLiveConfigTieredOrigin(env, continent, colo);
}

function listLiveConfigPurgeOrigins(env: Env): string[] {
  const o = resolveLiveConfigTieredOrigins(env);
  const regional = [o.us, o.eu, o.ap].filter((x): x is string => Boolean(x));
  if (regional.length > 0) return [...new Set(regional)];
  return o.fallback ? [o.fallback] : [];
}

function listLiveConfigBuckets(env: Env): R2Bucket[] {
  const regional = [env.LIVECFG_R2_US, env.LIVECFG_R2_EU, env.LIVECFG_R2_AP].filter((b): b is R2Bucket =>
    Boolean(b && typeof b.put === "function"),
  );
  if (regional.length > 0) return regional;
  return env.LANDING_MEDIA && typeof env.LANDING_MEDIA.put === "function" ? [env.LANDING_MEDIA] : [];
}

export function parseLiveConfigManifest(raw: unknown): LiveConfigTieredManifest | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  if (typeof o.version !== "string" || !o.version) return null;
  if (!o.epochs || typeof o.epochs !== "object" || Array.isArray(o.epochs)) return null;
  const epochs: Record<string, string> = {};
  for (const [k, v] of Object.entries(o.epochs as Record<string, unknown>)) {
    if (typeof v === "string" && v) epochs[k] = v;
  }
  const updatedAt = typeof o.updatedAt === "number" && Number.isFinite(o.updatedAt) ? o.updatedAt : 0;
  return { version: o.version, epochs, updatedAt };
}

export type LiveConfigPublishStatus = "complete" | "partial" | "failed";

export interface LiveConfigPublishOutcome {
  ok: boolean;
  status: LiveConfigPublishStatus;
  succeeded: number;
  total: number;
}

const MAX_MANIFEST_CAS_RETRIES = 4;
const manifestChains = new Map<string, Promise<unknown>>();

function serializeManifestWrite<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = manifestChains.get(key) ?? Promise.resolve();
  const next = prev.then(fn, fn);
  const tracked = next.then(
    () => {
      if (manifestChains.get(key) === tracked) manifestChains.delete(key);
    },
    () => {
      if (manifestChains.get(key) === tracked) manifestChains.delete(key);
    },
  );
  manifestChains.set(key, tracked);
  return next;
}

function summarizeBucketResults(total: number, succeeded: number): LiveConfigPublishOutcome {
  if (total === 0 || succeeded === 0) return { ok: false, status: "failed", succeeded: 0, total };
  if (succeeded === total) return { ok: true, status: "complete", succeeded, total };
  return { ok: false, status: "partial", succeeded, total };
}

async function putToAllBuckets(
  buckets: R2Bucket[],
  key: string,
  payload: string,
  opts: R2PutOptions,
): Promise<{ outcome: LiveConfigPublishOutcome; casConflict: boolean }> {
  const conditional = Boolean(opts.onlyIf);
  const attempt = async (bucket: R2Bucket) => {
    const res = await bucket.put(key, payload, opts);
    if (conditional && res === null) throw new Error("r2_cas_conflict");
    return res;
  };
  const results = await Promise.allSettled(buckets.map(attempt));
  const failedIndices: number[] = [];
  for (let i = 0; i < results.length; i++) {
    if (results[i].status === "rejected") failedIndices.push(i);
  }
  const hasCasConflict = results.some(
    (r) => r.status === "rejected" && r.reason instanceof Error && r.reason.message === "r2_cas_conflict",
  );
  if (hasCasConflict) {
    return { outcome: summarizeBucketResults(buckets.length, 0), casConflict: true };
  }
  if (failedIndices.length > 0) {
    const retries = await Promise.allSettled(failedIndices.map((idx) => attempt(buckets[idx])));
    for (let j = 0; j < failedIndices.length; j++) {
      results[failedIndices[j]] = retries[j];
    }
  }
  const succeeded = results.filter((r) => r.status === "fulfilled").length;
  return { outcome: summarizeBucketResults(buckets.length, succeeded), casConflict: false };
}

/**
 * Publishes `{ version, token, config }` JSON concurrently into all configured regional R2 buckets
 * (or legacy `LANDING_MEDIA` when regional bindings are absent).
 * Returns `true` only when all configured buckets succeed (partial failures return `false`).
 */
export async function publishLiveConfigTieredSnapshot(
  env: Env,
  campaignId: string,
  snapshot: unknown,
): Promise<boolean> {
  const buckets = listLiveConfigBuckets(env);
  const secret = env.CLICK_TOKEN_SECRET?.trim();
  if (buckets.length === 0 || !secret || !campaignId) return false;
  try {
    const token = await liveConfigServeToken(secret, campaignId);
    const key = liveConfigR2ObjectKey(campaignId, token);
    const payload = JSON.stringify(snapshot);
    const opts: R2PutOptions = {
      httpMetadata: { contentType: "application/json; charset=utf-8", cacheControl: TIERED_CACHE_CONTROL },
    };
    const { outcome } = await putToAllBuckets(buckets, key, payload, opts);
    return outcome.ok;
  } catch {
    return false;
  }
}

async function readManifestFromBuckets(
  buckets: R2Bucket[],
  key: string,
): Promise<{ parsed: LiveConfigTieredManifest | null; etag?: string }> {
  const reader = buckets.find((b) => typeof b.get === "function");
  if (!reader) return { parsed: null };
  const existing = await reader.get(key);
  if (!existing) return { parsed: null };
  const parsed = parseLiveConfigManifest(await existing.json().catch(() => null));
  const etag =
    typeof (existing as { etag?: unknown }).etag === "string" ? (existing as { etag: string }).etag : undefined;
  return { parsed, etag };
}

function buildNextManifest(
  version: string,
  existing: LiveConfigTieredManifest | null,
  epochPatch?: Record<string, string | null>,
): LiveConfigTieredManifest {
  const epochs: Record<string, string> = existing && existing.version === version ? { ...existing.epochs } : {};
  if (epochPatch) {
    for (const [cid, ep] of Object.entries(epochPatch)) {
      if (ep) epochs[cid] = ep;
      else delete epochs[cid];
    }
  }
  const prevUpdated = existing?.updatedAt ?? 0;
  return { version, epochs, updatedAt: Math.max(Date.now(), prevUpdated + 1) };
}

/**
 * Publishes or updates the global version/epoch manifest in all configured regional R2 buckets
 * using in-isolate serialization + conditional R2 etag CAS retries to prevent lost updates.
 */
export async function publishLiveConfigManifestDetailed(
  env: Env,
  version: string,
  epochPatch?: Record<string, string | null>,
): Promise<LiveConfigPublishOutcome> {
  const buckets = listLiveConfigBuckets(env);
  const secret = env.CLICK_TOKEN_SECRET?.trim();
  if (buckets.length === 0 || !secret || !version) return { ok: false, status: "failed", succeeded: 0, total: 0 };
  try {
    const token = await liveConfigServeToken(secret, MANIFEST_SCOPE);
    const key = liveConfigManifestObjectKey(token);
    return await serializeManifestWrite(key, async () => {
      for (let attempt = 0; attempt <= MAX_MANIFEST_CAS_RETRIES; attempt++) {
        const { parsed, etag } = epochPatch ? await readManifestFromBuckets(buckets, key) : { parsed: null };
        const manifest = buildNextManifest(version, parsed, epochPatch);
        const opts: R2PutOptions = {
          httpMetadata: { contentType: "application/json; charset=utf-8", cacheControl: TIERED_CACHE_CONTROL },
          ...(epochPatch && etag ? { onlyIf: { etagMatches: etag } } : {}),
        };
        const { outcome, casConflict } = await putToAllBuckets(buckets, key, JSON.stringify(manifest), opts);
        if (!casConflict) return outcome;
      }
      return { ok: false, status: "failed", succeeded: 0, total: buckets.length };
    });
  } catch {
    return { ok: false, status: "failed", succeeded: 0, total: buckets.length };
  }
}

export async function publishLiveConfigManifest(
  env: Env,
  version: string,
  epochPatch?: Record<string, string | null>,
): Promise<boolean> {
  const outcome = await publishLiveConfigManifestDetailed(env, version, epochPatch);
  return outcome.ok;
}

interface CfZoneLookupSecrets {
  CF_API_TOKEN?: string;
  CF_DOMAIN_TOKEN?: string;
  CLOUDFLARE_API_TOKEN?: string;
  CF_ZONE_ID?: string;
}

const zoneIdMemo = new Map<string, string>();

function extractCfApiToken(env: Env): string {
  const secrets = env as unknown as CfZoneLookupSecrets;
  return (secrets.CF_API_TOKEN || secrets.CF_DOMAIN_TOKEN || secrets.CLOUDFLARE_API_TOKEN || "").trim();
}

function apexCandidate(hostname: string): string {
  const parts = hostname.toLowerCase().split(".").filter(Boolean);
  return parts.length >= 2 ? parts.slice(-2).join(".") : hostname.toLowerCase();
}

async function resolveZoneId(env: Env, origin: string, apiToken: string): Promise<string | null> {
  const explicit = (env.CF_ZONE_ID || (env as unknown as CfZoneLookupSecrets).CF_ZONE_ID || "").trim();
  if (explicit) return explicit;
  const hostname = parseHttpsHostname(origin);
  if (!hostname) return null;
  const apex = apexCandidate(hostname);
  const cached = zoneIdMemo.get(apex);
  if (cached) return cached;
  try {
    const res = await fetch(`https://api.cloudflare.com/client/v4/zones?name=${encodeURIComponent(apex)}`, {
      headers: { authorization: `Bearer ${apiToken}` },
      signal: AbortSignal.timeout(2500),
    });
    if (!res.ok) return null;
    const body = (await res.json()) as { success?: boolean; result?: Array<{ id?: string }> };
    const id = body?.success ? body.result?.[0]?.id : undefined;
    if (typeof id === "string" && id.trim()) {
      zoneIdMemo.set(apex, id.trim());
      return id.trim();
    }
  } catch {
    /* best-effort lookup */
  }
  return null;
}

/**
 * Purges the version manifest and any affected campaign snapshot URLs across all configured
 * regional origins concurrently in Free-plan-compatible batches of 30. Best-effort; never throws.
 */
export async function purgeLiveConfigTieredUrls(env: Env, campaignIds: string[] = []): Promise<boolean> {
  const apiToken = extractCfApiToken(env);
  const secret = env.CLICK_TOKEN_SECRET?.trim();
  const origins = listLiveConfigPurgeOrigins(env);
  if (!apiToken || !secret || origins.length === 0) return false;
  try {
    const zoneId = await resolveZoneId(env, origins[0], apiToken);
    if (!zoneId) return false;
    const manifestToken = await liveConfigServeToken(secret, MANIFEST_SCOPE);
    const uniqueCids = [...new Set(campaignIds.filter(Boolean))];
    const campaignTokens = await Promise.all(
      uniqueCids.map(async (cid) => ({ cid, tok: await liveConfigServeToken(secret, cid) })),
    );
    const files: string[] = [];
    for (const origin of origins) {
      files.push(buildLiveConfigManifestUrl(origin, manifestToken));
      for (const { cid, tok } of campaignTokens) {
        files.push(buildLiveConfigTieredUrl(origin, cid, tok));
      }
    }
    const batches: string[][] = [];
    for (let i = 0; i < files.length; i += 30) {
      batches.push(files.slice(i, i + 30));
    }
    const results = await Promise.all(
      batches.map(async (batch) => {
        const res = await fetch(
          `https://api.cloudflare.com/client/v4/zones/${encodeURIComponent(zoneId)}/purge_cache`,
          {
            method: "POST",
            headers: { authorization: `Bearer ${apiToken}`, "content-type": "application/json" },
            body: JSON.stringify({ files: batch }),
            signal: AbortSignal.timeout(3000),
          },
        );
        return res.ok;
      }),
    );
    return results.every(Boolean);
  } catch {
    return false;
  }
}

export async function purgeLiveConfigServeUrl(env: Env, campaignId: string): Promise<boolean> {
  return purgeLiveConfigTieredUrls(env, campaignId ? [campaignId] : []);
}
