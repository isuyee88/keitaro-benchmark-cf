const PUBLICATION_LEASE_MS = 60_000;
const MAX_PUBLICATION_BATCH = 20;

type SnapshotWriter = (campaignId: string) => Promise<void>;

async function enqueue(db: D1Database, campaignId: string): Promise<void> {
  await db
    .prepare(
      `INSERT INTO flow_campaign_publications (campaign_id) VALUES (?)
    ON CONFLICT(campaign_id) DO UPDATE SET generation = generation + 1,
      updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
    )
    .bind(campaignId)
    .run();
}

/** Every writer shares this lease; a late writer always retains a newer pending generation. */
async function publishQueued(db: D1Database, campaignId: string, writeSnapshot: SnapshotWriter): Promise<boolean> {
  const token = crypto.randomUUID();
  const now = new Date().toISOString();
  const lease = await db
    .prepare(
      `UPDATE flow_campaign_publications SET lease_token = ?, lease_until = ?
    WHERE campaign_id = ? AND generation <> published_generation
      AND (lease_until IS NULL OR lease_until <= ?)
    RETURNING generation`,
    )
    .bind(token, new Date(Date.now() + PUBLICATION_LEASE_MS).toISOString(), campaignId, now)
    .first<{ generation: number }>();
  if (!lease) return false;
  try {
    await writeSnapshot(campaignId);
    const finishedAt = new Date().toISOString();
    const ack = await db
      .prepare(
        `UPDATE flow_campaign_publications
      SET published_generation = ?, published_at = ?
      WHERE campaign_id = ? AND generation = ? AND lease_token = ? AND lease_until > ?`,
      )
      .bind(lease.generation, finishedAt, campaignId, lease.generation, token, finishedAt)
      .run();
    if (Number(ack.meta.changes) > 0) return true;
    await enqueue(db, campaignId);
    return false;
  } catch (error) {
    // Even an uncertain late KV response may have overwritten a newer acknowledged snapshot.
    await enqueue(db, campaignId);
    throw error;
  } finally {
    try {
      await db
        .prepare(
          "UPDATE flow_campaign_publications SET lease_token = NULL, lease_until = NULL WHERE campaign_id = ? AND lease_token = ?",
        )
        .bind(campaignId, token)
        .run();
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
  const pending = await db
    .prepare(
      `SELECT campaign_id FROM flow_campaign_publications
    WHERE generation <> published_generation ORDER BY updated_at, campaign_id LIMIT ?`,
    )
    .bind(limit)
    .all<{ campaign_id: string }>();
  let published = 0;
  for (const row of pending.results) {
    try {
      if (await publishQueued(db, row.campaign_id, writeSnapshot)) published += 1;
    } catch {
      /* The queue retains failed campaigns without blocking the rest of this batch. */
    }
  }
  return { attempted: pending.results.length, published };
}
