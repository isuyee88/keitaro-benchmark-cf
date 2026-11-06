// dimensions.ts —— 点击事件的边缘维度提取（AE 槽位写入前的纯函数）。
// 目的：M5 多维汇总需要 country/device/os/browser/sub_id；这些值不来自 token，必须由边缘请求补全。
// 口径保持「粗粒度、稳定、可回填」：UA 解析故意只做少量正则（不引依赖），未知一律 other/空。

/** 粗粒度设备类型（与 AE blob7 对齐）。 */
export type DeviceType = "desktop" | "mobile" | "tablet" | "bot" | "other";

export interface ClickDimensions {
  country: string; // ISO-3166-1 alpha-2 大写；未知 ''
  device: DeviceType;
  os: string; // windows|android|ios|macos|linux|other
  browser: string; // edge|chrome|firefox|safari|opera|other
  sourceId: string; // 流量源 ID（?source_id=/?source=/?utm_source=），未知 ''
  subId: string; // 子渠道 ID（?sub_id=/?subid=/?s1=），未知 ''
  keyword: string; // #102：关键词（默认别名 keyword/utm_term/utm_kwd，见 runtime-settings），未知 ''
  referrer: string; // 截断 512，未知 ''
}

const BOT_RE = /bot|spider|crawl|curl|wget|python|headless|slurp|bingpreview|facebookexternalhit/i;

export function isLikelyBot(ua: string): boolean {
  return BOT_RE.test(ua);
}

export function parseDevice(ua: string): DeviceType {
  const u = ua.toLowerCase();
  if (!u) return "other";
  if (isLikelyBot(u)) return "bot";
  if (/ipad|tablet|kindle|silk|playbook/.test(u)) return "tablet";
  if (/android/.test(u) && !/mobile/.test(u)) return "tablet";
  if (/iphone|ipod|windows phone|iemobile|mobi|android.*mobile/.test(u)) return "mobile";
  return "desktop";
}

export function parseOs(ua: string): string {
  const u = ua.toLowerCase();
  if (/iphone|ipad|ipod/.test(u)) return "ios";
  if (/android/.test(u)) return "android";
  if (/windows/.test(u)) return "windows";
  if (/mac os x|macintosh/.test(u)) return "macos";
  if (/linux|x11/.test(u)) return "linux";
  return "other";
}

export function parseBrowser(ua: string): string {
  // 顺序重要：Edge/Opera/Chrome 的 UA 都含 Safari，先匹配更具体的。
  if (/edg[ea]?\//i.test(ua)) return "edge";
  if (/opr\/|opera/i.test(ua)) return "opera";
  if (/firefox|fxios/i.test(ua)) return "firefox";
  if (/chrome|crios|chromium/i.test(ua)) return "chrome";
  if (/safari/i.test(ua)) return "safari";
  return "other";
}

/** ISO-3166 alpha-2；Cloudflare 在 request.cf.country 提供（本地/未知时为空）。 */
export function parseCountry(raw: unknown): string {
  const v = typeof raw === "string" ? raw.trim().toUpperCase() : "";
  return /^[A-Z]{2}$/.test(v) ? v : "";
}

/** 子渠道 ID：兼容常见参数名；去控制字符、限长 128（防 AE 槽位/缓存键被撑爆）。 */
export function parseSubId(url: URL): string {
  for (const name of ["sub_id", "subid", "s1", "sub_id_1"]) {
    const v = url.searchParams.get(name);
    if (!v) continue;
    const clean = v
      .replace(/[\u0000-\u001f\u007f]/g, "")
      .trim()
      .slice(0, 128);
    if (clean) return clean;
  }
  return "";
}

/** 流量源 ID：优先显式 source_id，其次 source / utm_source；限长 128。 */
/** #102：Keyword（默认别名 keyword/utm_term/utm_kwd）——与 Source/SubId 同口径清洗。 */
export function parseKeyword(url: URL): string {
  for (const name of ["keyword", "utm_term", "utm_kwd"]) {
    const v = url.searchParams.get(name);
    if (!v) continue;
    const clean = v
      .replace(/[\u0000-\u001f\u007f]/g, "")
      .trim()
      .slice(0, 128);
    if (clean) return clean;
  }
  return "";
}

export function parseSourceId(url: URL): string {
  for (const name of ["source_id", "source", "utm_source"]) {
    const v = url.searchParams.get(name);
    if (!v) continue;
    const clean = v
      .replace(/[\u0000-\u001f\u007f]/g, "")
      .trim()
      .slice(0, 128);
    if (clean) return clean;
  }
  return "";
}

/** 一次性提取全部边缘维度。纯函数，便于单测；不读全局。 */
export function extractDimensions(ua: string, country: unknown, url: URL, referrer: string): ClickDimensions {
  return {
    country: parseCountry(country),
    device: parseDevice(ua),
    os: parseOs(ua),
    browser: parseBrowser(ua),
    sourceId: parseSourceId(url),
    subId: parseSubId(url),
    keyword: parseKeyword(url),
    referrer: (referrer || "").replace(/[\u0000-\u001f\u007f]/g, "").slice(0, 512),
  };
}
