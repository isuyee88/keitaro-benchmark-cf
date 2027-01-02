import { buildClickAttribution } from "../../shared/click-attribution";
import { dbSession, executeSql } from "../infra/db";
import type { Env } from "../types";
import { encodeUuidToOutboundSubId } from "./crockford-base32";
import { acquireClickAttributionStub, writeClickAttribution } from "./click-context-store";
import { zeroDoHotPathEnabled } from "./sticky-binding-cookie";

/** Outbound URL attribution facts; the click UUID stays the internal key. */
export interface OutboundAttribution {
  clickId: string;
  campaignId: string;
  offerId: string;
  flowId: string;
  landingId: string;
  sourceId: string;
}

/** Schedules a best-effort task after the response, e.g. `executionCtx.waitUntil`. */
export type DeferTask = (task: Promise<unknown>) => void;

/**
 * Emits the outbound `subid`:
 * - `CLICK_ID_FORMAT=unified`：subid = clickId 原样（统一 ID，一套字符串贯穿点击/出站/回传）；
 * - 否则回落到 26 位 Crockford click 引用（#567 方案），并写归因记录；
 * - `OUTBOUND_SUBID_MODE=ct3` 返回旧令牌原样且不写归因（上一轮回滚开关）。
 * `dryRun`（Simulate traffic）在 DO acquire 前短路：仍返回纯编码/原值，但不解析/写入归因 DO。
 * Attribution persistence is best-effort: failures are logged, never blocking the redirect.
 * `defer` is required: the DO write must never sit on the click response path.
 */
export async function emitOutboundSubId(
  env: Env,
  attribution: OutboundAttribution,
  legacyToken: string,
  defer: DeferTask,
  dryRun = false,
  /** #930：归因窗口（毫秒）。调用方传 Settings→Main 的 attributionWindowMinutes；缺省回落到 7 天。 */
  windowMs?: number,
  /** #1033：edge 档零 DO I/O（只签发短/统一 subid，不触 CLICK_CONTEXT_DO）。 */
  skipAttributionDo = false,
): Promise<string> {
  if (env.OUTBOUND_SUBID_MODE === "ct3") return legacyToken;
  // #UnifiedClickId：同一串 = 内部 Click ID = 出站 SubID = 回传标识；不再编成另一套格式。
  const subId =
    env.CLICK_ID_FORMAT === "unified" ? attribution.clickId : encodeUuidToOutboundSubId(attribution.clickId);
  // #530/#1033：dry-run 或 edge 档不触 DO——跳过 attributionStub acquire（真实 get）与 putAttribution（真实写入）。
  if (dryRun || skipAttributionDo) return subId;
  if (zeroDoHotPathEnabled(env)) {
    if (env.DB) {
      const writeD1 = executeSql(
        dbSession(env.DB, "first-primary"),
        `INSERT OR IGNORE INTO conversion_attribution (click_id, campaign_id, offer_id, flow_id, landing_id, source_id)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [
          attribution.clickId,
          attribution.campaignId,
          attribution.offerId,
          attribution.flowId || null,
          attribution.landingId || null,
          attribution.sourceId || null,
        ],
      ).catch((error) => {
        console.warn({ event: "zero_do_d1_attribution_failed", error: String(error) });
      });
      defer(writeD1);
    }
    return subId;
  }
  const record = buildClickAttribution(attribution, windowMs);
  // acquireClickAttributionStub 只做本地 sha256Hex + CLICK_CONTEXT_DO.get(idFromName(...))，无网络 RPC；
  // 必须同步获取 stub 后立即发起 putAttribution 并 defer，避免 waitUntil 内才 resolve stub 导致竞态/漏记。
  const stub = await acquireClickAttributionStub(env, record.clickId);
  const write = writeClickAttribution(stub, record).then((status) => {
    if (status !== "captured") console.warn({ event: "attribution_capture_failed", status });
  });
  defer(write);
  return subId;
}
