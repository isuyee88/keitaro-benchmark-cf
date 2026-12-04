import { queryOne } from "../infra/db";

export interface FlowFavourite {
  id: string;
  is_favourite: 0 | 1;
}

/** A metadata-only write must never invalidate visitor or progression generations. */
export async function setFlowFavourite(db: D1Database, id: string, value: boolean): Promise<FlowFavourite | null> {
  const row = await queryOne<{ id: number | string; is_favourite: 0 | 1 }>(
    db,
    "UPDATE flows SET is_favourite = ? WHERE id = ? AND archived_at IS NULL RETURNING id, is_favourite",
    [value ? 1 : 0, id],
  );
  return row ? { id: String(row.id), is_favourite: row.is_favourite } : null;
}
