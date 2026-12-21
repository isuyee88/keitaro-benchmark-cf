// Browser identity is independent of per-click Ct3 tokens and IP/UA uniqueness.
export const VISITOR_COOKIE_NAME = "__Host-cvb";
export const DEFAULT_BINDING_TTL_SECONDS = 24 * 60 * 60;
const DOMAIN = "track:visitor-binding:v1\0";
const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}";
const TOKEN = new RegExp(`^v1\\.(${UUID})\\.([A-Za-z0-9_-]{43})$`);
const encoder = new TextEncoder();

export interface VisitorBindingRequest {
  visitorKey: string;
  generation: string;
  eligibleFlowIds: string[];
  newFlowId: string | null;
  ttlSeconds: number;
}

export interface VisitorBindingResult {
  flowId: string | null;
}

export interface VisitorPairedRow {
  landingId: string;
  offerId: string;
  weight: number;
}

/** Target affinity is separate from Flow selection and never stores destination URLs or capabilities. */
export interface VisitorBundleBindingRequest {
  visitorKey: string;
  generation: string;
  flowId: string;
  flowVersionId: string;
  policy: "sl" | "slo";
  stage: "entry" | "cta";
  selectionStage: "before" | "after";
  eligibleLandingIds: readonly string[];
  eligibleOfferIds: readonly string[];
  proposedLandingId: string;
  proposedOfferId: string;
  ttlSeconds: number;
  /** Complete eligible pairs, never their Cartesian product. After entry returns only the Landing;
   * CTA rows are restricted to its one Landing and Before's signed chosen Offer, if applicable. */
  pairedRows?: readonly VisitorPairedRow[];
  rowSeed?: number;
}

export interface VisitorBundleBindingResult {
  landingId: string;
  offerId: string;
}

export interface VisitorBundleStub {
  selectVisitorBundle(input: VisitorBundleBindingRequest): Promise<VisitorBundleBindingResult>;
}

export interface VisitorBindingPolicyContext {
  /** Authenticated browser identity from visitorIdentity, shared by entry and CTA handlers. */
  visitorKey: string;
  /** Current Campaign policy epoch; handlers obtain policy/epoch from trusted configuration. */
  generation: string;
  flowId: string;
  policy: string | null | undefined;
  ttlSeconds?: number | null;
  privacy: boolean;
  trackingCookies: boolean;
}

export type VisitorTargetChoice = Omit<
  VisitorBundleBindingRequest,
  "visitorKey" | "generation" | "flowId" | "policy" | "ttlSeconds"
>;

export function resolveBindingPolicy(context: VisitorBindingPolicyContext): "sl" | "slo" | null {
  if (!context.privacy || !context.trackingCookies) return null;
  return context.policy === "sl" || context.policy === "slo" ? context.policy : null;
}

/** Shared SSOT for `selectVisitorBundle` dispatch with normalized TTL and optional pair fields. */
export function dispatchVisitorBinding(
  stub: VisitorBundleStub,
  context: VisitorBindingPolicyContext,
  policy: "sl" | "slo",
  choice: VisitorTargetChoice,
  flowIdOverride?: string,
): Promise<VisitorBundleBindingResult> {
  return stub.selectVisitorBundle({
    visitorKey: context.visitorKey,
    generation: context.generation,
    flowId: flowIdOverride ?? context.flowId,
    policy,
    ttlSeconds: bindingTtlSeconds(context.ttlSeconds),
    flowVersionId: choice.flowVersionId,
    stage: choice.stage,
    selectionStage: choice.selectionStage,
    eligibleLandingIds: choice.eligibleLandingIds,
    eligibleOfferIds: choice.eligibleOfferIds,
    proposedLandingId: choice.proposedLandingId,
    proposedOfferId: choice.proposedOfferId,
    ...(choice.pairedRows === undefined ? {} : { pairedRows: choice.pairedRows }),
    ...(choice.rowSeed === undefined ? {} : { rowSeed: choice.rowSeed }),
  });
}

/** Policy-gated SSOT helper returning null when visitor binding is disabled. */
export function bindVisitorTarget(
  stub: VisitorBundleStub,
  context: VisitorBindingPolicyContext,
  choice: VisitorTargetChoice,
  flowIdOverride?: string,
): Promise<VisitorBundleBindingResult> | null {
  const policy = resolveBindingPolicy(context);
  if (!policy) return null;
  return dispatchVisitorBinding(stub, context, policy, choice, flowIdOverride);
}

export function bindingTtlSeconds(value: unknown): number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 31_536_000
    ? value
    : DEFAULT_BINDING_TTL_SECONDS;
}

function encode(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

async function key(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
    "verify",
  ]);
}

function parseVisitorCookieToken(cookieHeader: string): string | null {
  if (cookieHeader.length > 8192) return null;
  const values = cookieHeader
    .split(";")
    .map((part) => part.trim())
    .filter((part) => part.startsWith(`${VISITOR_COOKIE_NAME}=`));
  return values.length === 1 ? values[0].slice(VISITOR_COOKIE_NAME.length + 1) : null;
}

async function verifyVisitorCookieId(
  token: string | null,
  currentSecret: string,
  previousSecret: string,
): Promise<string | null> {
  const candidate = token ? TOKEN.exec(token) : null;
  if (!candidate) return null;
  const signature = Uint8Array.from(atob(candidate[2].replace(/-/g, "+").replace(/_/g, "/") + "="), (char) =>
    char.charCodeAt(0),
  );
  for (const secret of [currentSecret, previousSecret]) {
    if (
      secret &&
      (await crypto.subtle.verify("HMAC", await key(secret), signature, encoder.encode(`${DOMAIN}${candidate[1]}`)))
    ) {
      return candidate[1];
    }
  }
  return null;
}

async function sha256Hex(value: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(value)));
  return [...digest].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Verify an existing signed cookie without minting a new identity (SSOT for CTA & read-only paths). */
export async function verifyVisitorIdentity(
  cookieHeader: string,
  currentSecret: string,
  previousSecret: string,
): Promise<string | null> {
  const visitorId = await verifyVisitorCookieId(parseVisitorCookieToken(cookieHeader), currentSecret, previousSecret);
  return visitorId ? sha256Hex(visitorId) : null;
}

/** Invalid, duplicate or unsigned cookies get a new random identity; previous-key cookies rotate safely. */
export async function visitorIdentity(
  cookieHeader: string,
  currentSecret: string,
  previousSecret: string,
): Promise<{ visitorKey: string; token: string }> {
  const visitorId =
    (await verifyVisitorCookieId(parseVisitorCookieToken(cookieHeader), currentSecret, previousSecret)) ||
    crypto.randomUUID();
  const signature = new Uint8Array(
    await crypto.subtle.sign("HMAC", await key(currentSecret), encoder.encode(`${DOMAIN}${visitorId}`)),
  );
  return {
    visitorKey: await sha256Hex(visitorId),
    token: `v1.${visitorId}.${encode(signature)}`,
  };
}

export function visitorCookie(token: string): string {
  // Identity is shared across Campaigns; a short Campaign TTL must not expire another one's identity.
  return `${VISITOR_COOKIE_NAME}=${token}; Max-Age=31536000; Path=/; Secure; HttpOnly; SameSite=Lax`;
}
