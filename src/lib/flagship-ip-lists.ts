/**
 * src/lib/flagship-ip-lists.ts —— Flagship-hosted IP 信誉 ASN 名单读取端口。
 *
 * 背景：hosting/vpn ASN 名单很小（49 个数），随代际变化极低频（约几天一次）。
 * 放 Flagship JSON flag 的意义：
 *  - 改名单 = 改一个 flag → 秒级传播到所有 colo，Worker 免重部署；
 *  - Worker binding 在本地求值「已传播的配置」，零网络往返；
 *  - 单 flag ≤10KB，hosting(44)+vpn(5) 个数远小于该上限。
 *
 * 契约（与 click-kernel/flags.ts 同形）：
 *  - 热路径最多求值 1 个 flag；
 *  - Flagship 不可用/超时/返回非法结构 → fail-safe 回落 envFallback（现状 KV 名单语义）；
 *  - generation 字段与索引代际对齐，供分类器做「旧名单配新桶」的守卫。
 */
import { z } from "zod";
import type { FlagshipProviderPort } from "../core/click-kernel/flags";

export const IPDB_ASN_LISTS_FLAG_KEY = "ipdb-asn-lists";
/** 单次求值上限：异常 SDK 超过即回退 fallback，避免阻塞点击热路径（Flagship 本地求值通常 <1ms）。 */
export const IPDB_ASN_LISTS_TIMEOUT_MS = 50;
/** ASN 名单是全局 flag、不做 targeting 分桶；campaignId 必填仅为满足端口契约，用哨兵值。 */
const IPDB_ASN_LISTS_CONTEXT = { campaignId: "__ipdb_lists__" };

/** ASN 名单最小结构：generation 与 ipdb:idx:gen 对齐；空字符串表示「无有效名单」（fallback 态），
 * 调用方（classifyClickIp）会因 generation 不匹配而忽略名单。hosting/vpn 为 AS 号数组。 */
export const ipAsnListsSchema = z.object({
  generation: z.string().max(128).default(""),
  hosting: z.array(z.number().int().positive()).max(10_000).default([]),
  vpn: z.array(z.number().int().positive()).max(10_000).default([]),
});
export type IpAsnLists = z.infer<typeof ipAsnListsSchema>;

export const DEFAULT_IP_ASN_LISTS: IpAsnLists = { generation: "", hosting: [], vpn: [] };

export interface ResolvedIpAsnLists {
  source: "flagship" | "fallback";
  lists: IpAsnLists;
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error("flagship ip lists timeout")), timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export async function resolveIpAsnLists(opts: {
  provider?: FlagshipProviderPort | null;
  envFallback?: Partial<IpAsnLists>;
  timeoutMs?: number;
}): Promise<ResolvedIpAsnLists> {
  const fallbackParsed = ipAsnListsSchema.safeParse({ ...DEFAULT_IP_ASN_LISTS, ...opts.envFallback });
  const fallback = fallbackParsed.success ? fallbackParsed.data : DEFAULT_IP_ASN_LISTS;

  if (!opts.provider) {
    return { source: "fallback", lists: fallback };
  }

  const timeoutMs = Math.max(1, Math.trunc(opts.timeoutMs ?? IPDB_ASN_LISTS_TIMEOUT_MS));
  try {
    const result = await withTimeout(
      opts.provider.getJsonFlag<Record<string, unknown>>(IPDB_ASN_LISTS_FLAG_KEY, IPDB_ASN_LISTS_CONTEXT),
      timeoutMs,
    );
    if (!result.found) {
      return { source: "fallback", lists: fallback };
    }
    const parsed = ipAsnListsSchema.safeParse(result.value);
    if (!parsed.success) {
      return { source: "fallback", lists: fallback };
    }
    // generation 为空字符串（fallback 缺省）→ 仍回 fallback，防止「无 generation 的 flag」与索引错配。
    if (parsed.data.generation === "") {
      return { source: "fallback", lists: fallback };
    }
    return { source: "flagship", lists: parsed.data };
  } catch {
    return { source: "fallback", lists: fallback };
  }
}
