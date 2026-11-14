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

/** Invalid, duplicate or unsigned cookies get a new random identity; previous-key cookies rotate safely. */
export async function visitorIdentity(
  cookieHeader: string,
  currentSecret: string,
  previousSecret: string,
): Promise<{ visitorKey: string; token: string }> {
  const values =
    cookieHeader.length <= 8192
      ? cookieHeader
          .split(";")
          .map((part) => part.trim())
          .filter((part) => part.startsWith(`${VISITOR_COOKIE_NAME}=`))
      : [];
  const candidate = values.length === 1 ? TOKEN.exec(values[0].slice(VISITOR_COOKIE_NAME.length + 1)) : null;
  let visitorId = "";
  if (candidate) {
    const signature = Uint8Array.from(atob(candidate[2].replace(/-/g, "+").replace(/_/g, "/") + "="), (char) =>
      char.charCodeAt(0),
    );
    for (const secret of [currentSecret, previousSecret]) {
      if (
        secret &&
        (await crypto.subtle.verify("HMAC", await key(secret), signature, encoder.encode(`${DOMAIN}${candidate[1]}`)))
      ) {
        visitorId = candidate[1];
        break;
      }
    }
  }
  visitorId ||= crypto.randomUUID();
  const signature = new Uint8Array(
    await crypto.subtle.sign("HMAC", await key(currentSecret), encoder.encode(`${DOMAIN}${visitorId}`)),
  );
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(visitorId)));
  return {
    visitorKey: [...digest].map((byte) => byte.toString(16).padStart(2, "0")).join(""),
    token: `v1.${visitorId}.${encode(signature)}`,
  };
}

export function visitorCookie(token: string): string {
  // Identity is shared across Campaigns; a short Campaign TTL must not expire another one's identity.
  return `${VISITOR_COOKIE_NAME}=${token}; Max-Age=31536000; Path=/; Secure; HttpOnly; SameSite=Lax`;
}
