export interface FlowFavourite {
  id: string;
  is_favourite: 0 | 1;
}

/** A metadata-only write must never invalidate visitor or progression generations. */
export async function setFlowFavourite(db: D1Database, id: string, value: boolean): Promise<FlowFavourite | null> {
  const row = await db
    .prepare("UPDATE flows SET is_favourite = ? WHERE id = ? AND archived_at IS NULL RETURNING id, is_favourite")
    .bind(value ? 1 : 0, id)
    .first<{ id: number | string; is_favourite: 0 | 1 }>();
  return row ? { id: String(row.id), is_favourite: row.is_favourite } : null;
}
