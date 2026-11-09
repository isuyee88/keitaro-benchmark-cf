import { createEntity, getEntity } from "./entities";
import { flowSchemaFormMode } from "./flow-schema-form";

/** Both clone entrypoints need a complete detail; list rows omit rotation children. */
export async function cloneFlow(id: string) {
  const detail = await getEntity("flows", id);
  if (!Array.isArray(detail.schema_rows)) throw new Error("Flow schema unavailable");
  if (flowSchemaFormMode(detail, detail.schema_rows) === null) {
    throw new Error("Open the source Flow and repair its conflicting Schema targets before cloning.");
  }
  const copy = Object.fromEntries(
    Object.entries(detail).filter(
      ([key]) => !["id", "archived_at", "created_at", "updated_at", "rows", "schema_rows"].includes(key),
    ),
  );
  const suffix = " (copy)";
  let base = "";
  for (const character of String(detail.name ?? "Flow")) {
    if (base.length + character.length > 200 - suffix.length) break;
    base += character;
  }
  // Regular copies cannot replace the source Default or take Forced precedence.
  return createEntity("flows", {
    ...copy,
    name: `${base}${suffix}`,
    is_default: 0,
    rows: detail.schema_rows.map(({ landing_id, offer_id, weight, position }) => ({
      landing_id,
      offer_id,
      weight,
      position,
    })),
  });
}
