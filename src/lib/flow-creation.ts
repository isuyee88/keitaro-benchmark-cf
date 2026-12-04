import { z } from "zod";
import { prepareStmt, queryOne } from "../infra/db";
import { ENTITIES, monitoringTaskSchema } from "./entities";

type Row = Record<string, unknown>;
type Issue = { path: PropertyKey[]; message: string };
type Task = z.infer<typeof monitoringTaskSchema>;
export type FlowCreation = { requestId: string; tasks: Task[] };
export type FlowCreationResponse = { ok: true; row: Row; monitoring_tasks: Row[] };
export type FlowCreationReceipt = { payload_json: string; response_json: string };
// D1 caps each row at 2,000,000 bytes. A receipt holds the normalized configuration
// twice (request + response), so reserve 200KB for the bounded server metadata,
// JSON field names and record overhead, including all 50 tasks and schema rows.
export const MAX_FLOW_CREATION_PAYLOAD_BYTES = 900_000;
const taskFields = [
  "target_type",
  "target_value",
  "condition_type",
  "condition_value",
  "action_type",
  "action_value",
  "interval_minutes",
  "state",
  "alternative_urls",
  "scan_page",
] as const;

/** Reject server-owned/unknown task fields before applying the shared runtime validation. */
export function parseFlowCreation(
  body: Row,
  update: boolean,
): { success: true; creation: FlowCreation | null } | { success: false; issues: Issue[] } {
  const fields = ["create_request_id", "monitoring_tasks"].filter((key) => Object.hasOwn(body, key));
  if (!fields.length) return { success: true, creation: null };
  if (update)
    return {
      success: false,
      issues: fields.map((key) => ({ path: [key], message: "field is only accepted when creating a Flow" })),
    };
  const requestId = z.string().uuid().safeParse(body.create_request_id);
  if (!requestId.success)
    return {
      success: false,
      issues: [{ path: ["create_request_id"], message: "a UUID create_request_id is required for atomic creation" }],
    };
  const rawTasks = Object.hasOwn(body, "monitoring_tasks") ? body.monitoring_tasks : [];
  const list = z.array(z.unknown()).max(50).safeParse(rawTasks);
  if (!list.success)
    return {
      success: false,
      issues: list.error.issues.map((issue) => ({ ...issue, path: ["monitoring_tasks", ...issue.path] })),
    };
  const tasks: Task[] = [];
  const issues: Issue[] = [];
  for (const [index, raw] of list.data.entries()) {
    if (raw && typeof raw === "object" && !Array.isArray(raw)) {
      for (const key of Object.keys(raw)) {
        if (!taskFields.some((field) => field === key))
          issues.push({ path: ["monitoring_tasks", index, key], message: "unknown or server-owned task field" });
      }
    }
    const parsed = monitoringTaskSchema.safeParse(raw);
    if (parsed.success) tasks.push(parsed.data);
    else
      issues.push(
        ...parsed.error.issues.map((issue) => ({ ...issue, path: ["monitoring_tasks", index, ...issue.path] })),
      );
  }
  return issues.length
    ? { success: false, issues }
    : { success: true, creation: { requestId: requestId.data.toLowerCase(), tasks } };
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([key, item]) => [key, canonical(item)]),
    );
  return value;
}

/** Defaults/trimming have already been applied; generated revisions and request ID are excluded. */
export function flowCreationPayload(flow: Row, children: Record<string, Row[]>, creation: FlowCreation): string {
  const { schema_revision: _schemaRevision, runtime_revision: _runtimeRevision, ...config } = flow;
  return JSON.stringify(canonical({ ...config, ...children, monitoring_tasks: creation.tasks }));
}

export function loadFlowCreationReceipt(db: D1Database, requestId: string): Promise<FlowCreationReceipt | null> {
  return queryOne<FlowCreationReceipt>(
    db,
    "SELECT payload_json, response_json FROM flow_creation_receipts WHERE request_id = ?",
    [requestId],
  );
}

const flowFields = ["legacy_id", "created_at", "updated_at", "archived_at", "is_favourite", ...ENTITIES.flows.fields];
const monitoringFields = [
  "id",
  "flow_id",
  ...taskFields,
  "task_revision",
  "lease_token",
  "lease_until",
  "last_run_at",
  "last_result",
  "created_at",
  "updated_at",
];
const jsonFields = (fields: readonly string[], alias: string) =>
  fields.map((field) => [field, `${alias}.${field}`] as const);

/** D1's SQL function contract permits 32 arguments; each chunk uses at most 31.
 * json_set retains explicit nulls, unlike a merge-patch of partial objects. */
function jsonObject(fields: readonly (readonly [string, string])[]): string {
  return Array.from({ length: Math.ceil(fields.length / 15) }, (_, index) =>
    fields.slice(index * 15, (index + 1) * 15),
  ).reduce(
    (json, chunk) => `json_set(${json}, ${chunk.map(([key, value]) => `'$.${key}', ${value}`).join(", ")})`,
    "json('{}')",
  );
}

function childSnapshot(table: string, fields: readonly string[], order: string, textId?: string): string {
  const values = jsonObject(
    fields.map((field) => [field, textId === field ? `CAST(child.${field} AS TEXT)` : `child.${field}`]),
  );
  return `json((SELECT json_group_array(json(item)) FROM (
    SELECT ${values} AS item FROM ${table} child
    WHERE child.flow_id = flows.id ORDER BY ${order})))`;
}

/** SQL builds the response while the transaction still owns the newly created parent and children. */
const responseSnapshot = `json_object('ok', json('true'), 'row', ${jsonObject([
  ["id", "CAST(flows.id AS TEXT)"],
  ...jsonFields(flowFields, "flows"),
  ["schema_rows", childSnapshot("flow_schema_rows", ["landing_id", "offer_id", "weight", "position"], "position, id")],
  [
    "landing_pool",
    childSnapshot("flow_landing_pool", ["landing_id", "weight", "position"], "position, id", "landing_id"),
  ],
  ["offer_pool", childSnapshot("flow_offer_pool", ["offer_id", "weight", "position"], "position, id", "offer_id")],
])},
  'monitoring_tasks', ${childSnapshot("monitoring_tasks", monitoringFields, "id")})`;

/** Appended to the parent's batch: a duplicate receipt key aborts and rolls back the entire losing create. */
export function flowCreationStatements(
  db: D1Database,
  creation: FlowCreation,
  payload: string,
  revision: string,
): D1PreparedStatement[] {
  const parent = "id = (SELECT MAX(id) FROM flows) AND schema_revision = ?";
  const tasks = creation.tasks.map((task) =>
    prepareStmt(
      db,
      `INSERT INTO monitoring_tasks (flow_id, ${taskFields.join(", ")})
      SELECT id, ${taskFields.map(() => "?").join(", ")} FROM flows WHERE ${parent}`,
      [...taskFields.map((field) => task[field]), revision],
    ),
  );
  return [
    ...tasks,
    prepareStmt(
      db,
      `INSERT INTO flow_creation_receipts (request_id, payload_json, flow_id, response_json)
      SELECT ?, ?, id, ${responseSnapshot} FROM flows WHERE ${parent}`,
      [creation.requestId, payload, revision],
    ),
    prepareStmt(db, "SELECT response_json FROM flow_creation_receipts WHERE request_id = ?", [creation.requestId]),
  ];
}
