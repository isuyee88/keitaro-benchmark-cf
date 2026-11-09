import { flowPoolPayload, parseFlowPool } from "./flow-pools";

const FIELDS = [
  "name",
  "campaign_id",
  "offer_id",
  "landing_id",
  "is_default",
  "state",
  "weight",
  "position",
  "collect_clicks",
  "schema_type",
  "offer_selection",
  "direct_url",
  "action_type",
  "action_payload",
  "monitoring",
  "filters",
  "notes",
];
const plain = (value: unknown): value is Record<string, unknown> =>
  Boolean(value && typeof value === "object" && !Array.isArray(value));
const rowsForCopy = (rows: unknown) => {
  if (!Array.isArray(rows)) throw new Error("Complete paired schema rows are required.");
  return rows.map((row) => {
    if (!plain(row)) throw new Error("Invalid paired schema row.");
    return Object.fromEntries(
      ["landing_id", "offer_id", "weight", "position"]
        .filter((field) => Object.hasOwn(row, field))
        .map((field) => [field, row[field]]),
    );
  });
};

/** Transfer only writable fields; child/source IDs and revisions never become new object identity. */
export function exportFlowSchema(flow: Record<string, unknown>) {
  const independent = flow.landing_offer_mode === "independent";
  return {
    version: 2,
    entity: "flows",
    flow: {
      ...Object.fromEntries(FIELDS.filter((field) => Object.hasOwn(flow, field)).map((field) => [field, flow[field]])),
      landing_offer_mode: independent ? "independent" : "paired",
      schema_rows: rowsForCopy(flow.schema_rows ?? []),
      landing_pool: flowPoolPayload(
        parseFlowPool(flow.landing_pool ?? (independent ? undefined : []), "landing_id"),
        "landing_id",
      ),
      offer_pool: flowPoolPayload(
        parseFlowPool(flow.offer_pool ?? (independent ? undefined : []), "offer_id"),
        "offer_id",
      ),
    },
  };
}

export function importFlowSchema(input: unknown) {
  if (!plain(input)) throw new Error("Invalid Flow JSON.");
  const wrapped = input.entity === "flows";
  const version = wrapped ? (input.version ?? 1) : 1;
  if (version !== 1 && version !== 2) throw new Error("Unsupported Flow JSON version.");
  const flow = wrapped ? input.flow : input;
  if (!plain(flow)) throw new Error("Invalid Flow JSON.");
  if (
    version === 2 &&
    (!Array.isArray(flow.schema_rows) ||
      !Array.isArray(flow.landing_pool) ||
      !Array.isArray(flow.offer_pool) ||
      !["paired", "independent"].includes(String(flow.landing_offer_mode)))
  )
    throw new Error("Version 2 requires a mode, complete rows and both pools.");
  const independent = version === 2 && flow.landing_offer_mode === "independent";
  if (
    version === 2 &&
    !independent &&
    ((flow.landing_pool as unknown[]).length > 0 || (flow.offer_pool as unknown[]).length > 0)
  )
    throw new Error("Paired Flow JSON must not contain independent pools.");
  const form = Object.fromEntries(
    FIELDS.filter(
      (field) =>
        Object.hasOwn(flow, field) && (flow[field] === null || ["string", "number"].includes(typeof flow[field])),
    ).map((field) => [field, flow[field] ?? ""]),
  ) as Record<string, string | number>;
  return {
    form: {
      ...form,
      landing_offer_mode: independent ? "independent" : "paired",
      ...(independent ? { state: "inactive" } : {}),
    },
    rows: Object.hasOwn(flow, "schema_rows") ? rowsForCopy(flow.schema_rows) : undefined,
    landingPool: independent ? parseFlowPool(flow.landing_pool, "landing_id") : [],
    offerPool: independent ? parseFlowPool(flow.offer_pool, "offer_id") : [],
  };
}
