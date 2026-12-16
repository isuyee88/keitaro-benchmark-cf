/**
 * @module shared/ip-db-sources
 * IP intelligence database source definitions, update cadences, and default settings.
 */
// ip-db-sources.ts —— Geo & IP DBs 固定源目录（唯一真源，Web 与服务端共用）。
// 约束（spec §6/§13）：URL 固定白名单、HTTPS、最终落点主机必须在 allowedHosts；
// 目录变更 = 代码变更 + 评审，不允许 UI 填 URL。
// 仅保存原始数据文件，不解析/编译/查询热路径（spec §2 非目标）。
//
// 纯共享模块：不得 import Node / Workers 专有运行时，供 web 与 Worker 同时引用。

/** Supported scheduled refresh frequencies for IP intelligence feeds. */
export type IpDbCadence = "daily" | "weekly" | "monthly";
/** Counting unit used for displaying IP database record totals. */
export type IpDbCountMode =
  "lines" | "mullvad-active" | "json:prefixes" | "json:addresses" | "json:providers" | "json:oracle-cidrs";
/** Classification of IP database feed data. */
export type IpDbKind = "asn" | "ip" | "context";

/** Catalog metadata for a supported IP/ASN intelligence feed. */
export interface IpDbSource {
  id: string;
  name: string;
  url: string;
  allowedHosts: readonly string[];
  kind: IpDbKind;
  license: string;
  /** 页面致谢展示的归属文本（spec §12）。 */
  attribution: string;
  defaultCadence: IpDbCadence;
  defaultEnabled: boolean;
  maxBytes: number;
  countMode: IpDbCountMode;
  /** lines 计数扣 1 行（CSV 表头，实测 2026-11-25 确认存在）。 */
  hasHeader?: boolean;
  /** lines 计数跳过该前缀开头的行（如 FireHOL/Spamhaus 的 `#` 注释）。 */
  commentPrefix?: string;
}

/** Per-source runtime enablement and sync cadence configuration. */
export interface IpDbSourceSetting {
  enabled: boolean;
  cadence: IpDbCadence;
}

/** Top-level IP database synchronization settings stored in D1. */
export interface IpDbSettings {
  autoUpdate: boolean;
  updateHourUtc: number;
  updateMinuteUtc: number;
  sources: Record<string, IpDbSourceSetting>;
}

const KB = 1024;
const MB = 1024 * KB;

// 默认更新时间 03:37 UTC（避开已有 01:07 / 04:17 重负载，spec §7）。
/** Default UTC hour for scheduled IP database refreshes. */
export const IP_DB_DEFAULT_UPDATE_HOUR_UTC = 3;
/** Default UTC minute for scheduled IP database refreshes. */
export const IP_DB_DEFAULT_UPDATE_MINUTE_UTC = 37;

/** §6 数据源目录：顺序与 spec 表格保持一致。默认启用核心 8 源，其余关闭。 */
export const IP_DB_SOURCES: readonly IpDbSource[] = [
  {
    id: "iplogs-datacenter-asns",
    name: "IPLogs datacenter ASNs",
    url: "https://iplogs.com/data/datacenter-asns.csv",
    allowedHosts: ["iplogs.com"],
    kind: "asn",
    license: "CC BY 4.0",
    attribution: "iplogs.com",
    defaultCadence: "daily",
    defaultEnabled: true,
    maxBytes: 1 * MB,
    countMode: "lines",
    hasHeader: true,
  },
  {
    id: "iplogs-vpn-asns",
    name: "IPLogs VPN ASNs",
    url: "https://iplogs.com/data/vpn-asns.csv",
    allowedHosts: ["iplogs.com"],
    kind: "asn",
    license: "CC BY 4.0",
    attribution: "iplogs.com",
    defaultCadence: "weekly",
    defaultEnabled: true,
    maxBytes: 1 * MB,
    countMode: "lines",
    hasHeader: true,
  },
  {
    id: "iplogs-resi-backbones",
    name: "IPLogs residential-proxy backbones",
    url: "https://iplogs.com/data/residential-proxy-backbones.csv",
    allowedHosts: ["iplogs.com"],
    kind: "asn",
    license: "CC BY 4.0",
    attribution: "iplogs.com",
    defaultCadence: "weekly",
    defaultEnabled: true,
    maxBytes: 1 * MB,
    countMode: "lines",
    hasHeader: true,
  },
  {
    id: "iplogs-tor-exits",
    name: "IPLogs Tor exits",
    url: "https://iplogs.com/data/tor-exits.csv",
    allowedHosts: ["iplogs.com"],
    kind: "ip",
    license: "Tor Project / IPLogs",
    attribution: "The Tor Project",
    defaultCadence: "daily",
    defaultEnabled: true,
    maxBytes: 1 * MB,
    countMode: "lines",
    hasHeader: true,
  },
  {
    id: "iplogs-tor-relays",
    name: "IPLogs Tor relays (all, non-exit)",
    url: "https://iplogs.com/data/tor-relays.csv",
    allowedHosts: ["iplogs.com"],
    kind: "context",
    license: "Tor Project / IPLogs",
    attribution: "The Tor Project",
    defaultCadence: "daily",
    // 仅库存/上下文：包含 guard/middle/exit 全部中继，不能当 Tor 出口证据。
    defaultEnabled: false,
    maxBytes: 2 * MB,
    countMode: "lines",
    hasHeader: true,
  },
  {
    id: "iplogs-mullvad-relays",
    name: "IPLogs Mullvad relays (active)",
    url: "https://iplogs.com/data/mullvad-relays.csv",
    allowedHosts: ["iplogs.com"],
    kind: "ip",
    license: "Mullvad / IPLogs",
    attribution: "Mullvad VPN",
    defaultCadence: "daily",
    defaultEnabled: true,
    maxBytes: 256 * KB,
    // 只计 active=1 行；同一节点可能有多条（wireguard/openvpn），记录数仍按行统计。
    countMode: "mullvad-active",
    hasHeader: true,
  },
  {
    id: "iplogs-vpn-providers",
    name: "IPLogs VPN provider catalog",
    url: "https://iplogs.com/data/vpn-providers.json",
    allowedHosts: ["iplogs.com"],
    kind: "context",
    license: "CC BY 4.0",
    attribution: "iplogs.com",
    defaultCadence: "weekly",
    // 厂商目录（ip_count + sample_ips），没有完整 CIDR/IP 列表，不能用于逐 IP 匹配。
    defaultEnabled: false,
    maxBytes: 1 * MB,
    countMode: "json:providers",
  },
  {
    id: "iplogs-firehol-abusers",
    name: "FireHOL Level 1",
    url: "https://iplogs.com/data/firehol-abusers.txt",
    allowedHosts: ["iplogs.com"],
    kind: "ip",
    license: "FireHOL",
    attribution: "FireHOL",
    defaultCadence: "daily",
    defaultEnabled: false,
    maxBytes: 2 * MB,
    countMode: "lines",
    commentPrefix: "#",
  },
  {
    id: "iplogs-spamhaus-drop",
    name: "Spamhaus DROP",
    url: "https://iplogs.com/data/spamhaus-drop.txt",
    allowedHosts: ["iplogs.com"],
    kind: "ip",
    license: "Spamhaus",
    attribution: "Spamhaus",
    defaultCadence: "daily",
    defaultEnabled: false,
    maxBytes: 2 * MB,
    countMode: "lines",
    commentPrefix: ";",
  },
  {
    id: "aws-ip-ranges",
    name: "AWS IP ranges",
    url: "https://ip-ranges.amazonaws.com/ip-ranges.json",
    allowedHosts: ["ip-ranges.amazonaws.com"],
    kind: "ip",
    license: "AWS",
    attribution: "Amazon Web Services",
    defaultCadence: "daily",
    defaultEnabled: true,
    maxBytes: 5 * MB,
    countMode: "json:prefixes",
  },
  {
    id: "gcp-cloud-ranges",
    name: "GCP cloud ranges",
    url: "https://www.gstatic.com/ipranges/cloud.json",
    allowedHosts: ["www.gstatic.com"],
    kind: "ip",
    license: "Google",
    attribution: "Google Cloud",
    defaultCadence: "weekly",
    defaultEnabled: true,
    maxBytes: 2 * MB,
    countMode: "json:prefixes",
  },
  {
    id: "cloudflare-ips-v4",
    name: "Cloudflare IPv4",
    url: "https://www.cloudflare.com/ips-v4",
    allowedHosts: ["www.cloudflare.com"],
    kind: "ip",
    license: "Cloudflare",
    attribution: "Cloudflare",
    defaultCadence: "weekly",
    defaultEnabled: true,
    maxBytes: 128 * KB,
    countMode: "lines",
  },
  {
    id: "cloudflare-ips-v6",
    name: "Cloudflare IPv6",
    url: "https://www.cloudflare.com/ips-v6",
    allowedHosts: ["www.cloudflare.com"],
    kind: "ip",
    license: "Cloudflare",
    attribution: "Cloudflare",
    defaultCadence: "weekly",
    defaultEnabled: true,
    maxBytes: 128 * KB,
    countMode: "lines",
  },
  {
    id: "digitalocean-ranges",
    name: "DigitalOcean ranges",
    url: "https://digitalocean.com/geo/google.csv",
    allowedHosts: ["digitalocean.com", "www.digitalocean.com"],
    kind: "ip",
    license: "DigitalOcean",
    attribution: "DigitalOcean",
    defaultCadence: "weekly",
    defaultEnabled: true,
    maxBytes: 1 * MB,
    countMode: "lines",
    // 无表头：首行即 CIDR 数据（实测 2026-11-25：5.101.96.0/21,NL,NL-NH,Amsterdam,...）。
  },
  {
    id: "oracle-cloud-ranges",
    name: "Oracle Cloud ranges",
    url: "https://docs.oracle.com/iaas/tools/public_ip_ranges.json",
    allowedHosts: ["docs.oracle.com"],
    kind: "ip",
    license: "Oracle",
    attribution: "Oracle Cloud",
    defaultCadence: "weekly",
    defaultEnabled: false,
    maxBytes: 2 * MB,
    countMode: "json:oracle-cidrs",
  },
  {
    id: "fastly-ranges",
    name: "Fastly ranges",
    url: "https://api.fastly.com/public-ip-list",
    allowedHosts: ["api.fastly.com"],
    kind: "ip",
    license: "Fastly",
    attribution: "Fastly",
    defaultCadence: "weekly",
    defaultEnabled: false,
    maxBytes: 128 * KB,
    countMode: "json:addresses",
  },
  {
    id: "iplogs-countries",
    name: "IPLogs country context",
    url: "https://iplogs.com/data/countries.csv",
    allowedHosts: ["iplogs.com"],
    kind: "context",
    license: "CC BY 4.0",
    attribution: "iplogs.com",
    defaultCadence: "monthly",
    defaultEnabled: false,
    maxBytes: 1 * MB,
    countMode: "lines",
    hasHeader: true,
  },
  {
    id: "mobile-carrier-asns",
    name: "IPverse mobile carrier ASNs",
    url: "https://raw.githubusercontent.com/ipverse/asn-info/master/as.csv",
    allowedHosts: ["raw.githubusercontent.com"],
    kind: "asn",
    license: "CC0-1.0",
    attribution: "ipverse/asn-info",
    defaultCadence: "monthly",
    defaultEnabled: true,
    maxBytes: 8 * MB,
    countMode: "lines",
    hasHeader: true,
  },
];

/** 单行 CSV → 字段数组（支持双引号与 "" 转义）。Mullvad 城市字段含逗号，不能裸 split(",")。 */
export function splitCsvRow(line: string): string[] {
  const out: string[] = [];
  let current = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (quoted) {
      if (char === '"') {
        if (line[i + 1] === '"') {
          current += '"';
          i++;
        } else quoted = false;
      } else current += char;
    } else if (char === '"') {
      quoted = true;
    } else if (char === ",") {
      out.push(current);
      current = "";
    } else current += char;
  }
  out.push(current);
  return out;
}

const CADENCES: ReadonlySet<IpDbCadence> = new Set(["daily", "weekly", "monthly"]);

function isCadence(v: unknown): v is IpDbCadence {
  return typeof v === "string" && CADENCES.has(v as IpDbCadence);
}

function isIntIn(v: unknown, min: number, max: number): v is number {
  return typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;
}

/**
 * 归一化 `ip_dbs` 配置（spec §7）：接受部分对象，按目录补默认值、丢弃未知 id。
 * 设置存储只保留覆盖项；读取时补全（Web/运行时共同入口）。
 * 宽容失败：非法字段回落默认，不抛错（严格校验在 settings schema 的 PUT 路径）。
 */
export function normalizeIpDbSettings(stored: unknown): IpDbSettings {
  const s = (typeof stored === "object" && stored !== null ? stored : {}) as Record<string, unknown>;

  const autoUpdate = typeof s.autoUpdate === "boolean" ? s.autoUpdate : false;
  const updateHourUtc = isIntIn(s.updateHourUtc, 0, 23) ? s.updateHourUtc : IP_DB_DEFAULT_UPDATE_HOUR_UTC;
  const updateMinuteUtc = isIntIn(s.updateMinuteUtc, 0, 59) ? s.updateMinuteUtc : IP_DB_DEFAULT_UPDATE_MINUTE_UTC;

  const sources: Record<string, IpDbSourceSetting> = {};
  for (const src of IP_DB_SOURCES) {
    sources[src.id] = { enabled: src.defaultEnabled, cadence: src.defaultCadence };
  }

  const rawSources = s.sources;
  if (typeof rawSources === "object" && rawSources !== null) {
    for (const [id, v] of Object.entries(rawSources as Record<string, unknown>)) {
      if (!Object.prototype.hasOwnProperty.call(sources, id)) continue; // 丢弃未知 id
      if (typeof v !== "object" || v === null) continue;
      const o = v as Record<string, unknown>;
      const next = { ...sources[id] };
      if (typeof o.enabled === "boolean") next.enabled = o.enabled;
      if (isCadence(o.cadence)) next.cadence = o.cadence;
      sources[id] = next;
    }
  }

  return { autoUpdate, updateHourUtc, updateMinuteUtc, sources };
}
