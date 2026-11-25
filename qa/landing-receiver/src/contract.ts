export const TRACKER_ORIGIN = "https://p.isuyee.com";
export const JOURNAL_NAME = "landing-qa-journal-v1";
export const LIMITS = Object.freeze({
  runs: 32,
  casesPerRun: 96,
  eventsPerCase: 64,
  eventsPerRun: 1024,
  eventsTotal: 32768,
  minTtlSeconds: 60,
  maxTtlSeconds: 86400,
  runBodyBytes: 16384,
  receiverBodyBytes: 8192,
  urlBytes: 16384,
  capabilityChars: 8192,
  eventBytes: 1024,
});

export interface ReceiverCase {
  method: "GET" | "POST";
  outcome: "success" | "failure";
  scope: "campaign" | "source";
}
export interface QaCase {
  id: string;
  receiver?: ReceiverCase;
}
export interface QaRun {
  run: string;
  ttlSeconds: number;
  cases: QaCase[];
}
export type Route =
  | { kind: "health" }
  | { kind: "create" }
  | { kind: "read"; run: string }
  | { kind: "lp" | "offer" | "receive"; run: string; caseId: string };
export class InputError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
  ) {
    super(code);
  }
}
export function reject(status = 400, code = "invalid_input"): never {
  throw new InputError(status, code);
}
const slug = (value: unknown): value is string => typeof value === "string" && /^[a-z0-9][a-z0-9-]{0,63}$/.test(value);
const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const onlyKeys = (value: Record<string, unknown>, allowed: string[]) =>
  Object.keys(value).every((key) => allowed.includes(key));

export function parseRoute(path: string): Route | null {
  if (path === "/health") return { kind: "health" };
  if (path === "/admin/runs") return { kind: "create" };
  const parts = path.split("/");
  if (parts.length === 4 && parts[1] === "admin" && parts[2] === "runs" && slug(parts[3]))
    return { kind: "read", run: parts[3] };
  if (parts.length === 4 && ["lp", "offer", "receive"].includes(parts[1]) && slug(parts[2]) && slug(parts[3])) {
    return { kind: parts[1] as "lp" | "offer" | "receive", run: parts[2], caseId: parts[3] };
  }
  return null;
}

export function parseRun(input: unknown): QaRun {
  if (
    !record(input) ||
    !onlyKeys(input, ["run", "ttlSeconds", "cases"]) ||
    !slug(input.run) ||
    !Number.isInteger(input.ttlSeconds) ||
    (input.ttlSeconds as number) < LIMITS.minTtlSeconds ||
    (input.ttlSeconds as number) > LIMITS.maxTtlSeconds ||
    !Array.isArray(input.cases) ||
    input.cases.length === 0 ||
    input.cases.length > LIMITS.casesPerRun
  )
    reject();
  const cases = input.cases.map((item: unknown): QaCase => {
    if (!record(item) || !onlyKeys(item, ["id", "receiver"]) || !slug(item.id)) reject();
    if (item.receiver === undefined) return { id: item.id };
    const receiver = item.receiver;
    if (
      !record(receiver) ||
      !onlyKeys(receiver, ["method", "outcome", "scope"]) ||
      !["GET", "POST"].includes(receiver.method as string) ||
      !["success", "failure"].includes(receiver.outcome as string) ||
      !["campaign", "source"].includes(receiver.scope as string)
    )
      reject();
    return {
      id: item.id,
      receiver: {
        method: receiver.method as ReceiverCase["method"],
        outcome: receiver.outcome as ReceiverCase["outcome"],
        scope: receiver.scope as ReceiverCase["scope"],
      },
    };
  });
  if (new Set(cases.map((item) => item.id)).size !== cases.length) reject();
  return { run: input.run, ttlSeconds: input.ttlSeconds as number, cases };
}

export async function sha256(value: string): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
export async function runHash(run: QaRun): Promise<string> {
  return sha256(JSON.stringify({ ...run, cases: [...run.cases].sort((a, b) => a.id.localeCompare(b.id)) }));
}
export async function verifyCredential(
  actual: string | null | undefined,
  expected: string | undefined,
): Promise<boolean> {
  if (
    typeof actual !== "string" ||
    typeof expected !== "string" ||
    !/^[A-Za-z0-9_-]{32,128}$/.test(actual) ||
    !/^[A-Za-z0-9_-]{32,128}$/.test(expected)
  )
    return false;
  const [left, right] = await Promise.all([sha256(actual), sha256(expected)]);
  let different = 0;
  for (let index = 0; index < 64; index++) different |= left.charCodeAt(index) ^ right.charCodeAt(index);
  return different === 0;
}

export function strictParams(params: URLSearchParams, allowed: readonly string[]): void {
  const seen = new Set<string>();
  for (const [key] of params) {
    if (!allowed.includes(key) || seen.has(key)) reject();
    seen.add(key);
  }
}
export function capability(params: URLSearchParams): string {
  strictParams(params, ["_cta"]);
  const token = params.get("_cta");
  if (!token || token.length > LIMITS.capabilityChars || !/^[A-Za-z0-9_.-]+$/.test(token)) reject();
  return token;
}
const identifier = (value: unknown, empty = false): value is string =>
  typeof value === "string" && ((empty && value === "") || /^[A-Za-z0-9_-]{1,64}$/.test(value));

const SHORT_SUBID = /^[0-9A-HJKMNP-TV-Z]{26}$/i;

/** Shape checks only: acceptance independently verifies this signed token in memory. */
export async function parseOffer(params: URLSearchParams): Promise<Record<string, string>> {
  strictParams(params, ["subid"]);
  const token = params.get("subid");
  if (!token || token.length > LIMITS.capabilityChars) reject();
  // Current outbound subid: a 26-char Crockford Base32 click reference. It carries no offer
  // facts, so acceptance must read campaign/offer/flow from the observed offer URL instead.
  // The returned clickId is the raw 26-char reference, not a UUID.
  if (SHORT_SUBID.test(token)) return { clickId: token };
  if (!/^[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]+$/.test(token)) reject();
  let input: unknown;
  try {
    const payload = token.slice(23).replace(/-/g, "+").replace(/_/g, "/");
    const bytes = Uint8Array.from(atob(payload), (char) => char.charCodeAt(0));
    input = JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes));
  } catch {
    reject();
  }
  if (
    !record(input) ||
    !onlyKeys(input, [
      "clickId",
      "campaignId",
      "offerId",
      "landingId",
      "flowId",
      "sourceId",
      "variant",
      "issuedAt",
      "attributionLocked",
    ]) ||
    !identifier(input.clickId) ||
    !identifier(input.campaignId) ||
    !identifier(input.offerId) ||
    !identifier(input.landingId, true) ||
    !identifier(input.flowId, true) ||
    !identifier(input.variant, true) ||
    (input.sourceId !== undefined && !identifier(input.sourceId, true)) ||
    (input.attributionLocked !== undefined && typeof input.attributionLocked !== "boolean") ||
    typeof input.issuedAt !== "string" ||
    input.issuedAt.length > 40 ||
    !Number.isFinite(Date.parse(input.issuedAt))
  )
    reject();
  return {
    subidHash: await sha256(token),
    clickHash: await sha256(input.clickId as string),
    campaignId: input.campaignId as string,
    offerId: input.offerId as string,
    landingId: input.landingId as string,
    flowId: input.flowId as string,
    sourceId: (input.sourceId ?? "") as string,
  };
}

const receiverFields = [
  "key",
  "click_id",
  "conversion_id",
  "campaign_id",
  "offer_id",
  "status",
  "revenue",
  "payout",
  "cost",
];
export async function parseReceiver(params: URLSearchParams): Promise<Record<string, string>> {
  strictParams(params, receiverFields);
  const clickId = params.get("click_id");
  const conversionId = params.get("conversion_id");
  const campaignId = params.get("campaign_id");
  const offerId = params.get("offer_id");
  const status = params.get("status");
  if (
    !identifier(clickId) ||
    !conversionId ||
    !/^[A-Za-z0-9_.-]{1,128}$/.test(conversionId) ||
    !identifier(campaignId) ||
    !identifier(offerId) ||
    !status ||
    !/^[a-z][a-z0-9_-]{0,31}$/.test(status)
  )
    reject();
  const monetary: Record<string, string> = {};
  for (const name of ["revenue", "payout", "cost"]) {
    const value = params.get(name);
    if (value === null) continue;
    if (!/^-?\d{1,9}(?:\.\d{1,6})?$/.test(value)) reject();
    monetary[name] = value;
  }
  return {
    clickHash: await sha256(clickId),
    conversionHash: await sha256(conversionId),
    campaignId,
    offerId,
    status,
    ...monetary,
  };
}

export async function boundedBody(request: Request, maxBytes: number): Promise<string> {
  const length = request.headers.get("content-length");
  if (length !== null && (!/^\d+$/.test(length) || Number(length) > maxBytes)) reject(413, "body_too_large");
  if (!request.body) return "";
  const reader = request.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false });
  let bytes = 0;
  let value = "";
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      bytes += part.value.byteLength;
      if (bytes > maxBytes) {
        await reader.cancel();
        reject(413, "body_too_large");
      }
      value += decoder.decode(part.value, { stream: true });
    }
    return value + decoder.decode();
  } catch (error) {
    if (error instanceof InputError) throw error;
    reject(400, "invalid_body");
  } finally {
    reader.releaseLock();
  }
}
