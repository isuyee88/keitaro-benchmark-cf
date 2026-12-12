/**
 * src/lib/click-telemetry.ts —— 点击热路径统一阶段遥测、Server-Timing 构建与 d7Zero 诊断。
 * SSOT：供 src/routes/click.ts 与单测复用，保持路由层瘦身。
 */
import type { ClickAnalyticsRow } from "./ae";

const clickSpans = new WeakMap<object, Array<{ name: string; ms: number }>>();
const clickMarks = new WeakMap<object, Array<{ label: string; t: number }>>();

export function collectClickMark(context: object, label: string, t: number): void {
  const marks = clickMarks.get(context) ?? [];
  marks.push({ label, t });
  clickMarks.set(context, marks);
}

export function collectClickSpan(context: object, name: string, ms: number): void {
  const spans = clickSpans.get(context) ?? [];
  spans.push({ name, ms: Math.round(ms * 10) / 10 });
  clickSpans.set(context, spans);
}

export function getClickSpans(context: object): ReadonlyArray<{ name: string; ms: number }> {
  return clickSpans.get(context) ?? [];
}

export function formatClickServerTiming(context: object): string | null {
  const spans = clickSpans.get(context) ?? [];
  const marks = clickMarks.get(context) ?? [];
  if (!spans.length && !marks.length) return null;
  return [...marks.map((m) => `ph-${m.label};dur=${m.t}`), ...spans.map((span) => `${span.name};dur=${span.ms}`)].join(
    ", ",
  );
}

export interface ClickPhaseSegments {
  configMs: number;
  uniqueMs: number;
  capacityMs: number;
}

export function clickPhaseSegments(context: object): ClickPhaseSegments {
  const marks = clickMarks.get(context) ?? [];
  const between = (from: string, to: string) => {
    const start = marks.find((mark) => mark.label === from)?.t;
    const end = marks.find((mark) => mark.label === to)?.t;
    return start === undefined || end === undefined ? 0 : Math.max(0, Math.round(end - start));
  };
  return {
    configMs: between("start", "config-loaded"),
    uniqueMs: between("pre-uniqueness", "post-uniqueness"),
    capacityMs: between("pre-capacity-offer", "post-capacity-offer"),
  };
}

export async function timedClickPhase<T>(
  enabled: boolean,
  context: object,
  phase: string,
  run: () => Promise<T>,
): Promise<T> {
  const startedAt = performance.now();
  try {
    return await run();
  } finally {
    const ms = performance.now() - startedAt;
    collectClickSpan(context, phase, ms);
    if (enabled) console.log({ event: "click-timing", phase, ms: Math.round(ms * 10) / 10 });
  }
}

export interface D7ZeroCtx {
  hasExecutionCtx: boolean;
  ipReputationSettled: boolean;
}

export function d7ZeroSignal(row: ClickAnalyticsRow, ctx: D7ZeroCtx): Record<string, unknown> | null {
  if (typeof row.bridgeTimeMs === "number" && row.bridgeTimeMs > 0) return null;
  if (row.context?.outboundAction === undefined) return null;
  const c = (row.context ?? {}) as Record<string, unknown>;
  return {
    event: "click_d7_zero",
    clickId: row.clickId,
    campaignId: row.campaignId,
    offerId: row.offerId,
    flowId: row.flowId,
    outboundAction: row.context.outboundAction,
    httpStatus: row.httpStatus,
    bridgeTimeMs: row.bridgeTimeMs,
    cfgSrc: typeof c.cfgSrc === "string" ? c.cfgSrc : undefined,
    capSrc: typeof c.capSrc === "string" ? c.capSrc : undefined,
    isUnique: row.isUnique,
    isBot: row.isBot,
    hasExecutionCtx: ctx.hasExecutionCtx,
    ipReputationSettled: ctx.ipReputationSettled,
  };
}
