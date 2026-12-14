import * as ipaddr from "ipaddr.js";

const MAX_URL_LENGTH = 2048;
export const MAX_POSTBACK_TARGETS = 16;

/** 本地/保留主机名（RFC 6761/6762/1918 内网语义等）：不回溯也不可出站。 */
function reservedLocalHostname(hostname: string): boolean {
  return (
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    hostname.endsWith(".local") ||
    hostname.endsWith(".internal") ||
    hostname.endsWith(".home") ||
    hostname.endsWith(".lan") ||
    hostname.endsWith(".arpa")
  );
}

/** IP 主机判定：非合法 IP → false（放行域名字面量）；合法但非单播或解析异常 → true（拒绝）。 */
function ipHostRejects(ipHost: string): boolean {
  if (!ipaddr.isValid(ipHost)) return false;
  try {
    return ipaddr.process(ipHost).range() !== "unicast";
  } catch {
    return true;
  }
}

/** HTTP(S) URL 授权段校验：协议/内嵌凭证/非默认端口任一不符 → 拒绝。 */
function urlAuthorityRejected(url: URL): boolean {
  if (url.protocol !== "https:" && url.protocol !== "http:") return true;
  if (url.username || url.password) return true;
  return url.port !== "" && url.port !== (url.protocol === "https:" ? "443" : "80");
}

/** Configuration templates keep their own length limit before parameters are expanded. */
export function isAllowedOutboundPostbackUrlTemplate(value: string): boolean {
  if (value.length === 0 || value.length > MAX_URL_LENGTH) return false;
  return isAllowedOutboundPostbackDestination(value);
}

/** Revalidate the actual fetch destination without imposing a template limit on appended parameters. */
export function isAllowedOutboundPostbackDestination(value: string): boolean {
  const authority = /^https?:\/\/([^/?#]*)/i.exec(value)?.[1];
  if (!authority || authority.includes("{") || authority.includes("}")) return false;

  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }

  if (urlAuthorityRejected(url)) return false;

  const hostname = url.hostname.toLowerCase().replace(/\.$/, "");
  if (reservedLocalHostname(hostname)) return false;

  const ipHost = hostname.startsWith("[") && hostname.endsWith("]") ? hostname.slice(1, -1) : hostname;
  if (ipHostRejects(ipHost)) return false;

  return true;
}

/** Keep the destination host while excluding credentials and identifiers from path or query values. */
export function redactOutboundPostbackUrl(value: string): string {
  try {
    const url = new URL(value);
    return url.origin;
  } catch {
    return "[invalid-url]";
  }
}
