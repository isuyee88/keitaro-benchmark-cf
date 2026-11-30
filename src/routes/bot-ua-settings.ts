// routes/bot-ua-settings.ts —— #500 Bot IP 名单保存规范化（纯函数，前端保存载荷与后端 PUT
// 持久化入口共用同一实现）。不依赖 Hono/Env，Web 端可直接 import 打包。
//
// 策略（2026-11-28 独立审查修订版，#500）：
//  - 显式 IPv4 CIDR（含 /32）：按覆盖区间合并重叠/相邻段，输出最小规范 CIDR 集合（覆盖不变）；
//  - 裸 IPv4：去重 + 数值排序，保持精确匹配（不自动转 /32）；
//  - IPv6、前导零裸 IP 与其他非标准 token：原样保留（去重、保持输入顺序）。
// 只在“前端保存载荷”和“后端 PUT 持久化入口”执行；runtime 读取（src/lib/runtime-settings.ts
// 的 ipMatchesList）不归并，避免点击热路径额外 CPU。
import ipaddrNs from "ipaddr.js";

// ipaddr.js v2 是 CJS；Node type-stripping 与 esbuild 的互操作形态不同，
// 统一取其 module.exports（两种形态下都带 parseCIDR/isValid）。
const ipaddr = ((ipaddrNs as unknown as { default?: typeof ipaddrNs }).default ?? ipaddrNs) as typeof ipaddrNs;

/** 严格十进制 IPv4（每段 0-255、无前导零）：带前导零的裸 IP 属于“非标准 token”，原样保留。 */
const PLAIN_IPV4_RE = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;

export function splitIpEntries(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function ipv4ToInt(ip: string): number {
  return ip.split(".").reduce((acc, octet) => acc * 256 + Number(octet), 0);
}

function intToIpv4(value: number): string {
  return [24, 16, 8, 0].map((shift) => (value >>> shift) & 255).join(".");
}

/** 把 [start, end] 整数区间（0..2^32-1）切成最小规范 CIDR 集合（升序、只含 2 的幂对齐块）。 */
export function intervalToCidrs(start: number, end: number): Array<[number, number]> {
  if (start === 0 && end === 0xffffffff) return [[0, 0]];
  const out: Array<[number, number]> = [];
  let cursor = start;
  let guard = 0;
  while (cursor <= end && guard < 64) {
    guard += 1;
    const remaining = end - cursor + 1;
    // 从 /1（2^31）开始收缩：最大块 2^k ≤ remaining 且 cursor 是 2^k 的倍数（对齐）。
    let size = 2 ** 31;
    while (size > remaining || cursor % size !== 0) size = Math.floor(size / 2);
    const prefix = 32 - Math.log2(size);
    out.push([cursor, prefix]);
    cursor += size;
  }
  return out;
}

export interface NormalizedIpList {
  /** 合并后的显式 IPv4 CIDR（含 /32），升序。 */
  cidrs: string[];
  /** 去重 + 数值排序后的裸 IPv4。 */
  bare4: string[];
  /** IPv6 / 前导零裸 IP / 非标准 token，去重后保持输入顺序。 */
  others: string[];
}

/**
 * 解析并分类一行 Bot 名单条目（trim 后）。CIDR 转成无符号 [start, end] 整数区间
 * （全数字运算，避免 JS 32 位有符号位运算在 ≥128.0.0.0 时溢出为负数）。
 */
export function classifyIpEntry(line: string): {
  cidr?: { start: number; end: number };
  bare4?: string;
  other?: string;
} {
  if (line.includes("/")) {
    let parsed: ReturnType<typeof ipaddr.parseCIDR>;
    try {
      parsed = ipaddr.parseCIDR(line);
    } catch {
      return { other: line };
    }
    const [addr, prefix] = parsed;
    if (addr.kind() !== "ipv4") return { other: line };
    const base = addr.toByteArray().reduce((acc: number, octet: number) => acc * 256 + octet, 0);
    if (prefix === 0) return { cidr: { start: 0, end: 0xffffffff } };
    const blockSize = 2 ** (32 - prefix);
    const start = base - (base % blockSize);
    return { cidr: { start, end: start + blockSize - 1 } };
  }
  if (PLAIN_IPV4_RE.test(line)) return { bare4: line };
  return { other: line };
}

export function normalizeIpListParts(raw: string): NormalizedIpList {
  const cidrs: Array<{ start: number; end: number }> = [];
  const bare4: string[] = [];
  const others: string[] = [];
  for (const line of splitIpEntries(raw)) {
    const classified = classifyIpEntry(line);
    if (classified.cidr) cidrs.push(classified.cidr);
    else if (classified.bare4) bare4.push(classified.bare4);
    else if (classified.other !== undefined) others.push(classified.other);
  }
  // 相邻 = end + 1 相接也合并（如 10.11.29.0/30 + 10.11.29.4/30 → 10.11.29.0/29）。
  cidrs.sort((a, b) => a.start - b.start || a.end - b.end);
  const merged: Array<{ start: number; end: number }> = [];
  for (const part of cidrs) {
    const last = merged.at(-1);
    if (last && part.start <= last.end + 1) {
      if (part.end > last.end) last.end = part.end;
    } else {
      merged.push({ ...part });
    }
  }
  const rendered: string[] = [];
  for (const part of merged) {
    for (const [start, prefix] of intervalToCidrs(part.start, part.end)) {
      rendered.push(`${intToIpv4(start)}/${prefix}`);
    }
  }
  const seenBare = new Set<string>();
  const uniqueBare = bare4.filter((entry) => {
    if (seenBare.has(entry)) return false;
    seenBare.add(entry);
    return true;
  });
  uniqueBare.sort((a, b) => ipv4ToInt(a) - ipv4ToInt(b));
  const seenOther = new Set<string>();
  const uniqueOthers = others.filter((entry) => {
    if (seenOther.has(entry)) return false;
    seenOther.add(entry);
    return true;
  });
  return { cidrs: rendered, bare4: uniqueBare, others: uniqueOthers };
}

/** #500：规范化 Bot IP 名单文本（extraIpList / trustedIpList 共用）。空输入返回空串。 */
export function normalizeBotIpList(raw: string): string {
  const { cidrs, bare4, others } = normalizeIpListParts(raw);
  return [...cidrs, ...bare4, ...others].join("\n");
}

/** 对已解析的 bots 设置值就地规范化两个 IP 名单字段（仅字符串字段处理）。 */
export function normalizeBotIpLists(value: Record<string, unknown>): Record<string, unknown> {
  if (typeof value.extraIpList === "string") value.extraIpList = normalizeBotIpList(value.extraIpList);
  if (typeof value.trustedIpList === "string") value.trustedIpList = normalizeBotIpList(value.trustedIpList);
  return value;
}
