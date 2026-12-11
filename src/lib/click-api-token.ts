/** Click API capability lifecycle. Never store or return the plaintext outside rotation. */
import { dbSession, queryOne } from "../infra/db";

const TOKEN_FORMAT = /^cai1_[A-Za-z0-9_-]{43}$/;

export interface ClickApiTokenMetadata {
  enabled: boolean;
  has_token: boolean;
  issued_at: string | null;
}

interface MetadataRow {
  enabled: number | null;
  has_token: number;
  issued_at: string | null;
}

interface AuthenticatedCampaign {
  id: string;
  default_offer_id: string | null;
  default_source_id: string | null;
  cookies_ttl: number | null;
}

export type ClickApiAuthentication = { ok: true; campaign: AuthenticatedCampaign } | { ok: false; status: 401 | 409 };

export type ClickApiTokenAction = "rotate" | "disable" | "revoke";

function primary(db: D1Database): D1DatabaseSession {
  // Fail closed rather than accepting a stale replica after disable/rotation.
  if (typeof db.withSession !== "function") throw new Error("Click API primary storage unavailable");
  return dbSession(db, "first-primary") as unknown as D1DatabaseSession;
}

async function digest(token: string): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token)));
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function generateToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const encoded = btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
  return `cai1_${encoded}`;
}

const metadata = (row: MetadataRow): ClickApiTokenMetadata => ({
  enabled: row.enabled === 1,
  has_token: row.has_token === 1,
  issued_at: row.issued_at,
});

export async function readCampaignClickApiToken(
  db: D1Database,
  campaignId: string,
): Promise<ClickApiTokenMetadata | null> {
  const row = await queryOne<MetadataRow>(
    primary(db),
    `SELECT t.enabled, t.token_hash IS NOT NULL AS has_token, t.issued_at
     FROM campaigns c LEFT JOIN campaign_click_api_tokens t ON t.campaign_id = c.id
     WHERE c.id = ? AND c.archived_at IS NULL`,
    [campaignId],
  );
  return row ? metadata(row) : null;
}

export async function mutateCampaignClickApiToken(
  db: D1Database,
  campaignId: string,
  action: ClickApiTokenAction,
): Promise<(ClickApiTokenMetadata & { token?: string }) | null> {
  const session = primary(db);
  const token = action === "rotate" ? generateToken() : undefined;
  const hash = token ? await digest(token) : null;
  const now = new Date().toISOString();
  // The same statement checks the Campaign and mutates its credentials, so an
  // archive between requests cannot issue or alter credentials for an archived row.
  const updates =
    action === "rotate"
      ? "token_hash = excluded.token_hash, enabled = 1, issued_at = excluded.issued_at, updated_at = excluded.updated_at"
      : action === "revoke"
        ? "token_hash = NULL, enabled = 0, updated_at = excluded.updated_at"
        : "enabled = 0, updated_at = excluded.updated_at";
  const row = await queryOne<MetadataRow>(
    session,
    `INSERT INTO campaign_click_api_tokens (campaign_id, token_hash, enabled, issued_at, updated_at)
     SELECT id, ?, ?, ?, ? FROM campaigns WHERE id = ? AND archived_at IS NULL
     ON CONFLICT (campaign_id) DO UPDATE SET ${updates}
     RETURNING enabled, token_hash IS NOT NULL AS has_token, issued_at`,
    [hash, action === "rotate" ? 1 : 0, token ? now : null, now, campaignId],
  );
  return row ? { ...metadata(row), ...(token ? { token } : {}) } : null;
}

/** Hash lookup on the primary is the sole authority; legacy Campaign.token is inert. */
export async function authenticateClickApiToken(db: D1Database, token: string): Promise<ClickApiAuthentication> {
  if (!TOKEN_FORMAT.test(token)) return { ok: false, status: 401 };
  const session = primary(db);
  const row = await queryOne<{
    id: number | string;
    default_offer_id: string | null;
    default_source_id: string | null;
    cookies_ttl: number | null;
    enabled: number;
  }>(
    session,
    `SELECT c.id, c.default_offer_id, c.default_source_id, c.cookies_ttl, t.enabled
     FROM campaign_click_api_tokens t JOIN campaigns c ON c.id = t.campaign_id
     WHERE t.token_hash = ? AND c.archived_at IS NULL AND c.state = 'active'`,
    [await digest(token)],
  );
  if (!row) return { ok: false, status: 401 };
  if (row.enabled !== 1) return { ok: false, status: 409 };
  return {
    ok: true,
    campaign: {
      id: String(row.id),
      default_offer_id: row.default_offer_id,
      default_source_id: row.default_source_id,
      cookies_ttl: row.cookies_ttl,
    },
  };
}
