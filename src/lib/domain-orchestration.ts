// domain-orchestration.ts —— #147/#303 Domains 的 Cloudflare 附挂编排（状态机 + 部分失败补偿）。
//
// 契约：Domain 在 D1 里的「external 登记」（hostname + campaign 关联）≠ Cloudflare 已 attach。
// 本模块把附挂生命周期做成显式状态机，写入 domains.cf_status（0053 expand-only 列），
// 每个操作调用注入的 CloudflareClient（真实现走 CF API，测试注入 fake）：
//
//   external ──(attach)──> attaching ──> attached
//       │                    │             │
//       │                    └─> error     ├─(detach)──> detaching ──> detached
//       └────────(always idempotent)──>error                           │
//                                                        reattach = attach（幂等）
//
// 幂等：external/detached/error 均可直接 attach；attached 再 attach 幂等返回；
//       detached/external 再 detach 幂等返回。
//
// 部分失败补偿（定向测试）：
//   attach  CF 成功 + D1 写失败  → 立即回滚 CF（ensureDetached），落 status=error + 补偿标记。
//   attach  D1 'attaching' 成功 + CF 失败 → 落 status=error + 明确错误文案（无 CF 残留）。
//   detach  D1 'detaching' 成功 + CF 失败 → 落 status=error，保留原 info，下次可重试。
//   detach  CF 成功 + D1 写失败  → 重试写一次；仍失败则置 error + 漂移标记（下次 attach 自愈）。
//
// 平台约束校验见 validateCloudflareCandidate（wildcard 等本地可判项）；其余（每 Zone 上限、
// 已在 CNAME 主机名上、Universal SSL/ACM 覆盖）由 CF API 在 attach 时裁决并回显错误文案。
// 不申请收费资源、不购买证书——本模块不调用任何付费 API。
//
// 平台约束（官方文档来源，访问日 2026-11-16，PR 记录）：
//  - Custom Domains 每 Zone 上限 100（全计划，非 per-account、无免费/付费差异）：
//      https://developers.cloudflare.com/workers/platform/limits/#routes-and-domains （2026-11-13 更新）
//  - 不支持通配（请求必须精确匹配注册 hostname）：
//      https://developers.cloudflare.com/workers/configuration/routing/custom-domains/#request-matching-behaviour （2026-04-23）
//  - 不能建在已有 CNAME DNS 记录的主机名上（须先删既有 CNAME）：
//      https://developers.cloudflare.com/workers/configuration/routing/custom-domains/#add-a-custom-domain （2026-04-23）
//  - 一级子域/apex 由 Universal SSL 自动覆盖（须 proxied）：
//      https://developers.cloudflare.com/ssl/edge-certificates/universal-ssl/enable-universal-ssl/#full-dns-setup （2026-04-16）
//  - 更深层子域通常需 ACM（付费 add-on）；但以 Worker Custom Domain 附挂时，CF 自自动为其生成
//    Advanced Certificate（含多层子域）且无需单独 ACM 订阅：
//      https://developers.cloudflare.com/workers/configuration/routing/custom-domains/#certificates （2026-04-23）
//  - 附挂 Custom Domain 不申请额外收费资源，也不购买证书（免费路径，受 Worker 用量限制）。

import type { D1Database } from "@cloudflare/workers-types";
import type { Env } from "../types";
import { executeSql, queryOne } from "../infra/db";
import { batchInsertAdminLogs } from "./admin-logs";

export type CloudflareAttachStatus = "external" | "attaching" | "attached" | "detaching" | "detached" | "error";

export interface DomainCloudflareRow {
  id: string;
  hostname: string;
  archived_at: string | null;
  cf_status: CloudflareAttachStatus | null;
  cf_zone_id: string | null;
  cf_domain_id: string | null;
  cf_err_note: string | null;
  cf_attached_at: string | null;
  cf_updated_at: string | null;
}

/** 与 Cloudflare 交互的端口。真实现走 CF REST API（见 createCloudflareClient）；
 *  测试注入 fake，驱动状态机与补偿路径。 */
export interface CloudflareClient {
  /** 把 hostname 附挂为当前 Worker 的自定义域名（POST + zone_id；已存在且属本 Worker 视为已附挂）。 */
  ensureAttached(
    hostname: string,
  ): Promise<{ ok: true; zoneId: string; domainId?: string } | { ok: false; error: string; httpStatus?: 409 | 502 }>;
  /** 解除附挂：先确认 hostname 的 worker-domain 记录属本 Worker（所有权 pre-check）再 DELETE；
   *  记录不存在/已移除 → ok（确认「本就不存在」才幂等）；所有权不符 → ok:false（拒绝误删他人服务域）。 */
  ensureDetached(
    hostname: string,
    opts?: { domainId?: string },
  ): Promise<{ ok: true } | { ok: false; error: string; httpStatus?: 409 | 502 }>;
}

export interface DomainOrchestrationOutcome {
  ok: boolean;
  id: string;
  hostname: string;
  status: CloudflareAttachStatus;
  /** HTTP 状态建议（4xx = 业务拒绝，5xx = 基础设施失败）。 */
  httpStatus: 200 | 404 | 409 | 502 | 503;
  zoneId?: string | null;
  error?: string;
  /** 补偿动作记录（供审计/UI 呈现已回滚）。 */
  compensation?: "cf_rolled_back" | "cf_rollback_failed" | "drift";
}

const WILDCARD_RE = /\*/;

/** 平台约束本地可判部分：hostname 合法、非通配（Custom Domain 不支持通配）。 */
export function validateCloudflareCandidate(hostname: string): string | null {
  const h = (hostname ?? "").trim().toLowerCase();
  if (!h) return "hostname is required";
  // CF Custom Domain 不支持通配（官方文档，见 PR 说明来源与日期）。
  if (WILDCARD_RE.test(h)) return "wildcard hostnames are not supported for Cloudflare custom domains";
  // 至少两层（含子域或 apex 均可附挂；单标签 hostname 视为不合法）。
  if (h.split(".").length < 2) return "hostname must be a domain (at least one dot)";
  return null;
}

export async function loadDomainForCf(db: D1Database, id: string): Promise<DomainCloudflareRow | null> {
  return queryOne<DomainCloudflareRow>(
    db,
    `SELECT id, hostname, archived_at, cf_status, cf_zone_id, cf_domain_id,
              cf_err_note, cf_attached_at, cf_updated_at
         FROM domains WHERE id = ?`,
    [id],
  );
}

export async function loadDomainByHostname(db: D1Database, hostname: string): Promise<DomainCloudflareRow | null> {
  return queryOne<DomainCloudflareRow>(
    db,
    `SELECT id, hostname, archived_at, cf_status, cf_zone_id, cf_domain_id,
              cf_err_note, cf_attached_at, cf_updated_at
         FROM domains WHERE hostname = ? AND archived_at IS NULL`,
    [hostname],
  );
}

interface CfPatch {
  status?: CloudflareAttachStatus;
  zoneId?: string | null;
  domainId?: string | null;
  errNote?: string | null;
  attachedAt?: string | null;
}

const nowIso = () => new Date().toISOString();

async function applyCfPatch(db: D1Database, id: string, patch: CfPatch): Promise<boolean> {
  try {
    const res = await executeSql(
      db,
      `UPDATE domains SET
            cf_status = ?,
            cf_zone_id = ?,
            cf_domain_id = ?,
            cf_err_note = ?,
            cf_attached_at = ?,
            cf_updated_at = ?
          WHERE id = ?`,
      [
        patch.status ?? "error",
        patch.zoneId === undefined ? null : patch.zoneId,
        patch.domainId === undefined ? null : patch.domainId,
        patch.errNote === undefined ? null : patch.errNote,
        patch.attachedAt === undefined ? null : patch.attachedAt,
        nowIso(),
        id,
      ],
    );
    return res.changes > 0;
  } catch {
    // D1 写失败 → 返回 false，由调用方走补偿分支（不把底层错误抛给 API 层）。
    return false;
  }
}

async function audit(
  db: D1Database,
  domainId: string,
  action: string,
  outcome: {
    ok: boolean;
    status: CloudflareAttachStatus | string;
    httpStatus: number;
    error?: string;
    compensation?: string;
  },
): Promise<void> {
  await batchInsertAdminLogs(db, [
    {
      category: "maintenance",
      entityType: "domain_id",
      entityId: String(domainId),
      action,
      status: outcome.ok ? 200 : outcome.httpStatus,
      error: outcome.error,
      metadata: JSON.stringify({
        cfStatus: outcome.status,
        ...(outcome.compensation ? { compensation: outcome.compensation } : {}),
      }),
    },
  ]);
}

/** 附挂：幂等。CF 成功 + D1 失败 → 回滚 CF；D1 attaching 成功 + CF 失败 → error + 明确文案。 */
export async function attachDomain(
  db: D1Database,
  client: CloudflareClient,
  id: string,
): Promise<DomainOrchestrationOutcome> {
  const row = await loadDomainForCf(db, id);
  if (!row) return { ok: false, id, hostname: "", status: "error", httpStatus: 404, error: "not found" };
  if (row.archived_at) {
    return {
      ok: false,
      id,
      hostname: row.hostname,
      status: "error",
      httpStatus: 409,
      error: "archived domains cannot be attached; restore it first",
    };
  }

  // 幂等：已 attached 直接返回（不重复打 CF）。
  if (row.cf_status === "attached") {
    return {
      ok: true,
      id,
      hostname: row.hostname,
      status: "attached",
      httpStatus: 200,
      zoneId: row.cf_zone_id,
    };
  }

  const invalid = validateCloudflareCandidate(row.hostname);
  if (invalid) {
    await audit(db, id, "domain_attach_error", { ok: false, status: "error", error: invalid, httpStatus: 409 });
    return { ok: false, id, hostname: row.hostname, status: "error", httpStatus: 409, error: invalid };
  }

  // 迁移到 transitional，此时 D1 写入成功但 CF 尚未动作。
  const staged = await applyCfPatch(db, id, {
    status: "attaching",
    errNote: null,
    zoneId: null,
    domainId: null,
    attachedAt: null,
  });
  if (!staged) {
    // D1 -> 失败：未做任何外部动作，直接 503。
    return { ok: false, id, hostname: row.hostname, status: "error", httpStatus: 503, error: "storage unavailable" };
  }
  if (row.cf_status === "detaching") {
    // 与进行中的 detach 竞争：本轮拒绝，提示重试。
    return {
      ok: false,
      id,
      hostname: row.hostname,
      status: "error",
      httpStatus: 409,
      error: "detach in progress; try again shortly",
    };
  }

  const attached = await client.ensureAttached(row.hostname);
  if (!attached.ok) {
    // D1(attaching) 成功 + CF 失败 → 补偿 D1 语义：status=error + 明确文案（CF 未残留）。
    // 业务冲突（如 CF 409/100117 既有 DNS 记录冲突、400/422 校验拒绝、无归属 Zone）透传 409，避免误报 502。
    const note = attached.error;
    const httpStatus = attached.httpStatus ?? 502;
    await applyCfPatch(db, id, { status: "error", errNote: note });
    await audit(db, id, "domain_attach", { ok: false, status: "error", error: note, httpStatus });
    return { ok: false, id, hostname: row.hostname, status: "error", httpStatus, error: note };
  }

  // CF 成功 → 落 D1 attached。
  const committed = await applyCfPatch(db, id, {
    status: "attached",
    zoneId: attached.zoneId,
    domainId: attached.domainId ?? null,
    attachedAt: nowIso(),
    errNote: null,
  });
  if (!committed) {
    // CF 成功 + D1 失败 → 补偿：回滚 CF，避免孤立自定义域名。
    // 用 create 返回的 domainId 兜底（list 可能还未收敛）；捕获回滚结果，据实写审计。
    const rollback = await client.ensureDetached(row.hostname, { domainId: attached.domainId }).catch(() => ({
      ok: false as const,
      error: "rollback invocation failed",
    }));
    const rolledBack = rollback.ok;
    const compensation = rolledBack ? "cf_rolled_back" : "cf_rollback_failed";
    const note = rolledBack
      ? "cf_attached_d1_failed: rolled back Cloudflare custom domain"
      : `cf_attached_d1_failed: rollback failed: ${rollback.error}`.slice(0, 500);
    await applyCfPatch(db, id, { status: "error", errNote: note });
    await audit(db, id, "domain_attach", {
      ok: false,
      status: "error",
      error: note,
      compensation,
      httpStatus: 502,
    });
    return {
      ok: false,
      id,
      hostname: row.hostname,
      status: "error",
      httpStatus: 502,
      error: note,
      compensation,
    };
  }

  await audit(db, id, "domain_attach", { ok: true, status: "attached", httpStatus: 200 });
  return { ok: true, id, hostname: row.hostname, status: "attached", httpStatus: 200, zoneId: attached.zoneId };
}

/** 解除附挂：幂等。external/detached 直接成功；D1 detaching 成功 + CF 失败 → error；
 *  CF 成功 + D1 失败 → 重试一次写，仍失败置 error + drift。 */
export async function detachDomain(
  db: D1Database,
  client: CloudflareClient,
  id: string,
): Promise<DomainOrchestrationOutcome> {
  const row = await loadDomainForCf(db, id);
  if (!row) return { ok: false, id, hostname: "", status: "error", httpStatus: 404, error: "not found" };

  // 幂等：从未附挂或已 detach，无需打 CF。
  if (row.cf_status === "external" || row.cf_status === "detached" || row.cf_status === null) {
    return { ok: true, id, hostname: row.hostname, status: row.cf_status ?? "external", httpStatus: 200 };
  }
  if (row.cf_status === "attaching") {
    // 进行中的 attach 竞争：本轮拒绝。
    return {
      ok: false,
      id,
      hostname: row.hostname,
      status: "error",
      httpStatus: 409,
      error: "attach in progress; try again shortly",
    };
  }

  const staged = await applyCfPatch(db, id, { status: "detaching", errNote: null });
  if (!staged) {
    return { ok: false, id, hostname: row.hostname, status: "error", httpStatus: 503, error: "storage unavailable" };
  }

  const detached = await client.ensureDetached(row.hostname);
  if (!detached.ok) {
    const note = detached.error;
    const httpStatus = detached.httpStatus ?? 502;
    await applyCfPatch(db, id, { status: "error", errNote: note });
    await audit(db, id, "domain_detach", { ok: false, status: "error", error: note, httpStatus });
    return { ok: false, id, hostname: row.hostname, status: "error", httpStatus, error: note };
  }

  // CF 成功 → 落 D1 detached。
  const committed = await applyCfPatch(db, id, {
    status: "detached",
    zoneId: null,
    domainId: null,
    attachedAt: null,
    errNote: null,
  });
  if (!committed) {
    // CF 成功 + D1 写失败：重试一次；仍失败标记漂移（D1 说 attached 而 CF 已移除），下次 attach 自愈。
    const retried = await applyCfPatch(db, id, {
      status: "detached",
      zoneId: null,
      domainId: null,
      attachedAt: null,
      errNote: null,
    });
    if (!retried) {
      const note = "cf_detached_d1_failed: Cloudflare custom domain removed but local state drift";
      await applyCfPatch(db, id, { status: "error", errNote: note });
      await audit(db, id, "domain_detach", {
        ok: false,
        status: "error",
        error: note,
        compensation: "drift",
        httpStatus: 502,
      });
      return {
        ok: false,
        id,
        hostname: row.hostname,
        status: "error",
        httpStatus: 502,
        error: note,
        compensation: "drift",
      };
    }
  }

  await audit(db, id, "domain_detach", { ok: true, status: "detached", httpStatus: 200 });
  return { ok: true, id, hostname: row.hostname, status: "detached", httpStatus: 200 };
}

/** 恢复后重新附挂 = attach（幂等）；归档 restore（archive.ts）之后再 attach 即完成 reattach 旅程。 */
export const reattachDomain = attachDomain;

/**
 * 真实现：走 Cloudflare REST API（Workers Custom Domains）。
 * 凭据：token = CF_API_TOKEN | CF_DOMAIN_TOKEN | CLOUDFLARE_API_TOKEN；account = CF_ACCOUNT_ID | CLOUDFLARE_ACCOUNT_ID。
 *
 * 真实契约（官方 API 参考「Workers → Domains」，访问日 2026-11-16；另用真实 token 校准 2026-11-16）：
 *   List:   GET    /accounts/{account}/workers/domains                     → [{id, zone_id, zone_name, hostname, service, ...}]
 *   Attach: PUT    /accounts/{account}/workers/domains                     body {hostname, service, zone_id, environment} → 200 创建
 *   Detach: DELETE /accounts/{account}/workers/domains/{id}                （id 为 List 返回的不透明 id，非 hostname）
 *   Update: PUT    /accounts/{account}/workers/domains/{id}                仅改已有域；按 hostname 当 id → 404/100114
 * 实测校准（2026-11-16，真实 token）：PUT .../workers/domains/{hostname} → 404/100114「Origin not found」
 *   （按 id 更新，不按 hostname）；PUT 集合级 .../workers/domains → 200 创建成功；
 *   POST 集合级 → 405/10405「Method not allowed for this authentication scheme」；
 *   DELETE .../workers/domains/{id} → 204，删除后 DNS CNAME 自动移除（实测 0 残留）。
 * 所有权 pre-check（防误删他人服务域）：detach/回滚前走 List 确认 hostname 记录的 service === 本 Worker，
 * 一致才 DELETE；记录不存在=已移除（确认后才幂等 ok）；不一致 → 拒绝（ok:false）。
 * 100114 不被当作「本就不存在」：只有 List 确认缺席或 DELETE 命中真实 404 才幂等 ok。
 * 注意：attach 成功后 CF 异步签发证书（status pending→active）；host 可访问需 active，
 * 本模块 cf_status="attached" 表示 CF 已接受创建（非证书 active），异步就绪见报告说明。
 */
/** #679：Cloudflare API 出站调用超时（与 createCloudflareSecurityReader 同为 8s）。 */
const CF_API_TIMEOUT_MS = 8_000;

export function createCloudflareClient(env: Env): CloudflareClient {
  const secrets = env as unknown as Record<string, string | undefined>;
  const token = secrets.CF_API_TOKEN || secrets.CF_DOMAIN_TOKEN || secrets.CLOUDFLARE_API_TOKEN;
  const accountId = secrets.CF_ACCOUNT_ID || secrets.CLOUDFLARE_ACCOUNT_ID;
  const workerName = secrets.CF_WORKER_NAME;

  const configured = token && accountId && workerName;
  const error = () =>
    "Cloudflare orchestration not configured (CF_API_TOKEN|CF_DOMAIN_TOKEN|CLOUDFLARE_API_TOKEN + CF_ACCOUNT_ID|CLOUDFLARE_ACCOUNT_ID + CF_WORKER_NAME); ask an operator";

  const notConfigured: CloudflareClient = {
    ensureAttached: async () => ({ ok: false, error: error() }),
    ensureDetached: async () => ({ ok: false, error: error() }),
  };
  if (!configured) return notConfigured;

  const base = "https://api.cloudflare.com/client/v4";
  const headers = { Authorization: `Bearer ${token!}`, "Content-Type": "application/json" };
  // #679：所有 Cloudflare API 出站调用统一 8s 超时；超时返回可区分错误，写操作提示远端状态未知（不自动重试写入）。
  const cfSignal = () => AbortSignal.timeout(CF_API_TIMEOUT_MS);
  const classifyHttpStatus = (status: number): 409 | 502 =>
    status === 400 || status === 409 || status === 422 ? 409 : 502;
  const thrownText = (e: unknown, write = false): string => {
    if (e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError")) {
      return `Cloudflare API timeout after ${CF_API_TIMEOUT_MS}ms${write ? " (result unknown; verify remote state)" : ""}`;
    }
    return e instanceof Error ? e.message : String(e);
  };
  const errorText = (body: { errors?: { message?: string; code?: number }[] } | null, status: number): string => {
    const joined = (body?.errors ?? [])
      .filter((e) => e?.message)
      .map((e) => (e.code ? `[${e.code}] ${e.message}` : e.message))
      .join("; ");
    return joined || `HTTP ${status}`;
  };

  // hostname → 归属 zone_id（列 zones，取最长后缀匹配；本仓多 Zone 场景）。
  const resolveZoneId = async (
    hostname: string,
  ): Promise<{ ok: true; zoneId: string } | { ok: false; error: string; httpStatus?: 409 | 502 }> => {
    try {
      const res = await fetch(`${base}/zones?per_page=100`, { headers, signal: cfSignal() });
      const body = (await res.json().catch(() => null)) as {
        success?: boolean;
        result?: { id: string; name: string }[];
        errors?: { message?: string; code?: number }[];
      } | null;
      if (!res.ok || !body?.success) return { ok: false, error: errorText(body, res.status), httpStatus: 502 };
      const h = hostname.toLowerCase();
      const match = (body.result ?? [])
        .filter((z) => h === z.name.toLowerCase() || h.endsWith(`.${z.name.toLowerCase()}`))
        .sort((a, b) => b.name.length - a.name.length)[0];
      if (!match) return { ok: false, error: `no owned Cloudflare zone for hostname '${hostname}'`, httpStatus: 409 };
      return { ok: true, zoneId: match.id };
    } catch (e) {
      return { ok: false, error: thrownText(e), httpStatus: 502 };
    }
  };

  // List worker domains（可选按 hostname 过滤"存在性"）。
  const listDomains = async (): Promise<
    { ok: true; domains: { id: string; hostname: string; service?: string }[] } | { ok: false; error: string }
  > => {
    try {
      const res = await fetch(`${base}/accounts/${accountId}/workers/domains?per_page=100`, {
        headers,
        signal: cfSignal(),
      });
      const body = (await res.json().catch(() => null)) as {
        success?: boolean;
        result?: { id: string; hostname: string; service?: string }[];
        errors?: { message?: string; code?: number }[];
      } | null;
      if (!res.ok || !body?.success) return { ok: false, error: errorText(body, res.status) };
      return { ok: true, domains: body.result ?? [] };
    } catch (e) {
      return { ok: false, error: thrownText(e) };
    }
  };

  return {
    ensureAttached: async (hostname) => {
      const zone = await resolveZoneId(hostname);
      if (!zone.ok) {
        return { ok: false, error: zone.error, ...(zone.httpStatus ? { httpStatus: zone.httpStatus } : {}) };
      }
      try {
        // 真实契约（2026-11-16 实测）：attach = 集合级 PUT（body 含 hostname/service/zone_id/environment），
        // 返回 200 + 记录 id；POST 在该 API Token 认证方案下返回 405/10405。
        const res = await fetch(`${base}/accounts/${accountId}/workers/domains`, {
          method: "PUT",
          headers,
          signal: cfSignal(),
          body: JSON.stringify({
            hostname,
            service: workerName,
            zone_id: zone.zoneId,
            environment: "production",
          }),
        });
        const body = (await res.json().catch(() => null)) as {
          success?: boolean;
          result?: { id?: string; zone_id?: string; status?: string; hostname?: string };
          errors?: { message?: string; code?: number }[];
        } | null;
        if (!res.ok || !body?.success) {
          return { ok: false, error: errorText(body, res.status), httpStatus: classifyHttpStatus(res.status) };
        }
        return {
          ok: true,
          zoneId: body.result?.zone_id ?? zone.zoneId,
          domainId: body.result?.id ?? body.result?.hostname ?? hostname,
        };
      } catch (e) {
        return { ok: false, error: thrownText(e, true), httpStatus: 502 };
      }
    },
    ensureDetached: async (hostname, opts) => {
      // ① List 确认存在性与所有权。
      const list = await listDomains();
      if (!list.ok) return { ok: false, error: list.error, httpStatus: 502 };
      const rec = list.domains.find((d) => d.hostname === hostname);
      if (rec && rec.service && rec.service !== workerName) {
        // 所有权不符：拒绝误删他人服务域。
        return {
          ok: false,
          error: `refusing to detach '${hostname}': served by '${rec.service}', not '${workerName}'`,
          httpStatus: 409,
        };
      }
      const idToDelete = rec?.id ?? opts?.domainId;
      if (!idToDelete) {
        // List 确认缺席且无 create 返回的兜底 id → 本就不存在 → 幂等 ok。
        return { ok: true };
      }
      try {
        const res = await fetch(`${base}/accounts/${accountId}/workers/domains/${encodeURIComponent(idToDelete)}`, {
          method: "DELETE",
          headers,
          signal: cfSignal(),
        });
        // 仅真实 404（已移除/不存在）才幂等 ok；其余错误据实回显。
        if (res.status === 404) return { ok: true };
        const body = (await res.json().catch(() => null)) as {
          success?: boolean;
          errors?: { message?: string; code?: number }[];
        } | null;
        if (!res.ok || !body?.success) {
          return { ok: false, error: errorText(body, res.status), httpStatus: classifyHttpStatus(res.status) };
        }
        return { ok: true };
      } catch (e) {
        return { ok: false, error: thrownText(e, true), httpStatus: 502 };
      }
    },
  };
}

/** #436：只对**本账号拥有的 zone** 读 SSL/代理状态，绝不对任意用户域名直连探测（SSRF 边界）。
 * 返回 null 表示「不属于本账号 / 未配置 / 读取失败」——调用方保持字段为 null，不填假值。 */
export type DomainSecurity = {
  is_ssl: 0 | 1 | null;
  ssl_redirect: 0 | 1 | null;
  cloudflare_proxy: 0 | 1 | null;
};

export interface CloudflareZoneInventoryItem {
  id: string;
  name: string;
  status: string;
  nameServers: string[];
}

export interface CloudflareWorkerDomainItem {
  id: string;
  hostname: string;
  zoneId: string;
  zoneName: string;
  service: string;
}

export interface CloudflareDomainInventory {
  ok: true;
  zones: CloudflareZoneInventoryItem[];
  workerDomains: CloudflareWorkerDomainItem[];
}

/** 列出当前 Cloudflare 账户下全部 Zone（根域名）与 Worker Custom Domains（子域名），供 Domains 页一键查看与导入。 */
export async function listCloudflareAccountDomains(
  env: Env,
  fetchImpl: typeof fetch = fetch,
): Promise<CloudflareDomainInventory | { ok: false; error: string }> {
  const secrets = env as unknown as Record<string, string | undefined>;
  const token = secrets.CF_API_TOKEN || secrets.CF_DOMAIN_TOKEN || secrets.CLOUDFLARE_API_TOKEN;
  const accountId = secrets.CF_ACCOUNT_ID || secrets.CLOUDFLARE_ACCOUNT_ID;
  if (!token || !accountId) {
    return {
      ok: false,
      error: "Cloudflare API credentials not configured (set CF_API_TOKEN & CF_ACCOUNT_ID Worker secrets)",
    };
  }
  const base = "https://api.cloudflare.com/client/v4";
  const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };

  try {
    const [zonesRes, workerDomainsRes] = await Promise.all([
      fetchImpl(`${base}/zones?account.id=${encodeURIComponent(accountId)}&per_page=50`, {
        headers,
        signal: AbortSignal.timeout(10_000),
      }),
      fetchImpl(`${base}/accounts/${encodeURIComponent(accountId)}/workers/domains`, {
        headers,
        signal: AbortSignal.timeout(10_000),
      }),
    ]);

    const zonesBody = (await zonesRes.json().catch(() => null)) as {
      success?: boolean;
      result?: Array<{ id?: string; name?: string; status?: string; name_servers?: string[] }>;
      errors?: Array<{ message?: string }>;
    } | null;
    if (!zonesRes.ok || !zonesBody?.success) {
      return {
        ok: false,
        error: zonesBody?.errors?.[0]?.message || `Cloudflare zones API HTTP ${zonesRes.status}`,
      };
    }

    const wdBody = (await workerDomainsRes.json().catch(() => null)) as {
      success?: boolean;
      result?: Array<{ id?: string; hostname?: string; zone_id?: string; zone_name?: string; service?: string }>;
    } | null;

    const zones: CloudflareZoneInventoryItem[] = (zonesBody.result ?? [])
      .filter((z) => typeof z.name === "string" && z.name.trim())
      .map((z) => ({
        id: String(z.id ?? ""),
        name: String(z.name).trim().toLowerCase(),
        status: String(z.status ?? "unknown"),
        nameServers: Array.isArray(z.name_servers) ? z.name_servers.map(String) : [],
      }));

    const workerDomains: CloudflareWorkerDomainItem[] =
      workerDomainsRes.ok && wdBody?.success && Array.isArray(wdBody.result)
        ? wdBody.result
            .filter((d) => typeof d.hostname === "string" && d.hostname.trim())
            .map((d) => ({
              id: String(d.id ?? ""),
              hostname: String(d.hostname).trim().toLowerCase(),
              zoneId: String(d.zone_id ?? ""),
              zoneName: String(d.zone_name ?? ""),
              service: String(d.service ?? ""),
            }))
        : [];

    return { ok: true, zones, workerDomains };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Cloudflare API request failed" };
  }
}

export function createCloudflareSecurityReader(env: Env): (hostname: string) => Promise<DomainSecurity | null> {
  const secrets = env as unknown as Record<string, string | undefined>;
  const token = secrets.CF_API_TOKEN || secrets.CF_DOMAIN_TOKEN || secrets.CLOUDFLARE_API_TOKEN;
  const accountId = secrets.CF_ACCOUNT_ID || secrets.CLOUDFLARE_ACCOUNT_ID;
  if (!token || !accountId) return async () => null;
  const base = "https://api.cloudflare.com/client/v4";
  const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
  const get = async <T>(path: string): Promise<T | null> => {
    try {
      const res = await fetch(`${base}${path}`, { headers, signal: AbortSignal.timeout(8_000) });
      if (!res.ok) {
        await res.body?.cancel();
        return null;
      }
      const body = (await res.json()) as { success?: boolean; result?: T };
      return body?.success ? (body.result ?? null) : null;
    } catch {
      return null;
    }
  };
  return async (hostname) => {
    const zones = await get<{ id: string; name: string }[]>(`/zones?per_page=100&account.id=${accountId}`);
    if (!zones) return null;
    const h = hostname.toLowerCase().replace(/\.$/, "");
    const zone = zones
      .filter((z) => h === z.name.toLowerCase() || h.endsWith(`.${z.name.toLowerCase()}`))
      .sort((a, b) => b.name.length - a.name.length)[0];
    if (!zone) return null; // 不属于本账号 → 不探测
    const [https, ssl, records] = await Promise.all([
      get<{ value: string }>(`/zones/${zone.id}/settings/always_use_https`),
      get<{ value: string }>(`/zones/${zone.id}/settings/ssl`),
      get<{ proxied?: boolean }[]>(`/zones/${zone.id}/dns_records?name=${encodeURIComponent(h)}&per_page=5`),
    ]);
    return {
      ssl_redirect: https ? (https.value === "on" ? 1 : 0) : null,
      is_ssl: ssl ? (ssl.value && ssl.value !== "off" ? 1 : 0) : null,
      cloudflare_proxy: records && records.length > 0 ? (records.some((r) => r.proxied) ? 1 : 0) : null,
    };
  };
}
