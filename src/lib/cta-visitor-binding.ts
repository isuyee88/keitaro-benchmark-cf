import type { Env } from "../types";
import { dbSession, queryOne } from "../infra/db";
import { visitorShardName } from "./click-flow-select";
import type { CtaTokenPayload, CtaDeliveryTokenPayload } from "./cta-token";
import type { IndependentTargetBinding } from "./independent-runtime";
import { independentVisitorBinding } from "./independent-visitor-binding";
import { mainSettingsSchema, privacySettingsSchema } from "./settings";
import { visitorIdentity, VISITOR_COOKIE_NAME, type VisitorBundleStub } from "./visitor-binding";

const defaultPrivacy = privacySettingsSchema.parse({}).allowCollectingData;
const defaultTrackingCookies = mainSettingsSchema.parse({}).trackingCookies;
const PRIMARY_READ_TIMEOUT_MS = 1000;
interface BindingAuthority {
  id: string | number;
  bind_visitors: unknown;
  binding_generation: unknown;
  cookies_ttl: unknown;
  privacy_key: string | null;
  privacy_value: unknown;
  main_key: string | null;
  main_value: unknown;
}

async function boundedAuthorityRead(read: Promise<BindingAuthority | null>): Promise<BindingAuthority | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      read,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error("CTA binding authority deadline")), PRIMARY_READ_TIMEOUT_MS);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function settingAllowed(key: string | null, value: unknown, field: string, fallback: boolean): boolean {
  if (key === null) return fallback;
  if (typeof value !== "string" || value.length > 65_536) return false;
  try {
    const parsed: unknown = JSON.parse(value);
    return (
      parsed !== null &&
      typeof parsed === "object" &&
      !Array.isArray(parsed) &&
      (parsed as Record<string, unknown>)[field] === true
    );
  } catch {
    return false;
  }
}

/** CTA may reuse an authenticated cookie, but never creates or renews browser identity. */
async function existingVisitor(request: Request, env: Env): Promise<string | null> {
  const header = request.headers.get("cookie") ?? "";
  if (header.length > 8192 || typeof env.CLICK_TOKEN_SECRET !== "string" || !env.CLICK_TOKEN_SECRET) return null;
  const cookies = header
    .split(";")
    .map((part) => part.trim())
    .filter((part) => part.startsWith(`${VISITOR_COOKIE_NAME}=`));
  if (cookies.length !== 1) return null;
  const token = cookies[0].slice(VISITOR_COOKIE_NAME.length + 1);
  const previous = typeof env.CLICK_TOKEN_SECRET_PREVIOUS === "string" ? env.CLICK_TOKEN_SECRET_PREVIOUS : "";
  const browser = await visitorIdentity(header, env.CLICK_TOKEN_SECRET, previous);
  if (browser.token !== token) {
    if (!previous) return null;
    // Re-signing a valid previous-key cookie preserves its identity but changes its signature.
    // Reverify against that key to distinguish rotation from visitorIdentity's invalid-cookie fallback.
    const old = await visitorIdentity(header, previous, "");
    if (old.token !== token || old.visitorKey !== browser.visitorKey) return null;
  }
  return browser.visitorKey;
}

/** 权威行校验：Campaign 匹配、绑定档位、代次、TTL 界与隐私/追踪开关全部放行才算有效。 */
function validBindingAuthority(
  row: BindingAuthority | null | undefined,
  capability: CtaTokenPayload | CtaDeliveryTokenPayload,
): boolean {
  if (!row || String(row.id) !== capability.campaignId) return false;
  if (row.bind_visitors !== "sl" && row.bind_visitors !== "slo") return false;
  if (
    typeof row.binding_generation !== "string" ||
    !row.binding_generation.trim() ||
    row.binding_generation.length > 128
  )
    return false;
  if (
    row.cookies_ttl !== null &&
    (typeof row.cookies_ttl !== "number" ||
      !Number.isInteger(row.cookies_ttl) ||
      row.cookies_ttl < 1 ||
      row.cookies_ttl > 31_536_000)
  )
    return false;
  if (!settingAllowed(row.privacy_key, row.privacy_value, "allowCollectingData", defaultPrivacy)) return false;
  if (!settingAllowed(row.main_key, row.main_value, "trackingCookies", defaultTrackingCookies)) return false;
  return true;
}

/** The router must supply its already verified capability; URL/query parameters grant no scope. */
export async function ctaVisitorBinding(
  request: Request,
  env: Env,
  capability: CtaTokenPayload | CtaDeliveryTokenPayload,
): Promise<IndependentTargetBinding | undefined> {
  if (!capability.privacy || !capability.collectClicks) return undefined;
  try {
    const visitorKey = await existingVisitor(request, env);
    if (!visitorKey || typeof env.DB.withSession !== "function") return undefined;
    // One primary query observes policy, epoch, TTL and global switches at the same database snapshot.
    const row = await boundedAuthorityRead(
      queryOne<BindingAuthority>(
        dbSession(env.DB),
        `
      SELECT c.id,c.bind_visitors,c.binding_generation,c.cookies_ttl,
        p.key AS privacy_key,p.value AS privacy_value,m.key AS main_key,m.value AS main_value
      FROM campaigns c LEFT JOIN app_settings p ON p.key='privacy' LEFT JOIN app_settings m ON m.key='main'
      WHERE c.id=? AND c.state='active' AND c.archived_at IS NULL LIMIT 1
    `,
        [capability.campaignId],
      ),
    );
    if (!validBindingAuthority(row, capability)) return undefined;
    // 校验通过后按权威快照构建独立目标绑定（同一数据库快照的 epoch/TTL/开关）。
    const authority = row as BindingAuthority;
    const generation = authority.binding_generation as string;
    const bindPolicy = authority.bind_visitors as "sl" | "slo";
    const ttlSeconds = authority.cookies_ttl as number | null;
    const colo = String((request as Request & { cf?: { colo?: unknown } }).cf?.colo ?? "");
    const shardName = visitorShardName(capability.campaignId, colo, env.UNIQUE_SCOPE);
    return independentVisitorBinding(
      env.UNIQUE_DO.get(env.UNIQUE_DO.idFromName(shardName)) as unknown as VisitorBundleStub,
      {
        visitorKey,
        generation,
        flowId: capability.flowId,
        policy: bindPolicy,
        ttlSeconds,
        privacy: true,
        trackingCookies: true,
      },
    );
  } catch {
    // An unknown binding authority disables affinity; runtime still validates navigation eligibility.
    return undefined;
  }
}
