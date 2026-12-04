import { executeSql, queryAll, queryOne } from "../infra/db";

const PUBLICATION_LEASE_MS = 60_000;
const MAX_PUBLICATION_BATCH = 20;

type SnapshotWriter = (campaignId: string) => Promise<void>;

async function enqueue(db: D1Database, campaignId: string): Promise<void> {
  await executeSql(
    db,
    `INSERT INTO flow_campaign_publications (campaign_id) VALUES (?)
    ON CONFLICT(campaign_id) DO UPDATE SET generation = generation + 1,
      updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
    [campaignId],
  );
}

/** Every writer shares this lease; a late writer always retains a newer pending generation. */
async function publishQueued(db: D1Database, campaignId: string, writeSnapshot: SnapshotWriter): Promise<boolean> {
  const token = crypto.randomUUID();
  const now = new Date().toISOString();
  const lease = await queryOne<{ generation: number }>(
    db,
    `UPDATE flow_campaign_publications SET lease_token = ?, lease_until = ?
    WHERE campaign_id = ? AND generation <> published_generation
      AND (lease_until IS NULL OR lease_until <= ?)
    RETURNING generation`,
    [token, new Date(Date.now() + PUBLICATION_LEASE_MS).toISOString(), campaignId, now],
  );
  if (!lease) return false;
  try {
    await writeSnapshot(campaignId);
    const finishedAt = new Date().toISOString();
    const ack = await executeSql(
      db,
      `UPDATE flow_campaign_publications
      SET published_generation = ?, published_at = ?
      WHERE campaign_id = ? AND generation = ? AND lease_token = ? AND lease_until > ?`,
      [lease.generation, finishedAt, campaignId, lease.generation, token, finishedAt],
    );
    if (ack.changes > 0) return true;
    await enqueue(db, campaignId);
    return false;
  } catch (error) {
    // Even an uncertain late KV response may have overwritten a newer acknowledged snapshot.
    await enqueue(db, campaignId);
    throw error;
  } finally {
    try {
      await executeSql(
        db,
        "UPDATE flow_campaign_publications SET lease_token = NULL, lease_until = NULL WHERE campaign_id = ? AND lease_token = ?",
        [campaignId, token],
      );
    } catch {
      /* Expiry permits a later bounded Cron attempt. */
    }
  }
}

export async function publishCampaignFlows(
  db: D1Database,
  campaignId: string,
  writeSnapshot: SnapshotWriter,
): Promise<boolean> {
  await enqueue(db, campaignId);
  return publishQueued(db, campaignId, writeSnapshot);
}

export async function drainCampaignPublications(
  db: D1Database,
  writeSnapshot: SnapshotWriter,
  options: { limit?: number } = {},
) {
  const limit = Math.min(MAX_PUBLICATION_BATCH, Math.max(0, Math.trunc(options.limit ?? 10)));
  if (!Number.isFinite(limit) || limit === 0) return { attempted: 0, published: 0 };
  const rows = await queryAll<{ campaign_id: string }>(
    db,
    `SELECT campaign_id FROM flow_campaign_publications
    WHERE generation <> published_generation ORDER BY updated_at, campaign_id LIMIT ?`,
    [limit],
  );
  let published = 0;
  for (const row of rows) {
    try {
      if (await publishQueued(db, row.campaign_id, writeSnapshot)) published += 1;
    } catch {
      /* The queue retains failed campaigns without blocking the rest of this batch. */
    }
  }
  return { attempted: rows.length, published };
}
