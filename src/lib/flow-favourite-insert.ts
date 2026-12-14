import {
  ENTITIES,
  flowSchema,
  flowRowsSchema,
  flowLandingPoolSchema,
  flowOfferPoolSchema,
  monitoringTaskSchema,
} from "./entities";
import { inspectFlowSchema, validFlowDirectUrl } from "../../shared/flow-schema";
import { executeBatch, prepareStmt, queryAll } from "../infra/db";
import { validateCampaignTransferTarget } from "./campaign-transfer";
import { syncCampaignFlows } from "./flow-config";
import { flowLiveForAnyCampaignSql, flowOwnerCampaignIdSql } from "./flow-visibility";

type Row = Record<string, unknown>;
/** flowSchema 解析后的具体载荷类型（字段具名，供校验助手直接使用）。 */
type ParsedFlow = ReturnType<typeof flowSchema.parse>;
type Failure = { ok: false; status: 400 | 404 | 409; error: string };
type InsertResult = Failure | { ok: true; row: Row; monitoring_tasks_copied: number };
const fail = (status: Failure["status"], error: string): Failure => ({ ok: false, status, error });
const collections = [
  {
    table: "flow_schema_rows",
    columns: ["landing_id", "offer_id", "weight", "position"],
    schema: flowRowsSchema,
    key: "schema_rows",
  },
  {
    table: "flow_landing_pool",
    columns: ["landing_id", "weight", "position"],
    schema: flowLandingPoolSchema,
    key: "landing_pool",
  },
  {
    table: "flow_offer_pool",
    columns: ["offer_id", "weight", "position"],
    schema: flowOfferPoolSchema,
    key: "offer_pool",
  },
] as const;
const taskColumns = [
  "target_type",
  "target_value",
  "condition_type",
  "condition_value",
  "action_type",
  "action_value",
  "alternative_urls",
  "scan_page",
  "interval_minutes",
  "state",
] as const;
// Application budgets keep all task configs within one atomic D1 operation. Oversize templates fail explicitly.
const MAX_TASKS = 1000;
const MAX_JSON_BYTES = 1_000_000;
const taskBytes = `COALESCE(SUM(length(CAST(json_array(${taskColumns.join(",")}) AS BLOB))),0)`;
const project = (row: Row, columns: readonly string[]) => Object.fromEntries(columns.map((key) => [key, row[key]]));
const manifest = (rows: Row[], columns: readonly string[]) =>
  JSON.stringify(rows.map((row) => columns.map((key) => row[key])));
const liveFavourite = `f.is_favourite = 1 AND f.archived_at IS NULL AND ${flowLiveForAnyCampaignSql("f")}`;

/** Catalog scope is the existing administrator guard, shared across Campaigns and administrators. */
export async function favouriteFlowCatalog(db: D1Database, q: string, page: number, pageSize: number) {
  const owner = flowOwnerCampaignIdSql("f");
  // The Campaign name is the provenance of the clone source, but a shared Flow's provenance is the
  // association, not the mirror: a Flow still running in an active Campaign must stay clonable even
  // when the mirror happens to name an archived one.
  const where = `${liveFavourite} AND (instr(lower(f.name),lower(?)) > 0 OR instr(lower(c.name),lower(?)) > 0)`;
  const from = `FROM flows f LEFT JOIN campaigns c ON CAST(c.id AS TEXT) = ${owner} WHERE ${where}`;
  const results = await executeBatch<Row>(db, [
    prepareStmt(
      db,
      `SELECT f.id,f.name,${owner} AS campaign_id,c.name AS campaign_name,f.schema_type,f.landing_offer_mode,
      CASE WHEN NULLIF(trim(f.direct_url),'') IS NOT NULL THEN 'direct'
        WHEN NULLIF(trim(f.action_type),'') IS NOT NULL THEN 'action' ELSE f.landing_offer_mode END AS schema_mode
      ${from} ORDER BY f.name COLLATE NOCASE,f.id LIMIT ? OFFSET ?`,
      [q, q, pageSize, (page - 1) * pageSize],
    ),
    prepareStmt(db, `SELECT COUNT(*) AS total ${from}`, [q, q]),
  ]);
  return {
    ok: true,
    rows: results[0].results.map((row) => ({ ...row, id: String(row.id), campaign_id: String(row.campaign_id) })),
    total: Number(results[1].results[0].total),
    page,
    page_size: pageSize,
  };
}

function copyName(name: string) {
  let prefix = "";
  for (const character of name) {
    if (prefix.length + character.length > 193) break;
    prefix += character;
  }
  return `${prefix} (copy)`;
}

/** Exact, ordered child/configuration sets protect edits which do not change a Flow revision. */
function collectionGuard(table: string, columns: readonly string[]) {
  return `(SELECT json_group_array(json_array(${columns.join(",")})) FROM
    (SELECT ${columns.join(",")} FROM ${table} WHERE flow_id = source.id ORDER BY id)) = ?`;
}
function referenceGuard(table: "offers" | "landings") {
  const state = table === "offers" ? "status" : "state";
  return `NOT EXISTS (SELECT 1 FROM json_each(?) AS reference WHERE NOT EXISTS
    (SELECT 1 FROM ${table} WHERE id = reference.value AND archived_at IS NULL AND ${state} <> 'archived'))`;
}
async function validReferences(db: D1Database, table: "offers" | "landings", ids: readonly string[]) {
  const state = table === "offers" ? "status" : "state";
  const rows = await queryAll(
    db,
    `SELECT id FROM ${table} WHERE id IN (SELECT value FROM json_each(?))
    AND archived_at IS NULL AND ${state} <> 'archived'`,
    [JSON.stringify(ids)],
  );
  return rows.length === ids.length;
}

type ReadBatch = Array<{ results: Row[] }>;

/** 配置与任务版本必须在同一个读事务里取到（防父子代次错配）。 */
async function readFavouriteBatch(db: D1Database, sourceId: string, targetCampaignId: string): Promise<ReadBatch> {
  return (await executeBatch<Row>(db, [
    prepareStmt(
      db,
      `SELECT f.*,
      (SELECT COUNT(*) FROM monitoring_tasks WHERE flow_id=f.id) AS insert_task_count,
      (SELECT ${taskBytes} FROM monitoring_tasks WHERE flow_id=f.id) AS insert_task_bytes
      FROM flows f WHERE f.id = ? AND ${liveFavourite}`,
      [sourceId],
    ),
    prepareStmt(db, "SELECT id FROM campaigns WHERE id = ? AND archived_at IS NULL", [targetCampaignId]),
    ...collections.map(({ table }) =>
      prepareStmt(db, `SELECT * FROM ${table} WHERE flow_id = ? ORDER BY id`, [sourceId]),
    ),
    prepareStmt(
      db,
      `SELECT task.* FROM monitoring_tasks task CROSS JOIN
      (SELECT COUNT(*) AS n,${taskBytes} AS bytes FROM monitoring_tasks WHERE flow_id=?) AS budget
      WHERE task.flow_id=? AND budget.n<=${MAX_TASKS} AND budget.bytes<=${MAX_JSON_BYTES} ORDER BY task.id`,
      [sourceId, sourceId],
    ),
  ])) as ReadBatch;
}

/** 子表行投影 + SQLite 池引用(INTEGER) → 契约字符串标识（API 用 string）。 */
function normalizedChildRows(read: ReadBatch, index: number): Row[] {
  const { columns } = collections[index];
  return read[index + 2].results
    .map((row) => project(row, columns))
    .map((row) =>
      Object.fromEntries(
        Object.entries(row).map(([key, value]) => [
          key,
          (key === "landing_id" || key === "offer_id") && value !== null ? String(value) : value,
        ]),
      ),
    );
}

type FavouritePayload =
  | { ok: true; source: Row; next: Row; children: Row[][]; tasks: Row[]; offerIds: string[]; landingIds: string[] }
  | { ok: false; status: Failure["status"]; error: string };

/** 任务预算超限错误文案；通过 → null。 */
function favouriteBudgetError(source: Row): string | null {
  if (Number(source.insert_task_count) > MAX_TASKS || Number(source.insert_task_bytes) > MAX_JSON_BYTES)
    return "Favourite Flow exceeds the atomic insertion budget of 1000 Monitoring tasks or 1 MB of task configuration";
  return null;
}

/** 三张子表现有行（含字符串化引用）经各自 schema 校验；任一张非法 → null。 */
function validatedChildren(read: ReadBatch): Row[][] | null {
  const children: Row[][] = [];
  for (let index = 0; index < collections.length; index++) {
    const child = collections[index].schema.safeParse(normalizedChildRows(read, index));
    if (!child.success) return null;
    children.push(child.data);
  }
  return children;
}

/** 直接出站 URL 合法或非 direct（复制源可放行）。 */
function directUrlCopiable(next: ParsedFlow, requestUrl: string): boolean {
  return !next.direct_url || validFlowDirectUrl(next.direct_url, requestUrl);
}

/** 子表/父字段/独立模式的 schema 冲突检测。 */
function favouriteSchemaConflicts(next: ParsedFlow, children: Row[][]): boolean {
  return (
    inspectFlowSchema({
      directUrl: next.direct_url,
      actionType: next.action_type,
      landingId: next.landing_id,
      offerId: next.offer_id,
      landingOfferMode: next.landing_offer_mode,
      rows: children[0],
      landingPool: children[1],
      offerPool: children[2],
    }).conflicts ||
    (next.landing_offer_mode === "independent" && Boolean(next.action_payload))
  );
}

/** send_to_campaign 转移目标校验（非该动作恒通过）。 */
async function favouriteTransferOk(db: D1Database, next: ParsedFlow, targetCampaignId: string): Promise<boolean> {
  return (
    next.action_type !== "send_to_campaign" ||
    (await validateCampaignTransferTarget(db, next.action_payload ?? "", targetCampaignId)).ok
  );
}

/** 源/目标/子表/任务全部校验 + 解析，产出最终载荷（或明确的失败桥码）。 */
async function favouritePayload(
  db: D1Database,
  read: ReadBatch,
  sourceId: string,
  targetCampaignId: string,
  requestUrl: string,
): Promise<FavouritePayload> {
  const source = read[0].results[0];
  if (!source || !read[1].results[0]) return { ok: false, status: 404, error: "Favourite Flow or Campaign not found" };
  const budgetError = favouriteBudgetError(source);
  if (budgetError) return { ok: false, status: 400, error: budgetError };
  const original = flowSchema.safeParse(source);
  if (!original.success)
    return { ok: false, status: 400, error: "Favourite Flow configuration is invalid; repair the source Flow" };
  const parsed = flowSchema.safeParse({
    ...original.data,
    name: copyName(original.data.name),
    campaign_id: targetCampaignId,
    state: "inactive",
    is_default: 0,
  });
  if (!parsed.success) return { ok: false, status: 400, error: "Favourite Flow is not valid in the target Campaign" };
  const next = parsed.data;
  const children = validatedChildren(read);
  if (children === null)
    return { ok: false, status: 400, error: "Favourite Flow schema is invalid; repair the source Flow" };
  if (!directUrlCopiable(next, requestUrl))
    return { ok: false, status: 400, error: "Favourite Flow Direct URL must be external HTTPS without credentials" };
  if (favouriteSchemaConflicts(next, children))
    return { ok: false, status: 400, error: "Favourite Flow contains conflicting schema settings" };
  if (!(await favouriteTransferOk(db, next, targetCampaignId)))
    return { ok: false, status: 400, error: "Send to Campaign requires a different, active, unarchived Campaign" };

  const tasks: Row[] = [];
  const sourceTasks = read[5].results;
  for (const task of sourceTasks) {
    const parsedTask = monitoringTaskSchema.safeParse(task);
    if (!parsedTask.success)
      return { ok: false, status: 400, error: "Favourite Flow Monitoring task is invalid; repair the source task" };
    tasks.push({ ...project(parsedTask.data, taskColumns), state: "paused" });
  }
  const offerIds = favouriteReferenceIds(next, children, tasks, "offer_id");
  const landingIds = favouriteReferenceIds(next, children, tasks, "landing_id");
  if (!(await validReferences(db, "offers", offerIds)) || !(await validReferences(db, "landings", landingIds)))
    return { ok: false, status: 400, error: "Favourite Flow targets must exist and not be archived" };
  return { ok: true, source, next, children, tasks, offerIds, landingIds };
}

/** 收集父子行 + 监控任务的 offer/landing 引用（含 send 类任务的 offer 目标）。 */
function favouriteReferenceIds(next: Row, children: Row[][], tasks: Row[], key: "offer_id" | "landing_id"): string[] {
  const fromTasks =
    key === "offer_id" ? tasks.filter((task) => task.target_type === "offer").map((task) => task.target_value) : [];
  return [
    ...new Set(
      [next[key], ...children.flatMap((rows) => rows.map((row) => row[key])), ...fromTasks].filter(
        (id): id is string => typeof id === "string" && id.length > 0,
      ),
    ),
  ];
}

/** 守卫 + 参数 + 父行/子表/任务批量 INSERT + 读回新行；仍是单次原子 executeBatch。 */
function buildFavouriteStatements(
  db: D1Database,
  ctx: {
    read: ReadBatch;
    sourceId: string;
    targetCampaignId: string;
    next: Row;
    row: Row;
    source: Row;
    children: Row[][];
    tasks: Row[];
    offerIds: string[];
    landingIds: string[];
    taskManifest: string;
    taskPayload: string;
    revision: string;
    runtimeRevision: string;
  },
): D1PreparedStatement[] {
  const { read, sourceId, targetCampaignId, next, row, source, children, offerIds, landingIds } = ctx;
  const fields = ENTITIES.flows.fields;
  const guards = [
    "source.id = ?",
    "source.is_favourite = 1",
    "source.archived_at IS NULL",
    "EXISTS (SELECT 1 FROM campaigns WHERE id = ? AND archived_at IS NULL)",
    // The clone must be able to name a provenance Campaign. For a shared Flow the provenance is the
    // association (see `flowOwnerCampaignIdSql`), not `source.campaign_id`, which is a derived mirror
    // that may name a Campaign this Flow has already been detached from or that is now archived.
    `EXISTS (SELECT 1 FROM campaigns WHERE CAST(id AS TEXT) = ${flowOwnerCampaignIdSql("source")} AND archived_at IS NULL)`,
    ...fields.map((field) => `source.${field} IS ?`),
    ...collections.map(({ table, columns }) => collectionGuard(table, ["id", ...columns])),
    collectionGuard("monitoring_tasks", ["id", "task_revision", ...taskColumns]),
    referenceGuard("offers"),
    referenceGuard("landings"),
    ...(next.action_type === "send_to_campaign"
      ? ["EXISTS (SELECT 1 FROM campaigns WHERE id = ? AND id <> ? AND state = 'active' AND archived_at IS NULL)"]
      : []),
  ];
  const parameters = [
    ...fields.map((field) => row[field] ?? null),
    sourceId,
    targetCampaignId,
    ...fields.map((field) => source[field] ?? null),
    ...collections.map(({ columns }, index) => manifest(read[index + 2].results, ["id", ...columns])),
    ctx.taskManifest,
    JSON.stringify(offerIds),
    JSON.stringify(landingIds),
    ...(next.action_type === "send_to_campaign" ? [String(next.action_payload).trim(), targetCampaignId] : []),
  ];
  const statements = [
    prepareStmt(
      db,
      `INSERT INTO flows (${fields.join(",")})
    SELECT ${fields.map(() => "?").join(",")} FROM flows AS source WHERE ${guards.join(" AND ")}`,
      parameters,
    ),
  ];
  const parent = "created.schema_revision = ? AND created.runtime_revision = ? AND created.campaign_id = ?";
  const parentParameters = [ctx.revision, ctx.runtimeRevision, targetCampaignId];
  const appendChildren = (table: string, columns: readonly string[], payload: string, order: string) =>
    statements.push(
      prepareStmt(
        db,
        `INSERT INTO ${table} (flow_id,${columns.join(",")})
      SELECT created.id,${columns.map((column) => `json_extract(child.value,'$.${column}')`).join(",")}
      FROM flows AS created JOIN json_each(?) AS child ON 1=1 WHERE ${parent} ORDER BY ${order}`,
        [payload, ...parentParameters],
      ),
    );
  for (let index = 0; index < collections.length; index++) {
    const { table, columns } = collections[index];
    // Preserve the runtime's position/id order when equal positions are present.
    appendChildren(
      table,
      columns,
      JSON.stringify(children[index]),
      "CAST(json_extract(child.value,'$.position') AS INTEGER),CAST(child.key AS INTEGER)",
    );
  }
  appendChildren("monitoring_tasks", taskColumns, ctx.taskPayload, "CAST(child.key AS INTEGER)");
  statements.push(prepareStmt(db, `SELECT created.* FROM flows AS created WHERE ${parent}`, parentParameters));
  return statements;
}

/** One write batch creates a complete draft or leaves no parent, child, task or publication residue. */
export async function insertFavouriteFlow(
  db: D1Database,
  kv: KVNamespace | undefined,
  sourceId: string,
  targetCampaignId: string,
  requestUrl: string,
): Promise<InsertResult> {
  const read = await readFavouriteBatch(db, sourceId, targetCampaignId);
  const payload = await favouritePayload(db, read, sourceId, targetCampaignId, requestUrl);
  if (!payload.ok) return fail(payload.status, payload.error);
  const { source, next, children, tasks, offerIds, landingIds } = payload;

  const revision = crypto.randomUUID();
  const runtimeRevision = crypto.randomUUID();
  const row: Row = { ...next, schema_revision: revision, runtime_revision: runtimeRevision };
  const taskManifest = manifest(read[5].results, ["id", "task_revision", ...taskColumns]);
  const taskPayload = JSON.stringify(tasks);
  if ([taskManifest, taskPayload].some((value) => new TextEncoder().encode(value).length > MAX_JSON_BYTES))
    return fail(400, "Favourite Flow Monitoring task configuration exceeds the 1 MB atomic insertion budget");

  const statements = buildFavouriteStatements(db, {
    read,
    sourceId,
    targetCampaignId,
    next,
    row,
    source,
    children,
    tasks,
    offerIds,
    landingIds,
    taskManifest,
    taskPayload,
    revision,
    runtimeRevision,
  });
  // A thrown transport error may have committed remotely. The route labels it unknown, never retries.
  const result = await executeBatch<Row>(db, statements);
  const inserted = result.at(-1)!.results[0];
  if (!inserted) return fail(409, "Favourite Flow, tasks or targets changed; reload before inserting");
  try {
    await syncCampaignFlows(kv, db, targetCampaignId);
  } catch {
    // Database triggers have already queued durable publication repair.
  }
  return {
    ok: true,
    row: {
      ...inserted,
      id: String(inserted.id),
      ...Object.fromEntries(
        collections.map(({ key }, index) => [
          key,
          [...children[index]].sort((a, b) => Number(a.position) - Number(b.position)),
        ]),
      ),
    },
    monitoring_tasks_copied: tasks.length,
  };
}
