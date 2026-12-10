import { buildClickAttribution } from "../../shared/click-attribution";
import type { Env } from "../types";
import { encodeUuidToOutboundSubId } from "./crockford-base32";
import { acquireClickAttributionStub, writeClickAttribution } from "./click-context-store";
import { outboundAttributionMode } from "./env-tuning";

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
  const record = buildClickAttribution(attribution, windowMs);
  if (outboundAttributionMode(env) === "sync") {
    const stub = await acquireClickAttributionStub(env, record.clickId);
    const write = writeClickAttribution(stub, record).then((status) => {
      if (status !== "captured") console.warn({ event: "attribution_capture_failed", status });
    });
    defer(write);
    return subId;
  }
  // 默认 defer 模式：acquireClickAttributionStub 与 putAttribution 整体放入 waitUntil，302 主路径零等待。
  const write = (async () => {
    const stub = await acquireClickAttributionStub(env, record.clickId);
    const status = await writeClickAttribution(stub, record);
    if (status !== "captured") console.warn({ event: "attribution_capture_failed", status });
  })();
  defer(write);
  return subId;
}
