import { parseInboundAliases, type InboundAliases } from "../../shared/flow-filters";
import { CACHE_TTL } from "./cache";

export function storedInboundAliases(raw: unknown): InboundAliases {
  if (raw == null || raw === "") return {};
  try {
    const parsed = parseInboundAliases(typeof raw === "string" ? JSON.parse(raw) : raw);
    return parsed.ok ? parsed.aliases : {};
  } catch {
    return {};
  }
}

export async function syncSourceConfig(kv: KVNamespace | undefined, row: Record<string, unknown>): Promise<void> {
  if (!kv || typeof row.id !== "string") return;
  await kv.put(
    `source:${row.id}`,
    JSON.stringify({
      sourceId: row.id,
      status: row.archived_at ? "archived" : (row.status ?? "active"),
      inboundAliases: storedInboundAliases(row.inbound_parameters),
    }),
    { expirationTtl: CACHE_TTL.campaignConfigKv },
  );
}

/** The Campaign's configured Source supplies mappings; an inbound source dimension cannot select arbitrary mappings. */
export async function loadSourceInboundAliases(
  kv: KVNamespace,
  sourceId?: string,
  db?: D1Database,
): Promise<InboundAliases> {
  if (!sourceId) return {};
  try {
    const raw = await kv.get(`source:${sourceId}`);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && parsed.sourceId === sourceId && ["active", "paused", "archived"].includes(parsed.status))
        return parsed.status === "active" ? storedInboundAliases(parsed.inboundAliases) : {};
    }
  } catch {
    /* A missing or unreadable cache does not establish the Source's current configuration. */
  }
  if (!db) return {};
  try {
    const row = await db
      .prepare("SELECT id, status, archived_at, inbound_parameters FROM sources WHERE id = ?")
      .bind(sourceId)
      .first<Record<string, unknown>>();
    if (!row) return {};
    const snapshot = { ...row, id: sourceId };
    try {
      await syncSourceConfig(kv, snapshot);
    } catch {
      /* This request can still use the authoritative D1 row when cache publication fails. */
    }
    return !row.archived_at && row.status === "active" ? storedInboundAliases(row.inbound_parameters) : {};
  } catch {
    return {};
  }
}
