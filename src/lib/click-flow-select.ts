/**
 * click-flow-select.ts —— 点击热路径的**纯**选流与派生工具（#719/#753 Phase 1.3 抽取）。
 *
 * 为什么单独成模块：这些函数无副作用、只依赖入参，却被埋在 `src/routes/click.ts` 的
 * 2,000 行 `executeClick` 里，既难单测也难以在其它调用点复用。抽出来后可独立穷举测试，
 * 且让 click.ts 只保留编排逻辑。
 *
 * 行为契约：与抽取前逐字节一致（迁移期由 click.ts 的既有测试继续覆盖）。
 */
import { type FlowConfig } from "./flow-config";
import { sha256Bytes } from "./crypto-primitives";
import { parseFlowFilters } from "../../shared/flow-filters";

/** visitor code：ip+ua 的 SHA-256 前 6 字节 hex；不可用时返回空串（绝不抛错）。 */
export async function computeVisitorCode(ip: string, ua: string): Promise<string> {
  if (!ip && !ua) return "";
  try {
    const digest = await sha256Bytes(new TextEncoder().encode(`${ip}\0${ua}`));
    return Array.from(digest.slice(0, 6), (b) => b.toString(16).padStart(2, "0")).join("");
  } catch {
    return "";
  }
}

/**
 * Flow 是否声明了 uniqueness 过滤器。
 * isUnique/isUniqueBatch 不再需要阻塞 302 主路径，可整体异步化（对齐 #736 GLOBAL_UNIQUE）。
 */
export function flowUsesUniquenessFilter(flow: FlowConfig): boolean {
  const parsed = parseFlowFilters(flow.filters);
  return parsed.ok && parsed.config.rows.some((row) => row.type === "uniqueness");
}

/** FNV-1a 32 位：用 clickId 作稳定种子做加权抽签（无状态、可复现、无需 DO）。 */
export function hash32(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** 稳定升序：position 优先，同 position 按 id 字典序（与内核求值器共用同一排序源）。 */
export function sortByPosition<T extends { position: number }>(items: readonly T[], idOf: (item: T) => string): T[] {
  return [...items].sort((a, b) => a.position - b.position || idOf(a).localeCompare(idOf(b)));
}

/** 按数值种子加权抽签（忽略 weight <= 0；total <= 0 时返回 null，避免全 0 权重产生 NaN）。 */
export function pickWeightedByHash<T extends { weight: number }>(items: readonly T[], hash: number): T | null {
  const active = items.filter((item) => item.weight > 0);
  if (active.length === 0) return null;
  const total = active.reduce((sum, item) => sum + item.weight, 0);
  if (total <= 0) return null;
  let r = (hash >>> 0) % total;
  for (const item of active) {
    if (r < item.weight) return item;
    r -= item.weight;
  }
  return active[active.length - 1] ?? null;
}

/** 加权抽签（weight>0 过滤 + total 行走；调用方负责把候选集筛到有效子集）。 */
export function pickWeightedItem<T extends { weight: number; position: number }>(
  items: readonly T[],
  idOf: (item: T) => string,
  seed: string,
): T | null {
  const active = sortByPosition(
    items.filter((item) => item.weight > 0),
    idOf,
  );
  return pickWeightedByHash(active, hash32(seed));
}

/** 等权随机抽签（忽略 weight；调用方负责筛选有效候选）。 */
export function pickRandomItem<T extends { position: number }>(
  items: readonly T[],
  idOf: (item: T) => string,
  seed: string,
): T | null {
  const ordered = sortByPosition(items, idOf);
  return ordered.length === 0 ? null : ordered[hash32(seed) % ordered.length]!;
}

/** 加权轮换：position 升序稳定排序后按权重抽签；total=0（全 0 权重）时返回 null。 */
export function pickWeighted(flows: FlowConfig[], seed: string): FlowConfig | null {
  return pickWeightedItem(
    flows.filter((f) => f.state === "active"),
    (f) => f.flowId,
    seed,
  );
}

/** #103：等权随机（flow_rotation=random）——忽略 weight，hash 抽签均匀落组内任一 active flow。 */
export function pickRandom(flows: FlowConfig[], seed: string): FlowConfig | null {
  return pickRandomItem(
    flows.filter((f) => f.state === "active"),
    (f) => f.flowId,
    seed,
  );
}

/**
 * UNIQUE_SCOPE=global 时退回旧命名，作为跨 colo 重复率异常时的回滚开关。
 */
export function visitorShardName(campaignId: string, colo: string, scope: string | undefined): string {
  return scope === "global" ? campaignId : `${campaignId}|${colo || "unknown"}`;
}
