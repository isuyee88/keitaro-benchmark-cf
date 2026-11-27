import { createEntity, getEntity } from "./entities";
import { flowSchemaFormMode } from "./flow-schema-form";
import { exportFlowSchema } from "./flow-schema-transfer";

/** Both clone entrypoints need a complete detail; list rows omit rotation children. */
export async function cloneFlow(id: string, targetCampaignId?: string) {
  const detail = await getEntity("flows", id);
  if (!Array.isArray(detail.schema_rows)) throw new Error("Flow schema unavailable");
  if (flowSchemaFormMode(detail, detail.schema_rows) === null) {
    throw new Error("Open the source Flow and repair its conflicting Schema targets before cloning.");
  }
  const { schema_rows, ...copy } = exportFlowSchema(detail).flow;
  const suffix = " (copy)";
  let base = "";
  for (const character of String(detail.name ?? "Flow")) {
    if (base.length + character.length > 200 - suffix.length) break;
    base += character;
  }
  // Regular copies cannot replace the source Default or take Forced precedence.
  return createEntity("flows", {
    ...copy,
    ...(targetCampaignId === undefined ? {} : { campaign_id: targetCampaignId }),
    name: `${base}${suffix}`,
    is_default: 0,
    state: "inactive",
    rows: schema_rows,
  });
}
