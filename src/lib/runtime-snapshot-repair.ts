import type { Env } from "../types";
import { deleteKvKey, readKvText, writeKvText } from "../infra/cache";
import { prepareStmt, queryAll, queryOne } from "../infra/db";
import { buildOfferConfig, readOfferPublicationRow, type OfferConfig } from "./offer-config";
import { buildCampaignConfig, buildCampaignTombstone } from "./campaign-config";
import { buildSourceConfig } from "./source-config";
import { buildLandingHtml } from "./landing-config";
import { syncCampaignFlows } from "./flow-config";
import { buildRuntimeSettings, runtimeSettingsKey } from "./runtime-settings";

const KINDS = [
  "offers",
  "campaigns",
  "sources",
  "landings",
  "flows",
  "settings",
  "campaign_tombstones",
  "published_offers",
  "published_sources",
  "published_landings",
  "pending",
] as const;
const PENDING_PREFIX = "runtime:repair:pending:";
type Kind = (typeof KINDS)[number];
type EntityKind = "offers" | "campaigns" | "sources" | "landings";
type Row = Record<string, unknown>;
interface RepairResult {
  kind: Kind;
  inspected: number;
  repaired: number;
  failed: number;
  cursor: string;
  errors: { id: string; code: "snapshot_repair_failed" }[];
}
interface RepairState {
  kind: Kind;
  cursor: string;
  cursors?: Partial<Record<Kind, string>>;
  lastResult?: RepairResult;
}

export function runtimeSnapshotRepairStatusKey(env: Env): string {
  return `runtime:repair:v1:${env.ENVIRONMENT || "production"}`;
}

async function readState(env: Env): Promise<RepairState> {
  const raw = await readKvText(env.DOMAIN_CONFIG_CACHE, runtimeSnapshotRepairStatusKey(env));
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      if (KINDS.includes(parsed.kind) && typeof parsed.cursor === "string") return parsed;
    } catch {
      /* A damaged cursor restarts a bounded sweep, never an unbounded scan. */
    }
  }
  return { kind: KINDS[0], cursor: "" };
}

function entityKey(kind: EntityKind, id: string): string {
  return `${{ offers: "offer", campaigns: "campaign", sources: "source", landings: "landing" }[kind]}:${id}`;
}

async function readEntity(env: Env, kind: EntityKind, id: string): Promise<Row | null> {
  if (kind === "offers") return readOfferPublicationRow(env.DB, id);
  // Table names are exclusively the fixed internal enum; identifiers remain bound parameters.
  return queryOne<Row>(env.DB, `SELECT * FROM ${kind} WHERE id = ?`, [id]);
}

/** #623：Offer 正向目录页（严格 success 守护）——失败必须抛（页面失败、游标不推进），
 *  绝不把 success:false/畸形目录伪装成「空成功」推进游标。 */
async function readOfferCatalogPage(env: Env, cursor: string, limit: number): Promise<Array<{ id: string }>> {
  const res = await prepareStmt(env.DB, "SELECT id FROM offers WHERE id > ? ORDER BY id LIMIT ?", [
    Number(cursor || 0),
    limit,
  ]).all<{ id: string }>();
  if (!res || res.success !== true || !Array.isArray(res.results)) throw new Error("Runtime offer catalog read failed");
  return res.results;
}

/** #623：Offer 正向巡检页按「一页批读」做初始投影——目录查询外只发 1 条 IN 联表读，
 *  替代逐行 readOfferPublicationRow（10 条完全健康页初始 D1 由 11 → 2，空页仍 1；KV 业务写删仍 0）。
 *  行形状与 readOfferPublicationRow 一致（o.* + network_offer_parameters + id 归一为 string）。
 *  批读失败由调用方降级逐行 repairEntity（正确性不变，仅预算不达标）。 */
async function readOfferRows(env: Env, ids: string[]): Promise<Map<string, Row>> {
  const out = new Map<string, Row>();
  if (ids.length === 0) return out;
  const placeholders = ids.map(() => "?").join(",");
  const res = await prepareStmt(
    env.DB,
    `SELECT o.*, n.offer_parameters AS network_offer_parameters
     FROM offers o LEFT JOIN networks n ON n.id = o.network_id AND n.status = 'active' AND n.archived_at IS NULL
     WHERE o.id IN (${placeholders})`,
    ids,
  ).all<Record<string, unknown>>();
  if (!res || res.success !== true || !Array.isArray(res.results)) throw new Error("Runtime offer batch read failed");
  for (const row of res.results) {
    if (!row || typeof row !== "object" || Array.isArray(row)) throw new Error("Runtime offer batch row malformed");
    const rawId = (row as Row).id;
    if (typeof rawId !== "string" && typeof rawId !== "number") throw new Error("Runtime offer batch row malformed");
    const rid = String(rawId);
    if (rid) out.set(rid, { ...row, id: rid });
  }
  return out;
}

function projectEntity(kind: EntityKind, id: string, row: Row | null, existing: string | null): string | null {
  const archived = !row || !!row.archived_at || row.state === "archived" || row.status === "archived";
  if (archived) {
    if (kind === "campaigns") return JSON.stringify(buildCampaignTombstone(id));
    if (kind === "sources") return JSON.stringify(buildSourceConfig({ id, status: "archived" }));
    return null;
  }
  const value = { ...row, id };
  if (kind === "landings") return buildLandingHtml(value);
  if (kind === "campaigns") return JSON.stringify(buildCampaignConfig(value));
  if (kind === "sources") return JSON.stringify(buildSourceConfig(value));
  let previous: Partial<OfferConfig> | null = null;
  try {
    const parsed = existing === null ? null : JSON.parse(existing);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) previous = parsed;
  } catch {
    /* A malformed runtime projection is repaired from D1. */
  }
  return JSON.stringify(buildOfferConfig(value, previous));
}

function canonicalJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalJson);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, item]) => [key, canonicalJson(item)]),
    );
  return value;
}

function matchesSnapshot(current: string | null, expected: string | null, html = false): boolean {
  if (current === expected) return true;
  if (html || current === null || expected === null) return false;
  try {
    return JSON.stringify(canonicalJson(JSON.parse(current))) === JSON.stringify(canonicalJson(JSON.parse(expected)));
  } catch {
    return false;
  }
}

/** KV has no CAS. Re-read after publication and compensate observed management changes.
 * This is eventual repair, not a replacement for the Flow publication lease or atomic CRUD.
 * Failed compensation stays visible and is explicitly retried even if our old write now exists. */
async function readKvStrict(env: Env, key: string): Promise<string | null> {
  let thrown = false;
  const val = await readKvText(
    {
      get: async (k: string) => {
        try {
          return await env.DOMAIN_CONFIG_CACHE.get(k);
        } catch (err) {
          thrown = true;
          throw err;
        }
      },
      put: env.DOMAIN_CONFIG_CACHE.put.bind(env.DOMAIN_CONFIG_CACHE),
      delete: env.DOMAIN_CONFIG_CACHE.delete.bind(env.DOMAIN_CONFIG_CACHE),
    },
    key,
  );
  if (thrown) throw new Error(`KV read failed: ${key}`);
  return val;
}

async function writeKvStrict(env: Env, key: string, value: string): Promise<void> {
  let thrown = false;
  const ok = await writeKvText(
    {
      get: env.DOMAIN_CONFIG_CACHE.get.bind(env.DOMAIN_CONFIG_CACHE),
      put: async (k: string, v: string, opts?: { expirationTtl?: number }) => {
        try {
          await env.DOMAIN_CONFIG_CACHE.put(k, v, opts);
        } catch (err) {
          thrown = true;
          throw err;
        }
      },
      delete: env.DOMAIN_CONFIG_CACHE.delete.bind(env.DOMAIN_CONFIG_CACHE),
    },
    key,
    value,
  );
  if (!ok || thrown) throw new Error(`KV write failed: ${key}`);
}

async function deleteKvStrict(env: Env, key: string): Promise<void> {
  const ok = await deleteKvKey(env.DOMAIN_CONFIG_CACHE, key);
  if (!ok) throw new Error(`KV delete failed: ${key}`);
}

async function repairEntity(env: Env, kind: EntityKind, id: string): Promise<boolean> {
  const key = entityKey(kind, id);
  const pendingKey = `${PENDING_PREFIX}${key}`;
  let pending = (await readKvStrict(env, pendingKey)) !== null;
  let row = await readEntity(env, kind, id);
  let repaired = false;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const current = await readKvStrict(env, key);
    const expected = projectEntity(kind, id, row, current);
    if (matchesSnapshot(current, expected, kind === "landings")) {
      if (pending) await deleteKvStrict(env, pendingKey);
      return repaired;
    }
    // Intent protects interrupted repair; the D1 sweep independently recovers failed CRUD writes.
    if (!pending) {
      await writeKvStrict(env, pendingKey, "1");
      pending = true;
    }
    if (expected === null) await deleteKvStrict(env, key);
    else await writeKvStrict(env, key, expected);
    repaired = true;
    const latest = await readEntity(env, kind, id);
    if (JSON.stringify(latest) === JSON.stringify(row)) {
      await deleteKvStrict(env, pendingKey);
      return true;
    }
    row = latest;
  }
  throw new Error("Runtime snapshot changed throughout repair");
}

async function repairSettings(env: Env): Promise<boolean> {
  const key = runtimeSettingsKey(env);
  const pendingKey = `${PENDING_PREFIX}${key}`;
  let pending = (await readKvStrict(env, pendingKey)) !== null;
  const load = async () =>
    buildRuntimeSettings(
      await queryAll<{ key: string; value: string }>(env.DB, "SELECT key, value FROM app_settings ORDER BY key"),
    );
  let settings = await load();
  let repaired = false;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const expected = JSON.stringify(settings);
    if (matchesSnapshot(await readKvStrict(env, key), expected)) {
      if (pending) await deleteKvStrict(env, pendingKey);
      return repaired;
    }
    if (!pending) {
      await writeKvStrict(env, pendingKey, "1");
      pending = true;
    }
    // Deliberately bypass the interactive writer's swallowed-error policy: repair must report failure.
    await writeKvStrict(env, key, expected);
    repaired = true;
    const latest = await load();
    if (JSON.stringify(settings) === JSON.stringify(latest)) {
      await deleteKvStrict(env, pendingKey);
      return true;
    }
    settings = latest;
  }
  throw new Error("Runtime settings changed throughout repair");
}

/** One bounded page per invocation. Call from the existing Cron, never from click handling. */
export async function repairRuntimeSnapshots(
  env: Env,
  options: {
    kind?: Kind;
    cursor?: string;
    limit?: number;
  } = {},
): Promise<RepairResult> {
  const state = await readState(env);
  const kind = options.kind ?? state.kind;
  if (!KINDS.includes(kind)) throw new Error("Invalid runtime repair kind");
  const publishedKind =
    kind === "published_offers"
      ? "offers"
      : kind === "published_sources"
        ? "sources"
        : kind === "published_landings"
          ? "landings"
          : null;
  const cursor = options.cursor ?? state.cursors?.[kind] ?? (state.kind === kind ? state.cursor : "");
  if (
    typeof cursor !== "string" ||
    cursor.length > 2048 ||
    (kind !== "pending" && !publishedKind && cursor !== "" && !/^\d{1,16}$/.test(cursor))
  )
    throw new Error("Invalid runtime repair cursor");
  const limit = Number.isFinite(options.limit ?? 10) ? Math.min(10, Math.max(1, Math.trunc(options.limit ?? 10))) : 10;
  const scanPrefix = kind === "pending" ? PENDING_PREFIX : publishedKind ? entityKey(publishedKind, "") : null;
  const keyPage = scanPrefix
    ? await env.DOMAIN_CONFIG_CACHE.list({ prefix: scanPrefix, limit, ...(cursor ? { cursor } : {}) })
    : null;
  const rows = keyPage
    ? keyPage.keys.map(({ name }) => ({ id: name.slice(scanPrefix!.length) }))
    : kind === "settings"
      ? [{ id: "settings" }]
      : kind === "campaign_tombstones"
        ? await queryAll<{ id: string }>(
            env.DB,
            "SELECT campaign_id AS id FROM flow_campaign_publications WHERE suppressed = 1 AND campaign_id > ? ORDER BY campaign_id LIMIT ?",
            [cursor, limit],
          )
        : kind === "offers"
          ? await readOfferCatalogPage(env, cursor, limit)
          : await queryAll<{ id: string }>(
              env.DB,
              `SELECT id FROM ${kind === "flows" ? "campaigns" : kind} WHERE id > ? ORDER BY id LIMIT ?`,
              [Number(cursor || 0), limit],
            );
  const result: RepairResult = { kind, inspected: rows.length, repaired: 0, failed: 0, cursor: "", errors: [] };
  // #623 最小方案（reviewer 定稿）：仅 D1 正向 offers 专用快路径——
  //  目录(1) → 先读每行 KV current + pending（无 D1；单 key 读失败捕获为需修复，不吞成 null/空，不进 repairEntity 失败计数）→ 唯一严格校验 IN 投影(2)
  //  → 同步分类（在任何 repair await 前完成，无 await 窗口）：pending/预读失败/缺行/批失败/差异 → repairEntity
  //    （fresh 单行读 + 写后补偿）；健康行只读、零业务写删。published_offers 保持主线逐项（#623 不扩大反扫）。
  //  时间合同：最终批读前已提交变化本轮可见；批读后允许与基线同样的非原子漏修（本轮绝不 put 旧值），
  //   由下一次真实 cursor 轮转的成功后续扫描收敛（不承诺 1 分钟）。仅批读合法管理 ID（旧 /^\d{1,16}$/ 守卫）。
  const offerIds = rows.map(({ id }) => String(id)).filter((id) => /^\d{1,16}$/.test(id));
  let offerBatch: Map<string, Row> | null = null;
  let batchFailed = false;
  const offerNeedsRepair = new Set<string>();
  if (kind === "offers") {
    // 1) 先读每行 KV current + pending（无 D1；逐 key 捕获失败 → 标记需修复，页面继续、checkpoint/轮转照常）
    const offerKvs = new Map<string, string | null>();
    const offerPending = new Set<string>();
    const offerKvFailed = new Set<string>();
    for (const oid of offerIds) {
      const key = entityKey("offers", oid);
      try {
        const [current, pendingRaw] = await Promise.all([
          env.DOMAIN_CONFIG_CACHE.get(key),
          env.DOMAIN_CONFIG_CACHE.get(`${PENDING_PREFIX}${key}`),
        ]);
        offerKvs.set(oid, current);
        if (pendingRaw !== null) offerPending.add(oid); // 中断修理意图：保留走 repairEntity 补偿
      } catch {
        offerKvFailed.add(oid); // 预读失败：不得当 null/空；进入 repairEntity（catch 计 failed 并继续）
      }
    }
    // 2) 唯一严格校验 IN 投影（最后一道 D1 读；批读失败 → 整页降级逐行 fresh 读）
    try {
      offerBatch = await readOfferRows(env, offerIds);
    } catch {
      batchFailed = true;
    }
    // 3) 同步分类（无 await）：pending/预读失败/批失败/缺行/差异 → 需修复；健康行只读、零业务写删
    for (const oid of offerIds) {
      if (batchFailed || offerPending.has(oid) || offerKvFailed.has(oid)) {
        offerNeedsRepair.add(oid);
        continue;
      }
      const current = offerKvs.get(oid) ?? null;
      const row = offerBatch?.get(oid);
      if (row === undefined) {
        offerNeedsRepair.add(oid); // 缺行（永久删除/归档）→ repairEntity 判定清键
        continue;
      }
      if (!matchesSnapshot(current, projectEntity("offers", oid, row, current))) {
        offerNeedsRepair.add(oid); // 差异 → 需修复
        continue;
      }
      // healthy：不加入需修复集合
    }
  }
  let previous = cursor;
  for (const item of rows) {
    const id = String(item.id);
    try {
      let repaired = false;
      if (kind === "offers") {
        // 仅处理合法管理 ID：非法/非管理前缀键保持原字节、不删除（旧 publishedKind 守卫）。
        if (/^\d{1,16}$/.test(id) && offerNeedsRepair.has(id)) repaired = await repairEntity(env, "offers", id);
      } else if (publishedKind) {
        // A permanent D1 deletion cannot appear in the D1 sweep; inspect only managed numeric IDs.
        if (/^\d{1,16}$/.test(id)) repaired = await repairEntity(env, publishedKind, id);
      } else if (kind === "pending") {
        if (id === runtimeSettingsKey(env)) repaired = await repairSettings(env);
        else {
          const match = /^(offer|campaign|source|landing):(\d+)$/.exec(id);
          if (match) {
            const target = (
              { offer: "offers", campaign: "campaigns", source: "sources", landing: "landings" } as const
            )[match[1] as "offer" | "campaign" | "source" | "landing"];
            repaired = await repairEntity(env, target, match[2]);
          }
        }
      } else if (kind === "settings") repaired = await repairSettings(env);
      else if (kind === "flows") {
        if ((await readKvText(env.DOMAIN_CONFIG_CACHE, `flows:${id}`)) === null)
          repaired = await syncCampaignFlows(env.DOMAIN_CONFIG_CACHE, env.DB, id);
      } else if (kind === "campaign_tombstones") {
        // Re-check suppression after listing: a concurrent restore must not become an archive.
        const latest = await queryOne<{ suppressed: number }>(
          env.DB,
          "SELECT suppressed FROM flow_campaign_publications WHERE campaign_id = ?",
          [id],
        );
        if (latest?.suppressed === 1) repaired = await repairEntity(env, "campaigns", id);
      } else if (kind === "campaigns" || kind === "sources" || kind === "landings")
        repaired = await repairEntity(env, kind, id);
      if (repaired) result.repaired += 1;
    } catch {
      result.failed += 1;
      result.errors.push({ id, code: "snapshot_repair_failed" });
    }
    previous = id;
  }
  result.cursor = keyPage
    ? !keyPage.list_complete
      ? keyPage.cursor
      : ""
    : kind !== "settings" && rows.length === limit
      ? previous
      : "";
  // Rotate every page, not only at table exhaustion: large tables must not starve privacy/settings repair.
  const nextKind = KINDS[(KINDS.indexOf(kind) + 1) % KINDS.length];
  const cursors = { ...state.cursors, [kind]: result.cursor };
  await writeKvStrict(
    env,
    runtimeSnapshotRepairStatusKey(env),
    JSON.stringify({
      version: 1,
      kind: nextKind,
      cursor: cursors[nextKind] ?? "",
      cursors,
      checkedAt: new Date().toISOString(),
      lastResult: result,
    }),
  );
  return result;
}
