/**
 * @module shared/click-id
 * Unified Click ID format (`<stable>.<variable>`) generation, parsing, and lookup normalization.
 */
// click-id.ts —— 统一点击 ID（Click ID == 出站 SubID == 回传标识，同一字符串）。
//
// 2026-12-01 定案（用户 2026-11-27 会话设计 + 2026-12-01 两段化修订，见
// docs/superpowers/specs/2026-12-01-unified-click-id-design.md）：
//
//   格式：<stable>.<variable>            两段，点号连接，固定 30 字符（≤32 上限，留 2 余量）
//   stable   10 位小写十六进制  = SHA-256(cf.request 稳定网络信号规范化串) 截断 40 位
//   variable 19 位小写字母数字  = 时间(9 位 base36 毫秒) + 随机(10 位 base36)
//
// - 前半段「不易变化」：同一网络/流量环境（ASN、时区、国家、colo、TLS 版本/密码套件、HTTP 协议等）得到一致前缀，
//   用于机器人/采集流量分组识别与人工排查；它是粗粒度环境摘要，不是身份。
// - 后半段「易变化」：毫秒时间戳 + 逐点击密码学随机，保证同一环境下每次点击唯一。
// - 内部 Click ID、出站给 Offer 的 Sub ID、回传的 clickId（uid/subid 别名）全程为同一串。
//
// 兼容注册表（回传解析用，见 src/routes/postback.ts 阶梯）：
//   unified | uuid（32 hex / 36 带横线） | crockford26（历史 #567-#574 短引用） | ct3（最老令牌）
// 归因记录（click-attr:v1）以解析出的键直查：统一 ID 用原串，uuid/crockford 用规范 UUID。

/** Segment lengths and total character length of a unified click ID. */
export const UNIFIED_CLICK_ID = {
  stable: 10,
  time: 9,
  random: 10,
  total: 30, // 10 + 1 dot + 9 + 10
} as const;

/** Maximum allowed character length for a unified click ID. */
export const UNIFIED_CLICK_ID_MAX = 32;

const RAND_MODULUS = 36 ** UNIFIED_CLICK_ID.random; // 36^10 ≈ 3.7e15
const TIME_MODULUS = 36 ** UNIFIED_CLICK_ID.time; // 36^9 ≈ 1.0e13 ms（覆盖到约 2291 年）

const RE = /^([0-9a-f]{10})\.([0-9a-z]{9})([0-9a-z]{10})$/;
const UUID_DASHED = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const UUID_HEX32 = /^[0-9a-f]{32}$/;

// TextEncoder 只在涉及密码学摘要/编码的函数里用。保持模块顶层不引用它：reader-floor 的
// progression schema 校验把本文件放进受限 vm 沙箱（无 Web API），加载即执行顶层代码，
// 因此绝不能在本文件的模块作用域实例化 TextEncoder / 访问 crypto。
function textEncoder(): TextEncoder {
  return new TextEncoder();
}

/** Decoded components of a unified click ID. */
export interface UnifiedClickIdParts {
  /** 10 位十六进制：SHA-256(稳定信号) 截断。 */
  stable: string;
  /** 毫秒时间戳。 */
  time: number;
  /** [0, 36^10) 随机值。 */
  random: number;
}

function b36(value: number, length: number): string {
  return Math.trunc(value).toString(36).padStart(length, "0");
}

/** 组装统一 ID；非法段抛出（生成路径的编程错误，不静默）。 */
export function formatUnifiedClickId(parts: UnifiedClickIdParts): string {
  if (!/^[0-9a-f]{10}$/.test(parts.stable))
    throw new Error("invalid unified click id: stable must be 10 lowercase hex");
  if (!Number.isInteger(parts.time) || parts.time < 0) throw new Error("invalid unified click id: time");
  if (!Number.isInteger(parts.random) || parts.random < 0 || parts.random >= RAND_MODULUS)
    throw new Error("invalid unified click id: random out of range");
  return `${parts.stable}.${b36(parts.time, UNIFIED_CLICK_ID.time)}${b36(parts.random, UNIFIED_CLICK_ID.random)}`;
}

/**
 * 解析统一 ID（大小写不敏感：联盟侧数据库可能折叠大小写，与 Crockford 解码同口径）。
 * 非法输入（段数/长度/字符集/时间超界）一律 null，不做模糊匹配。
 */
export function parseUnifiedClickId(value: string): UnifiedClickIdParts | null {
  const match = RE.exec(value.toLowerCase());
  if (!match) return null;
  const time = parseInt(match[2]!, 36);
  const random = parseInt(match[3]!, 36);
  if (time >= TIME_MODULUS || random >= RAND_MODULUS) return null;
  return { stable: match[1]!, time, random };
}

/**
 * Checks whether a string matches the unified click ID format (case-insensitive).
 * @param value - Candidate click ID string.
 * @returns `true` if valid unified click ID format.
 */
export function isUnifiedClickId(value: string): boolean {
  return RE.test(value.toLowerCase());
}

/**
 * 稳定段：SHA-256(canonicalSignals) 截断为 10 位 hex。
 * canonicalSignals 由 src/lib/click-id-signals.ts 从 request.cf 生成（确定性、不含密钥/IP/UA）。
 */
export async function stableSegmentOf(canonicalSignals: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", textEncoder().encode(canonicalSignals));
  return [...new Uint8Array(digest).slice(0, 5)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * 生成一次点击的统一 ID。random 可注入以便测试（生产用 crypto.getRandomValues，恒为密码学随机）。
 */
export async function newUnifiedClickId(
  canonicalSignals: string,
  options: { now?: number; random?: () => number } = {},
): Promise<string> {
  const stable = await stableSegmentOf(canonicalSignals);
  const time = options.now ?? Date.now();
  const random = options.random
    ? Math.floor(options.random() * RAND_MODULUS) % RAND_MODULUS
    : // 52 位随机（20+32）mod 36^10（≈3.7e15 < 2^52=4.5e15），Number 安全整数内无精度损失；
      // 残差偏差可忽略，且时间段已做毫秒分区。
      (() => {
        const [hi, lo] = crypto.getRandomValues(new Uint32Array(2));
        return Number(((BigInt(hi & 0xfffff) << 32n) | BigInt(lo)) % BigInt(RAND_MODULUS));
      })();
  return formatUnifiedClickId({ stable, time, random });
}

/** 归因键规范化：统一 ID 原串返回；否则尝试把 UUID（32 hex / 36 带横线）规范化为小写带横线 UUID。 */
export function resolveClickIdLookupKey(clickId: string): string | null {
  const normalized = clickId.trim().toLowerCase();
  if (isUnifiedClickId(normalized)) return normalized;
  if (UUID_DASHED.test(normalized)) return normalized;
  if (UUID_HEX32.test(normalized)) {
    return `${normalized.slice(0, 8)}-${normalized.slice(8, 12)}-${normalized.slice(12, 16)}-${normalized.slice(
      16,
      20,
    )}-${normalized.slice(20)}`;
  }
  return null;
}

/** clickId 身份校验：统一 ID 或 UUID（归因记录与 progression 事件存的是真实点击身份）。 */
export function isClickIdIdentity(value: string): boolean {
  return isUnifiedClickId(value) || UUID_DASHED.test(value) || UUID_HEX32.test(value);
}
