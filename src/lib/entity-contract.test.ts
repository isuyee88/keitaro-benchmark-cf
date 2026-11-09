import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { ENTITIES, ENTITY_NAMES } from "./entities";
import { createTestD1 } from "./testing/sqlite-d1";

let db: Awaited<ReturnType<typeof createTestD1>>;

beforeAll(async () => {
  db = await createTestD1();
});
afterAll(() => db?.close());

describe("entity validation, SQL writes and migrated database contract", () => {
  it.each(ENTITY_NAMES)("%s persists every accepted entity field to a migrated column", (name) => {
    const def = ENTITIES[name];
    const accepted = Object.keys(def.schema.shape).sort();
    expect([...def.fields].sort()).toEqual(accepted);
    const columns = new Set(
      (db.raw.prepare(`PRAGMA table_info(${def.table})`).all() as Array<{ name: string }>).map((row) => row.name),
    );
    for (const field of accepted) expect(columns.has(field), `${name}.${field} must exist in D1`).toBe(true);
  });
});
